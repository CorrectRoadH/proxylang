// @concord-file
// @concord-implements docs/feature/build/library.md
import { lstat, mkdir, readdir, readlink, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const UUID_DIR = /^[a-f0-9-]{36}$/;
const LEGACY_DIR = /^legacy-[a-f0-9-]{36}$/;

export type PruneOptions = {
  readonly keep?: number;
  readonly dryRun?: boolean;
};

export type PruneResult = {
  readonly ok: boolean;
  readonly exitCode: 0 | 1;
  readonly code: string;
  readonly active?: string;
  readonly kept: readonly string[];
  readonly removed: readonly string[];
  readonly skippedLegacy: readonly string[];
};

export async function pruneOutputDirectory(
  outDir: string,
  options: { readonly keep: number; readonly dryRun: boolean },
): Promise<PruneResult> {
  const root = resolve(outDir);
  const generations = join(root, ".generations");
  const output = join(root, "out");
  const lock = join(root, ".build-lock");
  let locked = false;

  try {
    let rootStat;
    try {
      rootStat = await lstat(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
          ok: true,
          exitCode: 0,
          code: options.dryRun ? "DRY_RUN" : "PRUNED",
          kept: [],
          removed: [],
          skippedLegacy: [],
        };
      }
      throw error;
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return {
        ok: false,
        exitCode: 1,
        code: "UNSAFE_OUTPUT_DIRECTORY",
        kept: [],
        removed: [],
        skippedLegacy: [],
      };
    }

    if (!options.dryRun) {
      try {
        await mkdir(lock, { mode: 0o700 });
        locked = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          return {
            ok: false,
            exitCode: 1,
            code: "OUTPUT_LOCKED",
            kept: [],
            removed: [],
            skippedLegacy: [],
          };
        }
        throw error;
      }
    }

    let activeId: string | undefined;
    try {
      const outStat = await lstat(output);
      if (outStat.isSymbolicLink()) {
        const target = await readlink(output);
        if (!/^\.generations\/(?:legacy-)?[a-f0-9-]{36}$/.test(target)) {
          return {
            ok: false,
            exitCode: 1,
            code: "UNMANAGED_OUTPUT_LINK",
            kept: [],
            removed: [],
            skippedLegacy: [],
          };
        }
        const targetStat = await lstat(join(root, target));
        if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
          return {
            ok: false,
            exitCode: 1,
            code: "UNSAFE_OUTPUT_DIRECTORY",
            kept: [],
            removed: [],
            skippedLegacy: [],
          };
        }
        activeId = target.slice(".generations/".length);
      } else if (!outStat.isDirectory()) {
        return {
          ok: false,
          exitCode: 1,
          code: "UNSAFE_OUTPUT_DIRECTORY",
          kept: [],
          removed: [],
          skippedLegacy: [],
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    let genStat;
    try {
      genStat = await lstat(generations);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
          ok: true,
          exitCode: 0,
          code: options.dryRun ? "DRY_RUN" : "PRUNED",
          ...(activeId ? { active: activeId } : {}),
          kept: [],
          removed: [],
          skippedLegacy: [],
        };
      }
      throw error;
    }
    if (!genStat.isDirectory() || genStat.isSymbolicLink()) {
      return {
        ok: false,
        exitCode: 1,
        code: "UNSAFE_OUTPUT_DIRECTORY",
        kept: [],
        removed: [],
        skippedLegacy: [],
      };
    }

    const entries = await readdir(generations);
    const managed: { id: string; mtimeMs: number }[] = [];
    const skippedLegacy: string[] = [];

    for (const name of entries) {
      if (LEGACY_DIR.test(name)) {
        skippedLegacy.push(name);
        continue;
      }
      if (!UUID_DIR.test(name)) continue;
      const entryStat = await lstat(join(generations, name));
      if (!entryStat.isDirectory() || entryStat.isSymbolicLink()) continue;
      managed.push({ id: name, mtimeMs: entryStat.mtimeMs });
    }
    skippedLegacy.sort();

    managed.sort((a, b) => b.mtimeMs - a.mtimeMs || b.id.localeCompare(a.id));

    const kept: string[] = [];
    const keptSet = new Set<string>();
    if (activeId && managed.some((entry) => entry.id === activeId)) {
      kept.push(activeId);
      keptSet.add(activeId);
    }
    for (const entry of managed) {
      if (kept.length >= options.keep) break;
      if (!keptSet.has(entry.id)) {
        kept.push(entry.id);
        keptSet.add(entry.id);
      }
    }

    const removed = managed.filter((entry) => !keptSet.has(entry.id)).map((entry) => entry.id);

    if (!options.dryRun) {
      for (const id of removed) {
        await rm(join(generations, id), { recursive: true, force: true });
      }
    }

    return {
      ok: true,
      exitCode: 0,
      code: options.dryRun ? "DRY_RUN" : "PRUNED",
      ...(activeId ? { active: activeId } : {}),
      kept,
      removed,
      skippedLegacy,
    };
  } catch {
    return {
      ok: false,
      exitCode: 1,
      code: "PRUNE_FAILED",
      kept: [],
      removed: [],
      skippedLegacy: [],
    };
  } finally {
    if (locked) {
      await rm(lock, { recursive: true, force: true }).catch(() => {});
    }
  }
}
