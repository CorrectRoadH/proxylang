import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  defineBuild,
  defineProfile,
  defineProxyGroup,
  defineRoutes,
  defineSecrets,
  group,
  match,
  outbound,
  proxy,
  runBuild,
  surge,
} from "../../src/index.js";

const cli = resolve("dist/cli.js");

// @feature docs/feature/build/library.md#runbuild
test("runBuild dryRun reports added, unchanged, modified, removed without writing or leaking secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-dryrun-"));
  try {
    const secrets = defineSecrets({
      PROD_PASS: { value: "SUPER_SECRET_PROD_PASS", validation: "VALIDATION_PASS_TOKEN" },
      TS_KEY: { value: "tskey-auth-SUPER_SECRET_TS", validation: "tskey-auth-validation" },
      MANAGED_TOKEN: { value: "SECRET_MANAGED_TOKEN_999", validation: "validation-managed" },
      API_PASS: { value: "SECRET_API_PASS_888", validation: "validation-api" },
    });
    const edge = proxy.trojan({
      id: "edge",
      name: "Edge",
      server: "192.0.2.10",
      port: 443,
      password: secrets.PROD_PASS,
    });
    const tunnel = surge.tailscale({
      id: "ts",
      name: "Tailscale",
      sectionName: "HomeTS",
      authKey: secrets.TS_KEY,
      hostname: "device",
    });
    const select = defineProxyGroup({
      id: "main",
      name: "Main",
      algorithm: group.select(),
      members: [edge, outbound.direct],
    });
    const makeSurge = (domains: readonly string[]) =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        surge: {
          managed: {
            url: "https://config.example.com/mac.conf",
            query: { token: secrets.MANAGED_TOKEN },
            intervalSeconds: 3600,
            strict: false,
          },
          general: {
            "http-api": { password: secrets.API_PASS, listen: "127.0.0.1:6171" },
          },
        },
        proxies: [edge, tunnel],
        groups: [select],
        routes: defineRoutes({ when: match.domain(domains), to: select }),
        fallback: outbound.direct,
      });
    const singBox = defineProfile({
      target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
      proxies: [edge],
      groups: [select],
      routes: defineRoutes({ when: match.domain("a.example.com"), to: select }),
      fallback: outbound.direct,
      singBox: { mode: "fragment" },
    });

    const firstDef = defineBuild({
      outDir: dir,
      secrets,
      profiles: { mac: makeSurge(["a.example.com"]), box: singBox },
    });

    // 1. Before any build, dryRun marks everything added and does NOT create out/
    const dryFirst = await runBuild(firstDef, { dryRun: true });
    assert.equal(dryFirst.code, "DRY_RUN");
    assert.equal(dryFirst.published, false);
    assert.equal(dryFirst.exitCode, 0);
    assert.equal(dryFirst.diff?.length, 2);
    assert.ok(dryFirst.diff!.every((d) => d.status === "added" && d.added > 0 && d.removed === 0));
    await assert.rejects(() => access(join(dir, "out")));
    const serializedFirst = JSON.stringify(dryFirst);
    assert.doesNotMatch(
      serializedFirst,
      /SUPER_SECRET_PROD_PASS|SUPER_SECRET_TS|SECRET_MANAGED_TOKEN_999|SECRET_API_PASS_888/,
    );

    // 2. Publish with production secrets, then dryRun with --validation must report unchanged!
    const published = await runBuild(firstDef);
    assert.equal(published.code, "PUBLISHED");
    const prodConfBefore = await readFile(join(dir, "out", "mac.conf"), "utf8");

    const dryValidationVsProd = await runBuild(firstDef, { validation: true, dryRun: true });
    assert.equal(dryValidationVsProd.code, "DRY_RUN");
    assert.ok(dryValidationVsProd.diff!.every((d) => d.status === "unchanged"));
    assert.doesNotMatch(
      JSON.stringify(dryValidationVsProd),
      /SUPER_SECRET_PROD_PASS|VALIDATION_PASS_TOKEN|SECRET_MANAGED_TOKEN_999|validation-managed/,
    );

    // 3. Modify Surge route and remove sing-box profile -> reports modified + removed, out/ unchanged
    const updatedDef = defineBuild({
      outDir: dir,
      secrets,
      profiles: { mac: makeSurge(["a.example.com", "b.example.com"]) },
    });
    const dryUpdated = await runBuild(updatedDef, { validation: true, dryRun: true });
    assert.equal(dryUpdated.code, "DRY_RUN");
    const macDiff = dryUpdated.diff!.find((d) => d.file === "mac.conf")!;
    const boxDiff = dryUpdated.diff!.find((d) => d.file === "box.json")!;
    assert.equal(macDiff.status, "modified");
    assert.equal(macDiff.added, 1);
    assert.equal(macDiff.removed, 0);
    assert.deepEqual(macDiff.changes, [
      { kind: "added", section: "[Rule]", line: "DOMAIN,b.example.com,Main" },
    ]);
    assert.equal(boxDiff.status, "removed");
    assert.ok(boxDiff.removed > 0);
    assert.equal(await readFile(join(dir, "out", "mac.conf"), "utf8"), prodConfBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/cli.md#命令
test("CLI build --dry-run prints human diff and JSON diff without publishing", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-dryrun-"));
  try {
    const makeConfig = (domain: string) =>
      `import {defineBuild,defineProfile,proxy,defineSecrets,defineRoutes,match,outbound} from ${JSON.stringify(resolve("dist/index.js"))};
const secrets=defineSecrets({PASS:{value:'PROD_SECRET_VALUE',validation:'VALID_SECRET_VALUE'}});
const edge=proxy.trojan({id:'edge',server:'192.0.2.10',port:443,password:secrets.PASS});
export default defineBuild({outDir:'generated',secrets,profiles:{one:defineProfile({target:{engine:'surge',platform:'macos',version:'6.12.0'},proxies:[edge],groups:[],routes:defineRoutes({when:match.domain(${JSON.stringify(domain)}),to:edge}),fallback:outbound.direct})}});`;
    await writeFile(join(root, "proxylang.config.ts"), makeConfig("a.example.com"));
    const built = spawnSync(process.execPath, [cli, "build", "--validation", "--json"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(built.status, 0);

    await writeFile(join(root, "proxylang.config.ts"), makeConfig("b.example.com"));
    const human = spawnSync(process.execPath, [cli, "build", "--validation", "--dry-run"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(human.status, 0, human.stdout + human.stderr);
    assert.match(human.stdout, /~ one\.conf \(\+1 -1\)/);
    assert.match(human.stdout, /\[Rule\] - DOMAIN,a\.example\.com,edge/);
    assert.match(human.stdout, /\[Rule\] \+ DOMAIN,b\.example\.com,edge/);
    assert.match(human.stdout, /DRY_RUN/);
    assert.doesNotMatch(human.stdout, /PROD_SECRET_VALUE|VALID_SECRET_VALUE/);

    const jsonOut = spawnSync(
      process.execPath,
      [cli, "build", "--validation", "--dry-run", "--json"],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(jsonOut.status, 0);
    const parsed = JSON.parse(jsonOut.stdout) as {
      code: string;
      published: boolean;
      diff: { file: string; status: string; added: number; removed: number }[];
    };
    assert.equal(parsed.code, "DRY_RUN");
    assert.equal(parsed.published, false);
    assert.equal(parsed.diff[0]!.file, "one.conf");
    assert.equal(parsed.diff[0]!.status, "modified");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
