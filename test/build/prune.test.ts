import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  defineBuild,
  defineProfile,
  outbound,
  pruneGenerations,
  runBuild,
} from "../../src/index.js";

const exec = promisify(execFile);
const cli = resolve("dist/cli.js");

const minimalProfile = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
});

// @feature docs/feature/build/library.md#prunegenerations
test("pruneGenerations keeps active generation, newest entries, and skips legacy backups", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-prune-"));
  try {
    const def = defineBuild({ outDir: dir, profiles: { mac: minimalProfile } });
    for (let i = 0; i < 4; i++) {
      const built = await runBuild(def, { validation: true });
      assert.equal(built.code, "PUBLISHED");
    }

    const genDir = join(dir, ".generations");
    const activeTarget = await readlink(join(dir, "out"));
    const activeId = activeTarget.slice(".generations/".length);
    const allIds = (await readdir(genDir)).sort();
    assert.equal(allIds.length, 4);

    // Make active generation appear oldest to verify active is always preserved.
    const baseTime = Date.now() / 1000 - 1000;
    let step = 1;
    for (const id of allIds) {
      const t = id === activeId ? baseTime : baseTime + step++ * 10;
      await utimes(join(genDir, id), t, t);
    }

    const legacyName = "legacy-00000000-0000-4000-8000-000000000000";
    await mkdir(join(genDir, legacyName), { mode: 0o700 });

    const preview = await pruneGenerations(def, { keep: 2, dryRun: true });
    assert.equal(preview.ok, true);
    assert.equal(preview.code, "DRY_RUN");
    assert.equal(preview.active, activeId);
    assert.equal(preview.kept.length, 2);
    assert.ok(preview.kept.includes(activeId));
    assert.equal(preview.removed.length, 2);
    assert.deepEqual(preview.skippedLegacy, [legacyName]);
    assert.equal((await readdir(genDir)).length, 5);

    const pruned = await pruneGenerations(def, { keep: 2 });
    assert.equal(pruned.ok, true);
    assert.equal(pruned.code, "PRUNED");
    assert.deepEqual(pruned.kept, preview.kept);
    assert.deepEqual(pruned.removed, preview.removed);
    assert.deepEqual(pruned.skippedLegacy, [legacyName]);

    const remaining = await readdir(genDir);
    assert.equal(remaining.length, 3);
    assert.ok(remaining.includes(activeId));
    assert.ok(remaining.includes(legacyName));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/library.md#prunegenerations
test("pruneGenerations validates options, lock contention, and unmanaged links", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-prune-guard-"));
  try {
    const def = defineBuild({ outDir: dir, profiles: { mac: minimalProfile } });

    const badKeep = await pruneGenerations(def, { keep: 0 });
    assert.equal(badKeep.ok, false);
    assert.equal(badKeep.code, "INVALID_PRUNE_OPTIONS");

    const noOut = await pruneGenerations(defineBuild({ profiles: { mac: minimalProfile } }));
    assert.equal(noOut.ok, false);
    assert.equal(noOut.code, "OUTPUT_DIRECTORY_REQUIRED");

    await mkdir(join(dir, ".build-lock"), { mode: 0o700 });
    const locked = await pruneGenerations(def);
    assert.equal(locked.ok, false);
    assert.equal(locked.code, "OUTPUT_LOCKED");
    await rm(join(dir, ".build-lock"), { recursive: true, force: true });

    await symlink("/tmp", join(dir, "out"), "dir");
    const unmanaged = await pruneGenerations(def);
    assert.equal(unmanaged.ok, false);
    assert.equal(unmanaged.code, "UNMANAGED_OUTPUT_LINK");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/cli.md
test("CLI prune supports --keep, --dry-run, and --json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-cli-prune-"));
  try {
    await writeFile(
      join(dir, "proxylang.config.ts"),
      `import { defineBuild, defineProfile, outbound } from ${JSON.stringify(resolve("dist/index.js"))};
const mac = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
});
export default defineBuild({ outDir: "generated", profiles: { mac } });
`,
    );

    for (let i = 0; i < 3; i++) {
      await exec(process.execPath, [cli, "build", "--validation"], { cwd: dir });
    }

    const dry = await exec(process.execPath, [cli, "prune", "--keep", "1", "--dry-run"], {
      cwd: dir,
    });
    assert.match(dry.stdout, /kept: 1, would remove: 2\nDRY_RUN/);

    const ran = await exec(process.execPath, [cli, "prune", "--keep", "1", "--json"], {
      cwd: dir,
    });
    const parsed = JSON.parse(ran.stdout) as {
      ok: boolean;
      code: string;
      kept: string[];
      removed: string[];
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.code, "PRUNED");
    assert.equal(parsed.kept.length, 1);
    assert.equal(parsed.removed.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
