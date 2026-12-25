// @concord-file
// @concord-implements docs/feature/build/library.md
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export type DiffLine = {
  readonly kind: "added" | "removed";
  readonly section?: string;
  readonly line: string;
};

export type ProfileDiff = {
  readonly file: string;
  readonly status: "added" | "removed" | "modified" | "unchanged";
  readonly added: number;
  readonly removed: number;
  readonly changes: readonly DiffLine[];
};

const REDACTED = "<redacted>";
const SECRET_OBJECT_KEYS = new Set([
  "auth",
  "password",
  "uuid",
  "username",
  "auth_key",
  "private_key",
  "pre_shared_key",
  "private-key",
  "preshared-key",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scrubSecretLiterals(text: string, secrets: ReadonlySet<string>): string {
  if (!secrets.size) return text;
  const literals = new Set<string>();
  for (const v of secrets) {
    if (!v.length) continue;
    literals.add(v);
    literals.add(encodeURIComponent(v));
    literals.add(new URLSearchParams([["k", v]]).toString().slice(2));
  }
  const present = [...literals].filter((v) => v !== REDACTED && text.includes(v));
  if (!present.length) return text;
  present.push(REDACTED);
  const pattern = new RegExp(
    present
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join("|"),
    "g",
  );
  return text.replace(pattern, REDACTED);
}

function redactObject(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactObject);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      out[key] =
        SECRET_OBJECT_KEYS.has(key) &&
        (typeof item === "string" || typeof item === "number" || typeof item === "boolean")
          ? REDACTED
          : redactObject(item);
    return out;
  }
  return value;
}

function redactSurge(content: string): string {
  let section = "";
  return content
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        section = trimmed;
        return line;
      }
      if (line.startsWith("#!MANAGED-CONFIG ")) {
        const parts = line.split(" ");
        const rawUrl = parts[1];
        if (rawUrl) {
          const queryIndex = rawUrl.indexOf("?");
          if (queryIndex !== -1) {
            const base = rawUrl.slice(0, queryIndex);
            const redactedQuery = rawUrl
              .slice(queryIndex + 1)
              .split("&")
              .map((pair) => {
                const eq = pair.indexOf("=");
                return eq === -1 ? pair : `${pair.slice(0, eq)}=${REDACTED}`;
              })
              .join("&");
            parts[1] = `${base}?${redactedQuery}`;
            return parts.join(" ");
          }
        }
        return line;
      }
      if (section === "[General]") {
        const match = /^(http-api|external-controller-access)\s*=\s*[^@]+@(.+)$/.exec(line);
        if (match) return `${match[1]} = ${REDACTED}@${match[2]}`;
        return line;
      }
      if (section === "[Proxy]") {
        return line.replace(/\b(username|password)=[^,\s]+/g, `$1=${REDACTED}`);
      }
      if (section.startsWith("[Tailscale ") || section.startsWith("[WireGuard ")) {
        if (/^(auth-key|private-key|preshared-key)\s*=/.test(trimmed))
          return line.replace(
            /^(\s*(?:auth-key|private-key|preshared-key)\s*=\s*).+$/,
            `$1${REDACTED}`,
          );
        return line.replace(/(preshared-key\s*=\s*)[^,)]+/g, `$1${REDACTED}`);
      }
      return line;
    })
    .join("\n");
}

function redactContent(file: string, content: string, secrets: ReadonlySet<string>): string {
  let redacted = content;
  if (file.endsWith(".conf")) {
    redacted = redactSurge(content);
  } else if (file.endsWith(".json")) {
    try {
      redacted = JSON.stringify(redactObject(JSON.parse(content)), null, 2) + "\n";
    } catch {
      redacted = content;
    }
  } else if (file.endsWith(".yaml")) {
    try {
      redacted = stringifyYaml(redactObject(parseYaml(content)));
    } catch {
      redacted = content;
    }
  }
  return scrubSecretLiterals(redacted, secrets);
}

type AnnotatedLine = { readonly section?: string; readonly line: string };

function annotateLines(file: string, content: string): AnnotatedLine[] {
  const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n");
  let section: string | undefined;
  return lines.map((line) => {
    if (file.endsWith(".conf")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) section = trimmed;
    } else if (file.endsWith(".json")) {
      const match = /^  "([^"]+)":/.exec(line);
      if (match) section = match[1];
    } else if (file.endsWith(".yaml")) {
      const match = /^([A-Za-z0-9_-]+):/.exec(line);
      if (match) section = match[1];
    }
    return section === undefined ? { line } : { section, line };
  });
}

