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
  singbox,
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

// @feature docs/feature/build/library.md#runbuild
test("runBuild dryRun structurally redacts Stash auth and every secret field across all four engines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-dryrun-all-engines-"));
  try {
    const prodSecrets = [
      "PROD_HY2_AUTH_TOKEN",
      "PROD_TROJAN_PASS",
      "PROD_ANYTLS_PASS",
      "PROD_SS_PASS",
      "PROD_SOCKS_USER",
      "PROD_SOCKS_PASS",
      "PROD_HTTP_USER",
      "PROD_HTTP_PASS",
      "11111111-2222-4333-8444-555555555555",
      "22222222-3333-4444-8555-666666666666",
      "tskey-auth-PROD-SURGE-TS",
      "tskey-auth-PROD-SB-TS",
      "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=",
      "PROD_HTTP_API_PASS",
      "PROD_EXT_CTRL_PASS",
      "PROD_MANAGED_QUERY_SECRET",
    ];
    const valSecrets = [
      "VAL_HY2_AUTH_TOKEN",
      "VAL_TROJAN_PASS",
      "VAL_ANYTLS_PASS",
      "VAL_SS_PASS",
      "VAL_SOCKS_USER",
      "VAL_SOCKS_PASS",
      "VAL_HTTP_USER",
      "VAL_HTTP_PASS",
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
      "tskey-auth-VAL-SURGE-TS",
      "tskey-auth-VAL-SB-TS",
      "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
      "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ=",
      "VAL_HTTP_API_PASS",
      "VAL_EXT_CTRL_PASS",
      "VAL_MANAGED_QUERY_SECRET",
    ];
    const secrets = defineSecrets({
      HY2_PASS: { value: prodSecrets[0]!, validation: valSecrets[0]! },
      TROJAN_PASS: { value: prodSecrets[1]!, validation: valSecrets[1]! },
      ANYTLS_PASS: { value: prodSecrets[2]!, validation: valSecrets[2]! },
      SS_PASS: { value: prodSecrets[3]!, validation: valSecrets[3]! },
      SOCKS_USER: { value: prodSecrets[4]!, validation: valSecrets[4]! },
      SOCKS_PASS: { value: prodSecrets[5]!, validation: valSecrets[5]! },
      HTTP_USER: { value: prodSecrets[6]!, validation: valSecrets[6]! },
      HTTP_PASS: { value: prodSecrets[7]!, validation: valSecrets[7]! },
      VMESS_UUID: { value: prodSecrets[8]!, validation: valSecrets[8]! },
      VLESS_UUID: { value: prodSecrets[9]!, validation: valSecrets[9]! },
      SURGE_TS_KEY: { value: prodSecrets[10]!, validation: valSecrets[10]! },
      SB_TS_KEY: { value: prodSecrets[11]!, validation: valSecrets[11]! },
      WG_PRIV: { value: prodSecrets[12]!, validation: valSecrets[12]! },
      WG_PSK: { value: prodSecrets[13]!, validation: valSecrets[13]! },
      HTTP_API_PASS: { value: prodSecrets[14]!, validation: valSecrets[14]! },
      EXT_CTRL_PASS: { value: prodSecrets[15]!, validation: valSecrets[15]! },
      MANAGED_TOKEN: { value: prodSecrets[16]!, validation: valSecrets[16]! },
    });

    const hy2 = proxy.hysteria2({
      id: "hy2",
      name: "Hy2",
      server: "192.0.2.10",
      port: 443,
      password: secrets.HY2_PASS,
    });
    const trojan = proxy.trojan({
      id: "trojan",
      server: "192.0.2.11",
      port: 443,
      password: secrets.TROJAN_PASS,
    });
    const anytls = proxy.anytls({
      id: "anytls",
      server: "192.0.2.12",
      port: 443,
      password: secrets.ANYTLS_PASS,
    });
    const ss = proxy.shadowsocks({
      id: "ss",
      server: "192.0.2.13",
      port: 8388,
      method: "aes-256-gcm",
      password: secrets.SS_PASS,
    });
    const socks = proxy.socks5({
      id: "socks",
      server: "192.0.2.14",
      port: 1080,
      username: secrets.SOCKS_USER,
      password: secrets.SOCKS_PASS,
    });
    const http = proxy.http({
      id: "http",
      server: "192.0.2.15",
      port: 8080,
      username: secrets.HTTP_USER,
      password: secrets.HTTP_PASS,
    });
    const vmess = proxy.vmess({
      id: "vmess",
      server: "192.0.2.16",
      port: 443,
      uuid: secrets.VMESS_UUID,
    });
    const vless = proxy.vless({
      id: "vless",
      server: "192.0.2.17",
      port: 443,
      uuid: secrets.VLESS_UUID,
    });
    const allNodes = [hy2, trojan, anytls, ss, socks, http, vmess, vless];

    const surgeTs = surge.tailscale({
      id: "sts",
      sectionName: "SurgeTS",
      authKey: secrets.SURGE_TS_KEY,
      hostname: "mac",
    });
    const surgeWg = surge.wireguard({
      id: "swg",
      sectionName: "SurgeWG",
      privateKey: secrets.WG_PRIV,
      selfIp: "192.0.2.2",
      peers: [
        {
          publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          endpoint: "192.0.2.3:51820",
          allowedIps: ["192.0.2.0/24"],
          presharedKey: secrets.WG_PSK,
        },
      ],
    });
    const sbTs = singbox.tailscale({
      id: "sbts",
      hostname: "box",
      stateDirectory: "state/sbts",
      acceptRoutes: true,
      bootstrapResolver: "192.0.2.53",
      authKey: secrets.SB_TS_KEY,
    });

    const makeDef = (domains: readonly string[]) =>
      defineBuild({
        outDir: dir,
        secrets,
        profiles: {
          mac: defineProfile({
            target: { engine: "surge", platform: "macos", version: "6.12.0" },
            surge: {
              managed: {
                url: "https://config.example.com/mac.conf",
                query: { token: secrets.MANAGED_TOKEN },
                intervalSeconds: 3600,
                strict: false,
              },
              general: {
                "http-api": { password: secrets.HTTP_API_PASS, listen: "127.0.0.1:6171" },
                "external-controller-access": {
                  password: secrets.EXT_CTRL_PASS,
                  listen: "127.0.0.1:6170",
                },
              },
            },
            proxies: [...allNodes, surgeTs, surgeWg],
            groups: [],
            routes: defineRoutes({ when: match.domain(domains), to: hy2 }),
            fallback: outbound.direct,
          }),
          box: defineProfile({
            target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
            singBox: {
              mode: "standalone",
              listener: { port: 16900, resolver: "192.0.2.53" },
            },
            proxies: [...allNodes, sbTs],
            groups: [],
            routes: defineRoutes({ when: match.domain(domains), to: hy2 }),
            fallback: outbound.direct,
          }),
          mihomo: defineProfile({
            target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
            mihomo: { mode: "fragment" },
            proxies: allNodes,
            groups: [],
            routes: defineRoutes({ when: match.domain(domains), to: hy2 }),
            fallback: outbound.direct,
          }),
          stash: defineProfile({
            target: { engine: "stash", platform: "macos", version: "5.0.0" },
            proxies: allNodes,
            groups: [],
            routes: defineRoutes({ when: match.domain(domains), to: hy2 }),
            fallback: outbound.direct,
          }),
        },
      });

    const assertNoSecrets = (payload: unknown) => {
      const serialized = JSON.stringify(payload);
      for (const secret of [...prodSecrets, ...valSecrets]) {
        assert.equal(serialized.includes(secret), false, `leaked secret ${secret}`);
      }
    };

    const initial = makeDef(["a.example.com"]);
    const dryInitial = await runBuild(initial, { dryRun: true });
    assert.equal(dryInitial.code, "DRY_RUN");
    assert.equal(dryInitial.diff?.length, 4);
    assert.ok(dryInitial.diff!.every((d) => d.status === "added"));
    assertNoSecrets(dryInitial);
    const stashAdded = dryInitial.diff!.find((d) => d.file === "stash.yaml")!;
    assert.ok(stashAdded.changes.some((c) => c.line.includes("auth: <redacted>")));

    const published = await runBuild(initial);
    assert.equal(published.code, "PUBLISHED");
    const prodStash = await readFile(join(dir, "out", "stash.yaml"), "utf8");
    assert.match(prodStash, /auth: PROD_HY2_AUTH_TOKEN/);

    // Validation dryRun against production artifacts must see zero diffs across all 4 engines.
    const dryValidationVsProd = await runBuild(initial, { validation: true, dryRun: true });
    assert.equal(dryValidationVsProd.code, "DRY_RUN");
    assert.deepEqual(
      dryValidationVsProd.diff!.map((d) => [d.file, d.status]),
      [
        ["box.json", "unchanged"],
        ["mac.conf", "unchanged"],
        ["mihomo.yaml", "unchanged"],
        ["stash.yaml", "unchanged"],
      ],
    );
    assertNoSecrets(dryValidationVsProd);

    // Modifying a route must report only the route diff in Stash (and all other engines) with no secret leak.
    const updated = makeDef(["a.example.com", "b.example.com"]);
    const dryUpdated = await runBuild(updated, { validation: true, dryRun: true });
    assert.equal(dryUpdated.code, "DRY_RUN");
    const stashDiff = dryUpdated.diff!.find((d) => d.file === "stash.yaml")!;
    assert.equal(stashDiff.status, "modified");
    assert.equal(stashDiff.added, 1);
    assert.equal(stashDiff.removed, 0);
    assert.deepEqual(stashDiff.changes, [
      { kind: "added", section: "rules", line: "  - DOMAIN,b.example.com,Hy2" },
    ]);
    assertNoSecrets(dryUpdated);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/library.md#runbuild
test("runBuild dryRun preserves redacted placeholders when a secret is a substring of <redacted>", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-dryrun-short-"));
  try {
    const secrets = defineSecrets({
      SHORT_PASS: { value: "PROD_LONG_PASS", validation: "ed" },
    });
    const hy2 = proxy.hysteria2({
      id: "hy2",
      server: "192.0.2.10",
      port: 443,
      password: secrets.SHORT_PASS,
    });
    const def = defineBuild({
      outDir: dir,
      secrets,
      profiles: {
        stash: defineProfile({
          target: { engine: "stash", platform: "macos", version: "5.0.0" },
          proxies: [hy2],
          groups: [],
          routes: defineRoutes({ when: match.domain("a.example.com"), to: hy2 }),
          fallback: outbound.direct,
        }),
      },
    });
    const dry = await runBuild(def, { validation: true, dryRun: true });
    assert.equal(dry.code, "DRY_RUN");
    const authLine = dry.diff![0]!.changes.find((c) => c.line.includes("auth:"));
    assert.equal(authLine?.line.trim(), "auth: <redacted>");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
