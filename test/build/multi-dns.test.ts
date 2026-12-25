import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  ProfileDefinitionError,
  checkBuild,
  defineBuild,
  defineProfile,
  dnsRule,
  outbound,
  runBuild,
} from "../../src/index.js";

// @feature docs/feature/targets/format/surge.md#dns-与隧道
test("multi-server dnsRule and surge.hosts render comma-separated server lists on Surge", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-multi-dns-"));
  try {
    const servers = ["192.0.2.52", "192.0.2.53"];
    const rules = dnsRule(["internal.example", "*.internal.example"], servers);
    servers.push("192.0.2.54");
    const built = await runBuild(
      defineBuild({
        outDir: root,
        profiles: {
          gateway: defineProfile({
            target: { engine: "surge", platform: "macos", version: "6.12.0" },
            proxies: [],
            groups: [],
            routes: [],
            fallback: outbound.direct,
            dns: rules,
            surge: {
              hosts: [
                {
                  pattern: "alias.example",
                  address: "target.example",
                  server: ["192.0.2.52", "https://dns.example.com/dns-query"],
                },
              ],
            },
          }),
          mobile: defineProfile({
            target: { engine: "surge", platform: "ios", version: "6.0.0" },
            proxies: [],
            groups: [],
            routes: [],
            fallback: outbound.direct,
            dns: rules,
          }),
        },
      }),
      { validation: true },
    );
    assert.equal(built.published, true, JSON.stringify(built));
    const gatewayConf = await readFile(join(built.active!, "gateway.conf"), "utf8");
    const mobileConf = await readFile(join(built.active!, "mobile.conf"), "utf8");
    assert.match(gatewayConf, /^internal\.example = server:192\.0\.2\.52,192\.0\.2\.53$/m);
    assert.match(gatewayConf, /^\*\.internal\.example = server:192\.0\.2\.52,192\.0\.2\.53$/m);
    assert.match(
      gatewayConf,
      /^alias\.example = target\.example, server:192\.0\.2\.52,https:\/\/dns\.example\.com\/dns-query$/m,
    );
    assert.match(mobileConf, /^internal\.example = server:192\.0\.2\.52,192\.0\.2\.53$/m);
    assert.match(mobileConf, /^\*\.internal\.example = server:192\.0\.2\.52,192\.0\.2\.53$/m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// @feature docs/feature/profile/library/conditions.md#dns-规则
test("multi-server dnsRule validates list shape, duplicates, and overlap conflicts", () => {
  assert.throws(
    () => dnsRule("internal.example", []),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => dnsRule("internal.example", ["192.0.2.52", "192.0.2.52"]),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => dnsRule("internal.example", ["192.0.2.52", "not-an-ip"]),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
  );

  // Overlapping rules with the same ordered server list (or scalar vs single-item list) are valid.
  const valid = defineProfile({
    target: { engine: "surge", platform: "macos", version: "6.12.0" },
    proxies: [],
    groups: [],
    routes: [],
    fallback: outbound.direct,
    dns: [
      dnsRule("*.internal.example", ["192.0.2.52", "192.0.2.53"]),
      dnsRule("app.internal.example", ["192.0.2.52", "192.0.2.53"]),
      dnsRule("*.single.example", "192.0.2.52"),
      dnsRule("app.single.example", ["192.0.2.52"]),
    ],
  });
  assert.equal(valid.dns.length, 4);

  // Overlapping rules with different server order or set conflict.
  assert.throws(
    () =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
        dns: [
          dnsRule("*.internal.example", ["192.0.2.52", "192.0.2.53"]),
          dnsRule("app.internal.example", ["192.0.2.53", "192.0.2.52"]),
        ],
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "DNS_RULE_CONFLICT",
  );

  // surge.hosts also rejects empty or duplicate server arrays.
  assert.throws(
    () =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
        surge: { hosts: [{ pattern: "a.example", server: ["192.0.2.52", "192.0.2.52"] }] },
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
  );
});

// @feature docs/feature/profile/library/conditions.md#dns-规则
test("sing-box rejects multi-server dnsRule without silent downgrade and keeps single-item list working", () => {
  const rejected = checkBuild(
    defineBuild({
      outDir: "out",
      profiles: {
        box: defineProfile({
          target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
          singBox: { mode: "standalone", listener: { port: 16900, resolver: "192.0.2.1" } },
          proxies: [],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          dns: dnsRule("internal.example", ["192.0.2.52", "192.0.2.53"]),
        }),
      },
    }),
  ).profiles[0]!;
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.diagnostics.some((d) => d.code === "DNS_UNSUPPORTED" && d.path === "dns[0].server"),
    JSON.stringify(rejected.diagnostics),
  );

  const singleOk = checkBuild(
    defineBuild({
      outDir: "out",
      profiles: {
        box: defineProfile({
          target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
          singBox: { mode: "standalone", listener: { port: 16900, resolver: "192.0.2.1" } },
          proxies: [],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          dns: dnsRule("internal.example", ["192.0.2.52"]),
        }),
      },
    }),
  ).profiles[0]!;
  assert.equal(singleOk.ok, true, JSON.stringify(singleOk.diagnostics));

  const tunLoop = checkBuild(
    defineBuild({
      outDir: "out",
      profiles: {
        box: defineProfile({
          target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
          singBox: {
            mode: "standalone",
            listener: { port: 16900, resolver: "192.0.2.1" },
            tun: {
              address: ["172.16.0.1/30"],
              stack: "mixed",
              autoRoute: true,
              strictRoute: true,
              dnsMode: "hijack",
            },
          },
          proxies: [],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          dns: dnsRule("internal.example", ["127.0.0.1"]),
        }),
      },
    }),
  ).profiles[0]!;
  assert.equal(tunLoop.ok, false);
  assert.ok(
    tunLoop.diagnostics.some((d) => d.code === "TUN_DNS_LOOP"),
    JSON.stringify(tunLoop.diagnostics),
  );
});
