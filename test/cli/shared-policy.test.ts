import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// @use-case docs/feature/targets/use-case/check-device-target.md
test("README routes both Surge releases and Linux to Edge and preserves the batch on mismatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-shared-"));
  const file = join(root, "proxylang.config.ts");
  const run = (status: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout;
  };
  try {
    const readme = await readFile("README.md", "utf8");
    const example = readme
      .split("```ts\n")[1]!
      .split("```")[0]!
      .replace('"proxylang"', JSON.stringify(resolve("dist/index.js")));
    await writeFile(file, example);
    assert.match(run(0, "check"), /3 passed, 0 failed/);
    for (const key of ["laptop", "desktop", "gateway"]) {
      assert.ok(
        run(0, "explain", "--profile", key, "--request", '{"domain":"chat.example"}').includes(
          key + ": matched → edge",
        ),
      );
    }
    run(0, "build", "--validation");
    const out = join(root, "generated", "out");
    const first = await readlink(out);
    for (const name of ["laptop.conf", "desktop.conf"]) {
      assert.match(await readFile(join(out, name), "utf8"), /^DOMAIN-SUFFIX,chat\.example,Edge$/m);
    }
    const gateway = JSON.parse(await readFile(join(out, "gateway.json"), "utf8"));
    assert.deepEqual(gateway.route.rules[1].domain_suffix, ["chat.example"]);
    assert.equal(gateway.route.rules[1].outbound, "Edge");
    await writeFile(file, example.replace("6.11.0", "6.11.9"));
    assert.match(run(1, "build", "--validation"), /TARGET_UNSUPPORTED +target\.version/);
    assert.equal(await readlink(out), first);
    await writeFile(file, example.replace("to: edge", "to: outbound.direct"));
    assert.match(run(1, "check"), /0 passed, 3 failed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