function diffLines(
  oldLines: readonly AnnotatedLine[],
  newLines: readonly AnnotatedLine[],
): DiffLine[] {
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start]!.line === newLines[start]!.line
  )
    start++;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd]!.line === newLines[newEnd]!.line) {
    oldEnd--;
    newEnd--;
  }
  const a = oldLines.slice(start, oldEnd + 1);
  const b = newLines.slice(start, newEnd + 1);
  if (!a.length && !b.length) return [];
  if (!a.length) return b.map((item) => ({ kind: "added", ...item }));
  if (!b.length) return a.map((item) => ({ kind: "removed", ...item }));

  // Myers shortest edit script on the changed slice; falls back if edit distance is very large.
  const n = a.length;
  const m = b.length;
  const maxD = Math.min(n + m, 2000);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];
  let foundD = -1;
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[k - 1 + offset]! < v[k + 1 + offset]!)
          ? v[k + 1 + offset]!
          : v[k - 1 + offset]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x]!.line === b[y]!.line) {
        x++;
        y++;
      }
      v[k + offset] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }
  if (foundD === -1) {
    return [
      ...a.map((item) => ({ kind: "removed" as const, ...item })),
      ...b.map((item) => ({ kind: "added" as const, ...item })),
    ];
  }
  const edits: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d]!;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && prev[k - 1 + offset]! < prev[k + 1 + offset]!) ? k + 1 : k - 1;
    const prevX = prev[prevK + offset]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    if (x === prevX) {
      y--;
      edits.push({ kind: "added", ...b[y]! });
    } else {
      x--;
      edits.push({ kind: "removed", ...a[x]! });
    }
  }
  return edits.reverse();
}

async function readActiveFiles(activeDir: string): Promise<Map<string, string>> {
  const existing = new Map<string, string>();
  try {
    await lstat(activeDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return existing;
    throw error;
  }
  const entries = await readdir(activeDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!/^[a-z0-9][a-z0-9-]*\.(?:conf|json|yaml)$/.test(entry.name)) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    existing.set(entry.name, await readFile(join(activeDir, entry.name), "utf8"));
  }
  return existing;
}

export async function diffProfiles(
  nextFiles: ReadonlyMap<string, string>,
  activeDir: string,
  secrets: ReadonlySet<string>,
): Promise<readonly ProfileDiff[]> {
  const previousFiles = await readActiveFiles(activeDir);
  const allNames = [...new Set([...nextFiles.keys(), ...previousFiles.keys()])].sort();
  const diffs: ProfileDiff[] = [];
  for (const file of allNames) {
    const prev = previousFiles.get(file);
    const next = nextFiles.get(file);
    if (prev === undefined && next !== undefined) {
      const nextRedacted = redactContent(file, next, secrets);
      const nextAnnotated = annotateLines(file, nextRedacted);
      const changes: DiffLine[] = nextAnnotated.map((item) => ({ kind: "added", ...item }));
      diffs.push(
        Object.freeze({
          file,
          status: "added",
          added: changes.length,
          removed: 0,
          changes,
        }),
      );
      continue;
    }
    if (prev !== undefined && next === undefined) {
      const prevRedacted = redactContent(file, prev, secrets);
      const prevAnnotated = annotateLines(file, prevRedacted);
      const changes: DiffLine[] = prevAnnotated.map((item) => ({ kind: "removed", ...item }));
      diffs.push(
        Object.freeze({
          file,
          status: "removed",
          added: 0,
          removed: changes.length,
          changes,
        }),
      );
      continue;
    }
    const prevRedacted = redactContent(file, prev!, secrets);
    const nextRedacted = redactContent(file, next!, secrets);
    if (prevRedacted === nextRedacted) {
      diffs.push(
        Object.freeze({
          file,
          status: "unchanged",
          added: 0,
          removed: 0,
          changes: [],
        }),
      );
      continue;
    }
    const changes = diffLines(annotateLines(file, prevRedacted), annotateLines(file, nextRedacted));
    const added = changes.filter((c) => c.kind === "added").length;
    const removed = changes.filter((c) => c.kind === "removed").length;
    diffs.push(
      Object.freeze({
        file,
        status: changes.length ? "modified" : "unchanged",
        added,
        removed,
        changes,
      }),
    );
  }
  return Object.freeze(diffs);
}
