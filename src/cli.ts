#!/usr/bin/env node
// @concord-file
// @concord-implements docs/feature/build/cli.md
import { definitionDiagnostic, targetCatalog } from "./build/index.js";
import type { CheckResult, ProfileDiff, Selection } from "./build/index.js";
import type { Diagnostic } from "./model/types.js";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { constants } from "node:fs";
import type {
  Condition,
  RuleSet,
  Assumptions,
  RouteRequest,
  Profile,
  Explanation,
} from "./build/index.js";
import { lstat, stat, open } from "node:fs/promises";
import { register } from "tsx/esm/api";
import { register as registerCjs } from "tsx/cjs/api";
let json = false;
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
function print(value: unknown, text?: string) {
  process.stdout.write(
    json ? JSON.stringify(value, null, 2) + "\n" : (text ?? human(value)) + "\n",
  );
}
function diagnosticMessage(diagnostic: Diagnostic): string {
  const message = diagnostic.message?.replace(/\s+/g, " ").trim();
  if (!message || message === diagnostic.code) return "";
  return `  ${message}`;
}
function formatTraceEntry(entry: Explanation["trace"][number]): string {
  return `  routes[${entry.index}]: ${entry.matched === null ? "unknown" : entry.matched ? "hit" : "miss"}${entry.origin ? `  ${entry.origin.file}:${entry.origin.line}:${entry.origin.column}` : ""}`;
}
function formatExplainTrace(trace: Explanation["trace"]): string[] {
  if (trace.length <= 12) return trace.map(formatTraceEntry);
  const lines: string[] = [];
  let i = 0;
  while (i < trace.length) {
    if (trace[i]!.matched !== false) {
      lines.push(formatTraceEntry(trace[i]!));
      i++;
      continue;
    }
    const start = i;
    while (i < trace.length && trace[i]!.matched === false) i++;
    const count = i - start;
    if (count <= 2) {
      for (let j = start; j < i; j++) lines.push(formatTraceEntry(trace[j]!));
    } else {
      lines.push(`  ... (${count - 1} missed routes omitted; use --json for full trace)`);
      lines.push(formatTraceEntry(trace[i - 1]!));
    }
  }
  return lines;
}
function human(value: unknown): string {
  if (!value || typeof value !== "object") return String(value);
  if ("explanation" in value) {
    const r = value as { profile: string; explanation: Explanation };
    const e = r.explanation;
    return `${r.profile}: ${e.outcome}${e.exit ? " → " + e.exit : ""}${e.needs ? " needs: " + e.needs.kind + (e.needs.kind === "ruleSet" ? " " + e.needs.id : "") : ""}\n${formatExplainTrace(e.trace).join("\n")}`;
  }
  if ("diagnostics" in value)
    return (value as { diagnostics: Diagnostic[] }).diagnostics
      .map((d) => `${d.code} ${d.path}${diagnosticMessage(d)}`)
      .join("\n");
  if ("profiles" in value) return humanCheck(value as CheckResult);
  if ("check" in value) {
    const result = value as {
      check: CheckResult;
      code: string;
      diff?: readonly ProfileDiff[];
      secretName?: string;
      secretNames?: readonly string[];
      hint?: string;
    };
    const diffText = result.diff ? `\n${humanDiff(result.diff)}` : "";
    const secretText = result.secretNames?.length
      ? ` ${result.secretNames.join(", ")}`
      : result.secretName
        ? ` ${result.secretName}`
        : "";
    return `${humanCheck(result.check)}${diffText}\n${result.code}${secretText}${result.hint ? "\n" + result.hint : ""}`;
  }
  if ("kept" in value && "removed" in value && "code" in value) {
    const r = value as {
      ok: boolean;
      code: string;
      kept: readonly string[];
      removed: readonly string[];
      skippedLegacy: readonly string[];
    };
    if (!r.ok) return r.code;
    const action = r.code === "DRY_RUN" ? "would remove" : "removed";
    const legacy = r.skippedLegacy.length ? ` (skipped legacy: ${r.skippedLegacy.length})` : "";
    return `kept: ${r.kept.length}, ${action}: ${r.removed.length}${legacy}\n${r.code}`;
  }
  if ("targets" in value)
    return (
      value as {
        targets: {
          engine: string;
          platform: string;
          version: string;
          modes: string[];
          artifact: string;
        }[];
      }
    ).targets
      .map((t) => `${t.engine} ${t.platform} ${t.version}  ${t.modes.join("/")}  ${t.artifact}`)
      .join("\n");
  const r = value as {
    code?: string;
    reason?: string;
    hint?: string;
    paths?: string[];
    origin?: { file: string; line: number; column: number };
  };
  return [
    r.code,
    r.reason,
    r.hint,
    r.paths?.join(", "),
    r.origin ? `${r.origin.file}:${r.origin.line}:${r.origin.column}` : undefined,
  ]
    .filter(Boolean)
    .join("  ");
}
function formatProfileDiagnostics(diagnostics: readonly Diagnostic[]): string[] {
  const unverified = diagnostics.filter((d) => d.code === "EXTERNAL_RULESET_UNVERIFIED");
  const lines: string[] = [];
  let summarized = false;
  for (const d of diagnostics) {
    if (d.code === "EXTERNAL_RULESET_UNVERIFIED" && unverified.length > 1) {
      if (!summarized) {
        lines.push(
          `  warning EXTERNAL_RULESET_UNVERIFIED  ${unverified.length} external rule sets (use --json for details)`,
        );
        summarized = true;
      }
      continue;
    }
    lines.push(
      `  ${d.severity} ${d.code}  ${d.path}${diagnosticMessage(d)}${d.origin ? `  ${d.origin.file}:${d.origin.line}:${d.origin.column}` : ""}`,
    );
  }
  return lines;
}
function wrapSelectionItems(label: string, items: readonly string[], maxWidth = 100): string[] {
  const prefix = `  ${label}: `;
  const indent = " ".repeat(prefix.length);
  const lines: string[] = [];
  let current = prefix;
  for (const item of items) {
    const separator = current === prefix || current === indent ? "" : ", ";
    if (separator && current.length + separator.length + item.length > maxWidth) {
      lines.push(`${current},`);
      current = `${indent}${item}`;
    } else {
      current += `${separator}${item}`;
    }
  }
  if (current !== prefix) lines.push(current);
  return lines;
}
function formatProfileSelections(selections: readonly Selection[]): {
  inline: string;
  lines: string[];
} {
  const autos = selections
    .filter((s) => s.kind === "algorithm")
    .map((s) => `${s.group}→${s.algorithm}`);
  const ruleSets = selections
    .filter((s) => s.kind === "ruleSet")
    .map((s) =>
      s.nativeName === s.ruleSet
        ? `${s.ruleSet}→${s.branch}`
        : `${s.ruleSet}→${s.branch} (${s.nativeName})`,
    );
  const total = autos.length + ruleSets.length;
  if (total === 0) return { inline: "", lines: [] };
  if (total <= 4) {
    const parts: string[] = [];
    if (autos.length) parts.push(`auto: ${autos.join(", ")}`);
    if (ruleSets.length) parts.push(`ruleSets: ${ruleSets.join(", ")}`);
    return { inline: `  ${parts.join("; ")}`, lines: [] };
  }
  const lines: string[] = [];
  if (autos.length) lines.push(...wrapSelectionItems("auto", autos));
  if (ruleSets.length) lines.push(...wrapSelectionItems("ruleSets", ruleSets));
  return { inline: "", lines };
}
function humanCheck(check: CheckResult): string {
  return (
    check.profiles
      .map((p) => {
        const { inline, lines: selectionLines } = formatProfileSelections(p.selections);
        const header = `${p.ok ? "✓" : "✗"} ${p.key}  ${p.target.engine} ${p.target.platform} ${p.target.version}${inline}`;
        const detailLines = [...selectionLines, ...formatProfileDiagnostics(p.diagnostics)];
        return detailLines.length ? `${header}\n${detailLines.join("\n")}` : header;
      })
      .join("\n") +
    `\ncases: ${check.cases.filter((c) => c.ok).length} passed, ${check.cases.filter((c) => !c.ok).length} failed\n${check.cases.map((c) => `  ${c.ok ? "✓" : "✗"} ${c.profile} "${c.name}": expected ${c.expected}, ${c.actual ? "got " + c.actual : c.outcome}${c.needs ? " needs: " + c.needs.kind + (c.needs.kind === "ruleSet" ? " " + c.needs.id : "") : ""}${c.route ? ` at routes[${c.route.index}]${c.route.origin ? ` ${c.route.origin.file}:${c.route.origin.line}:${c.route.origin.column}` : ""}` : ""}`).join("\n")}\n${check.code}`
  );
}
function humanDiff(diffs: readonly ProfileDiff[]): string {
  const lines = ["diff:"];
  for (const item of diffs) {
    if (item.status === "unchanged") {
      lines.push(`  = ${item.file} (unchanged)`);
      continue;
    }
    const marker = item.status === "added" ? "+" : item.status === "removed" ? "-" : "~";
    lines.push(`  ${marker} ${item.file} (+${item.added} -${item.removed})`);
    for (const change of item.changes) {
      const sign = change.kind === "added" ? "+" : "-";
      const prefix = change.section ? `${change.section} ` : "";
      lines.push(`    ${prefix}${sign} ${change.line}`);
    }
  }
  return lines.join("\n");
}
function failure(code: string, detail: object = {}): number {
  print({ ok: false, code, ...detail });
  return 1;
}
const usage = [
  "proxylang check [--json]",
  "proxylang build [--validation] [--dry-run] [--json]",
  "proxylang prune [--keep N] [--dry-run] [--json]",
  "proxylang explain --profile KEY (--request JSON | --request-file FILE) [--json]",
  "proxylang targets [--json]",
];
function loadFailure(cause: unknown): number {
  const diagnostic = definitionDiagnostic(cause);
  if (diagnostic)
    return failure("CONFIG_LOAD_FAILED", {
      reason: "INVALID_CONFIGURATION",
      ...diagnostic,
      code: "CONFIG_LOAD_FAILED",
      hint: diagnostic.code,
    });
  let code: unknown, name: unknown;
  try {
    if (cause && typeof cause === "object") {
      code = Object.getOwnPropertyDescriptor(cause, "code")?.value;
      name = Object.getOwnPropertyDescriptor(cause, "name")?.value;
    }
  } catch {}
  return failure("CONFIG_LOAD_FAILED", {
    reason: ["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND", "ENOENT"].includes(code as string)
      ? "MODULE_NOT_FOUND"
      : ["EACCES", "EPERM"].includes(code as string)
        ? "ACCESS_DENIED"
        : ["TransformError", "SyntaxError"].includes(name as string)
          ? "INVALID_SYNTAX"
          : "EXECUTION_FAILED",
  });
}
async function requestFile(path: string): Promise<{ text: string } | { code: string }> {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile()) return { code: "REQUEST_FILE_READ_FAILED" };
    const max = 1024 * 1024;
    if (info.size > max) return { code: "REQUEST_FILE_TOO_LARGE" };
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > max) return { code: "REQUEST_FILE_TOO_LARGE" };
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)) };
  } catch {
    return { code: "REQUEST_FILE_READ_FAILED" };
  } finally {
    await file?.close();
  }
}
function usedRuleSets(profile: Profile): Map<string, RuleSet> {
  const used = new Map<string, RuleSet>();
  const visit = (c: Condition) => {
    if (c.type === "all" || c.type === "any") c.conditions.forEach(visit);
    else if (c.type === "not") visit(c.condition);
    else if (c.type === "ruleSetSource" || c.type === "ruleSet") used.set(c.id, c);
  };
  profile.routes.forEach((r) => visit(r.when));
  return used;
}
async function main(args: string[]): Promise<number> {
  json = args.includes("--json");
  const root = process.cwd();
  const command = args[0];
  const rest = args.slice(1);
  const options = new Map<string, string>();
  const flags = new Set<string>();
  if (!command || ((command === "--help" || command === "-h") && args.length === 1)) {
    process.stdout.write(usage.join("\n") + "\n");
    return 0;
  }
  if (
    ["check", "build", "prune", "explain", "targets"].includes(command) &&
    rest.length === 1 &&
    ["--help", "-h"].includes(rest[0]!)
  ) {
    process.stdout.write(
      usage.filter((v) => v.startsWith(`proxylang ${command}`)).join("\n") + "\n",
    );
    return 0;
  }
  if (!["check", "build", "prune", "explain", "targets"].includes(command))
    return failure("INVALID_ARGUMENTS");
  for (let i = 0; i < rest.length; i++) {
    const option = rest[i]!;
    if (
      option === "--json" ||
      (command === "build" && (option === "--validation" || option === "--dry-run")) ||
      (command === "prune" && option === "--dry-run")
    ) {
      if (flags.has(option)) return failure("INVALID_ARGUMENTS");
      flags.add(option);
    } else if (command === "prune" && option === "--keep") {
      const value = rest[++i];
      if (!value || !/^[1-9]\d*$/.test(value) || options.has(option))
        return failure("INVALID_ARGUMENTS");
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < 1) return failure("INVALID_ARGUMENTS");
      options.set(option, value);
    } else if (
      command === "explain" &&
      ["--profile", "--request", "--request-file"].includes(option)
    ) {
      const value = rest[++i];
      if (!value?.trim() || value.startsWith("--") || options.has(option))
        return failure("INVALID_ARGUMENTS");
      options.set(option, value);
    } else return failure("INVALID_ARGUMENTS");
  }
  if (
    command === "explain" &&
    (!options.has("--profile") || options.has("--request") === options.has("--request-file"))
  )
    return failure("INVALID_ARGUMENTS");
  if (command === "targets") {
    const targets = targetCatalog.flatMap((t) =>
      t.platforms.map((platform) => ({
        engine: t.engine,
        platform,
        version: t.version,
        modes:
          t.engine === "surge"
            ? ["standalone"]
            : t.engine === "stash"
              ? ["fragment"]
              : ["standalone", "fragment"],
        artifact: t.engine === "surge" ? ".conf" : t.engine === "sing-box" ? ".json" : ".yaml",
      })),
    );
    print({ targets });
    return 0;
  }
  const file = resolve(root, "proxylang.config.ts");
  try {
    const info = await lstat(file);
    if (!(info.isSymbolicLink() ? (await stat(file)).isFile() : info.isFile()))
      return loadFailure({ code: "INVALID_CONFIG_FILE" });
  } catch (e) {
    if (
      e &&
      typeof e === "object" &&
      Object.getOwnPropertyDescriptor(e, "code")?.value === "ENOENT"
    )
      return failure("CONFIG_NOT_FOUND");
    return loadFailure(e);
  }
  const loader = register({ namespace: "proxylang-config" });
  const cjsLoader = registerCjs({ namespace: "proxylang-config" });
  const log = console.log,
    info = console.info;
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = (...args: unknown[]) => console.error(...args);
  try {
    let sdk = (await loader.import("./index.js", import.meta.url)) as typeof import("./index.js");
    let loaded;
    try {
      loaded = await loader.import(pathToFileURL(file).href, import.meta.url);
    } catch (e) {
      return loadFailure(e);
    }
    const config = loaded.default?.__esModule === true ? loaded.default.default : loaded.default;
    let definition;
    try {
      definition = sdk.defineBuild(config);
    } catch {
      sdk = cjsLoader.require("./index.js", import.meta.url) as typeof import("./index.js");
      try {
        definition = sdk.defineBuild(config);
      } catch {
        return failure("INVALID_BUILD_DEFINITION");
      }
    }
    if (definition.outDir !== undefined)
      definition = sdk.defineBuild({ ...definition, outDir: resolve(root, definition.outDir) });
    const { checkBuild, runBuild, pruneGenerations } = sdk;
    if (command === "check") {
      const checked = checkBuild(definition);
      print(checked);
      return checked.ok ? 0 : 1;
    }
    if (command === "prune") {
      const keepRaw = options.get("--keep");
      const pruned = await pruneGenerations(definition, {
        ...(keepRaw !== undefined ? { keep: Number(keepRaw) } : {}),
        dryRun: flags.has("--dry-run"),
      });
      print(pruned);
      return pruned.exitCode;
    }
    if (command === "explain") {
      const checked = checkBuild(definition);
      if (checked.code === "CHECK_FAILED") {
        print(checked);
        return 1;
      }
      if (!Object.hasOwn(definition.profiles, options.get("--profile")!))
        return failure("UNKNOWN_PROFILE");
      const profileKey = options.get("--profile")!;
      const profile = definition.profiles[profileKey]!;
      let content = options.get("--request");
      if (content === undefined) {
        const read = await requestFile(resolve(root, options.get("--request-file")!));
        if ("code" in read) return failure(read.code);
        content = read.text;
      }
      let input: unknown;
      try {
        input = JSON.parse(content);
      } catch {
        return failure("INVALID_REQUEST");
      }
      if (!input || typeof input !== "object" || Array.isArray(input))
        return failure("INVALID_REQUEST");
      const { ruleSets, restMiss, ...request } = input as Record<string, unknown>;
      if (restMiss !== undefined && typeof restMiss !== "boolean")
        return failure("INVALID_REQUEST", { paths: ["restMiss"] });
      const assume: { hit: RuleSet[]; miss: RuleSet[]; restMiss?: boolean } = {
        hit: [],
        miss: [],
        ...(restMiss !== undefined ? { restMiss } : {}),
      };
      if (ruleSets !== undefined) {
        if (!ruleSets || typeof ruleSets !== "object" || Array.isArray(ruleSets))
          return failure("INVALID_REQUEST", { paths: ["ruleSets"] });
        const used = usedRuleSets(profile);
        for (const [id, hit] of Object.entries(ruleSets)) {
          if (typeof hit !== "boolean") return failure("INVALID_REQUEST", { paths: ["ruleSets"] });
          const ref = used.get(id);
          if (!ref) return failure("ASSUMPTION_UNKNOWN_RULESET", { paths: ["ruleSets"] });
          assume[hit ? "hit" : "miss"].push(ref);
        }
      }
      try {
        const result = sdk.explainProfile(profile, request as RouteRequest, assume as Assumptions);
        if (!result.ok)
          return failure(result.diagnostics[0]?.code ?? "INVALID_ASSUMPTIONS", {
            paths: ["ruleSets"],
          });
        print({ ...result, profile: profileKey });
        return result.ok ? 0 : 1;
      } catch (e) {
        const d = definitionDiagnostic(e);
        return failure("INVALID_REQUEST", d?.paths ? { paths: d.paths } : {});
      }
    }
    const built = await runBuild(definition, {
      validation: flags.has("--validation"),
      dryRun: flags.has("--dry-run"),
    });
    print(built);
    return built.exitCode;
  } finally {
    console.log = log;
    console.info = info;
    cjsLoader.unregister();
    await loader.unregister();
  }
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if ((error as NodeJS.ErrnoException | undefined)?.code === "EPIPE") {
    process.exitCode = 0;
  } else {
    process.exitCode = failure("UNEXPECTED_FAILURE");
  }
}
