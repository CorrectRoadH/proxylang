import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import * as sdk from "proxylang";
import {
  defineBuild,
  defineProfile,
  defineRoutes,
  defineProxyGroup,
  checkBuild,
  proxy,
  group,
  surge,
  match,
  outbound,
  ProfileDefinitionError,
} from "proxylang";
import { fixtureSecrets } from "../fixtures/scenarios.js";
const edge = (id = "edge") =>
  proxy.trojan({ id, server: "192.0.2.10", port: 443, password: fixtureSecrets.TEST_PASSWORD });
const target = { engine: "surge", platform: "macos", version: "6.12.0" } as const;
function fixture() {
  const node = edge();
  return {
    target,
    proxies: [node],
    groups: [],
    routes: defineRoutes({ when: match.domain("example.com"), to: node }),
    fallback: node,
  };
}
const check = (input: Parameters<typeof defineProfile>[0]) =>
  checkBuild(defineBuild({ profiles: { fixture: defineProfile(input) }, secrets: fixtureSecrets }));
const codes = (result: ReturnType<typeof checkBuild>) =>
  result.profiles.flatMap((p) => p.diagnostics.map((d) => d.code));
const throws = (fn: () => unknown, code: string) =>
  assert.throws(fn, (e: unknown) => e instanceof ProfileDefinitionError && e.code === code);
// @feature docs/feature/profile/library/README.md
test("public exports contain only the documented Profile API", () => {
  for (const name of [
    "compile",
    "render",
    "explain",
    "targetCatalog",
    "policy",
    "strategy",
    "defineRoute",
    "secret",
    "secrets",
    "mihomo",
    "compileProfile",
  ])
    assert.equal(name in sdk, false, name);
  assert.deepEqual(Object.keys(surge.match).sort(), ["ipAsn", "ipCidr6", "macAddress"]);
  assert.deepEqual(Object.keys(surge.ruleSets), ["lan", "system"]);
});
// @feature docs/feature/profile/library/README.md#输入快照与预算
test("snapshots copy containers, preserve SDK identity, flatten and deduplicate resources only", () => {
  const input = fixture();
  const node = input.proxies[0]!;
  const profile = defineProfile({
    ...input,
    proxies: [[node], node],
    routes: [input.routes, input.routes],
  });
  input.proxies.length = 0;
  assert.equal(profile.proxies[0], node);
  assert.equal(profile.proxies.length, 1);
  assert.equal(profile.routes.length, 2);
  assert.equal(profile.routes[0]!.to, node);
  assert.equal(profile.fallback, node);
  assert.ok(Object.isFrozen(profile.routes));
  assert.ok(Object.isFrozen(node));
  assert.equal(
    checkBuild(defineBuild({ profiles: { one: profile, two: profile }, secrets: fixtureSecrets }))
      .ok,
    true,
  );
});
// @feature docs/feature/profile/library/README.md#错误
test("definitions reject accessors, cycles, expanded DAGs, metadata and forged resources", () => {
  let reads = 0;
  throws(
    () =>
      defineProfile({
        ...fixture(),
        get surge() {
          reads++;
          return {};
        },
      }),
    "INVALID_PROFILE_DEFINITION",
  );
  assert.equal(reads, 0);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  throws(
    () => defineProfile({ ...fixture(), routes: cycle as never }),
    "INVALID_PROFILE_DEFINITION",
  );
  let dag: unknown[] = [];
  for (let i = 0; i < 20; i++) dag = [dag, dag];
  throws(() => defineProfile({ ...fixture(), routes: dag as never }), "INVALID_PROFILE_DEFINITION");
  throws(() => defineProfile({ ...fixture(), fallback: { ...edge() } }), "INVALID_RESOURCE");
  throws(() => defineProfile({ ...fixture(), proxies: [{ ...edge() }] }), "INVALID_RESOURCE");
  throws(
    () => defineRoutes({ when: match.domain("example.com"), to: "edge" as never }),
    "INVALID_RESOURCE",
  );
  throws(() => proxy.trojan({ ...edge(), region: "TEST" } as never), "UNKNOWN_FIELD");
  throws(
    () => defineProfile({ ...fixture(), singBox: {} } as never),
    "PROFILE_EXTENSION_UNSUPPORTED",
  );
  throws(
    () => defineProxyGroup({ id: "empty", algorithm: group.select(), members: [] }),
    "EMPTY_FRAGMENT",
  );
  throws(() => match.all([]), "EMPTY_FRAGMENT");
});
// @feature docs/feature/targets/README.md#诊断
test("check reports all reference and id errors in every Profile with author origins", () => {
  const node = edge();
  const duplicate = edge();
  const unlisted = edge("other");
  const p = defineProfile({
    target,
    proxies: [node, duplicate],
    groups: [],
    routes: defineRoutes({ when: match.domain("example.com"), to: unlisted }),
    fallback: unlisted,
  });
  const result = checkBuild(defineBuild({ profiles: { one: p, two: p }, secrets: fixtureSecrets }));
  assert.equal(result.code, "CHECK_FAILED");
  for (const p of result.profiles) {
    assert.ok(p.diagnostics.some((d) => d.code === "DUPLICATE_ID"));
    assert.equal(p.diagnostics.filter((d) => d.code === "UNLISTED_EXIT").length, 2);
    for (const d of p.diagnostics) {
      assert.equal(d.profile, p.key);
      assert.ok(d.origin?.file.endsWith("profile.test.ts"));
      assert.ok(d.origin!.line > 0);
    }
  }
});
// @feature docs/feature/profile/library/proxies.md#builder
test("builder forks keep protocol and referenced objects without mutating the base", () => {
  const relay = edge("relay");
  const base = edge();
  const builder = proxy.builder(base);
  const a = builder.via(relay).name("Named").build();
  const b = builder.name("Other").build();
  assert.notEqual(a, base);
  assert.equal(a.password, base.password);
  assert.equal(a.via, relay);
  assert.equal(b.via, undefined);
  assert.equal(base.name, undefined);
  const direct = builder.via(outbound.direct).build();
  assert.equal(direct.via, outbound.direct);
  throws(() => builder.via({ builtin: "DIRECT" } as never), "INVALID_RESOURCE");
  throws(() => builder.via("relay" as never), "INVALID_RESOURCE");
  throws(() => proxy.builder({ ...base }), "INVALID_RESOURCE");
  throws(
    () => defineProfile({ ...fixture(), proxies: [builder as never] }),
    "INVALID_PROFILE_DEFINITION",
  );
});
// @feature docs/feature/profile/library/conditions.md#通用条件
for (const method of ["domain", "domainSuffix", "ipCidr", "sourceIp", "processName"] as const)
  test(`${method} supports empty and ordered immutable batches`, () => {
    const values =
      method === "ipCidr"
        ? ["192.0.2.0/24", "2001:db8::/32"]
        : method === "sourceIp"
          ? ["192.0.2.1", "192.0.2.2"]
          : ["one.example", "two.example"];
    const construct = match[method] as (values: readonly string[]) => { value: string }[];
    const conditions = construct(values);
    assert.deepEqual(
      conditions.map((c) => c.value),
      values,
    );
    assert.deepEqual(construct([]), []);
    assert.ok(Object.isFrozen(conditions));
    assert.ok(Object.isFrozen(conditions[0]));
    values[0] = "changed";
    assert.notEqual(conditions[0]!.value, "changed");
  });
// @feature docs/feature/targets/README.md#原生名字
test("name conflicts, builtin collisions and unsafe names fail on every engine", () => {
  for (const t of [
    target,
    { engine: "sing-box", platform: "linux", version: "1.14.4" },
    { engine: "mihomo", platform: "linux", version: "1.19.34" },
    { engine: "stash", platform: "macos", version: "5.0.0" },
  ] as const) {
    const make = (name: string) => proxy.trojan({ ...edge(), name });
    const base = {
      target: t,
      proxies: [],
      groups: [],
      routes: [],
      fallback: outbound.direct,
      ...(t.engine === "sing-box" ? { singBox: { mode: "fragment" } } : {}),
    };
    for (const name of ["bad,name", "bad\nname", " leading", "pl-reserved"])
      assert.ok(codes(check({ ...base, proxies: [make(name)] } as never)).includes("NAME_UNSAFE"));
    assert.ok(
      codes(check({ ...base, proxies: [make("DIRECT")] } as never)).includes(
        "DUPLICATE_NATIVE_NAME",
      ),
    );
    const a = make("Same"),
      b = proxy.trojan({ ...edge("other"), name: "Same" });
    assert.ok(
      codes(check({ ...base, proxies: [a, b] } as never)).includes("DUPLICATE_NATIVE_NAME"),
    );
  }
});
// @feature docs/feature/profile/library/README.md#分组算法
test("auto selections expose concrete algorithms and reject Stash", () => {
  const n = edge();
  const automatic = defineProxyGroup({ id: "automatic", algorithm: group.auto(), members: n });
  for (const [t, expected] of [
    [target, "surge-smart"],
    [{ engine: "sing-box", platform: "linux", version: "1.14.4" }, "urltest"],
    [{ engine: "mihomo", platform: "linux", version: "1.19.34" }, "urltest"],
    [{ engine: "stash", platform: "macos", version: "5.0.0" }, null],
  ] as const) {
    const result = check({
      target: t,
      proxies: [n],
      groups: [automatic],
      routes: [],
      fallback: automatic,
      ...(t.engine === "sing-box" ? { singBox: { mode: "fragment" } } : {}),
    } as never);
    assert.equal(result.ok, expected !== null);
    if (expected)
      assert.ok(
        result.profiles[0]!.selections.some(
          (s) => s.kind === "algorithm" && s.algorithm === expected,
        ),
      );
    else assert.ok(codes(result).includes("GROUP_ALGORITHM_UNSUPPORTED"));
  }
});

// @feature docs/feature/routing-cases/library.md#routecase
test("case expect preserves registered object identity and reports unlisted objects", () => {
  const input = fixture();
  const expected = input.proxies[0]!;
  const profile = defineProfile({
    ...input,
    cases: [[{ name: "example", request: { domain: "example.com" }, expect: expected }]],
  });
  assert.equal(profile.cases![0]!.expect, expected);
  assert.equal(check(profile).ok, true);
  const unlisted = edge("other");
  const failed = check({ ...input, cases: [{ name: "example", request: {}, expect: unlisted }] });
  assert.ok(
    failed.profiles[0]!.diagnostics.some(
      (d) => d.code === "UNLISTED_EXIT" && d.path === "cases[0].expect",
    ),
  );
  throws(
    () =>
      defineProfile({
        ...input,
        cases: [{ name: "example", request: {}, expect: "edge" as never }],
      }),
    "INVALID_RESOURCE",
  );
});

// @feature docs/feature/profile/library/surge.md#分组测试参数
test("Surge group display and test hints validate algorithm compatibility and are ignored on non-Surge targets", () => {
  const n = edge();
  const options = {
    hidden: true,
    category: "ops",
    url: "https://test.example.com/probe",
    intervalSeconds: 300,
    timeoutSeconds: 10,
  };
  const tested = defineProxyGroup({
    id: "tested",
    algorithm: group.select(),
    members: [n],
    surge: options,
  });
  const autoHidden = defineProxyGroup({
    id: "auto-hidden",
    algorithm: group.auto(),
    members: [n],
    surge: { hidden: true, category: "ops" },
  });
  const base = { proxies: [n], groups: [tested], routes: [], fallback: n };
  assert.equal(check({ ...base, target }).ok, true);
  assert.equal(check({ ...base, target, groups: [tested, autoHidden] }).ok, true);
  for (const t of [
    { engine: "sing-box", platform: "linux", version: "1.14.4" },
    { engine: "mihomo", platform: "linux", version: "1.19.34" },
    { engine: "stash", platform: "macos", version: "5.0.0" },
  ] as const) {
    const result = check({
      ...base,
      target: t,
      ...(t.engine === "sing-box" ? { singBox: { mode: "fragment" } } : {}),
      groups: t.engine === "stash" ? [tested] : [tested, autoHidden],
    } as never);
    assert.equal(result.ok, true);
  }
  for (const algorithm of [surge.smart(), group.auto()])
    assert.ok(
      codes(
        check({
          ...base,
          target,
          groups: [
            defineProxyGroup({ id: "smart-tested", algorithm, members: [n], surge: options }),
          ],
        }),
      ).includes("GROUP_OPTION_UNSUPPORTED"),
    );
  assert.ok(
    codes(
      check({
        ...base,
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        singBox: { mode: "fragment" },
        groups: [
          defineProxyGroup({
            id: "auto-tested",
            algorithm: group.auto(),
            members: [n],
            surge: options,
          }),
          defineProxyGroup({
            id: "urltest-hidden",
            algorithm: group.urltest({ url: "https://test.example.com/probe" }),
            members: [n],
            surge: { hidden: true },
          }),
        ],
      } as never),
    ).includes("GROUP_OPTION_UNSUPPORTED"),
  );
  for (const patch of [
    { intervalSeconds: 0 },
    { timeoutSeconds: 3601 },
    { intervalSeconds: 2147483648 },
    { url: "ftp://test.example.com/" },
    { unexpected: true },
  ])
    assert.throws(() =>
      defineProxyGroup({
        id: "invalid",
        algorithm: group.select(),
        members: [n],
        surge: { ...options, ...patch },
      }),
    );
  throws(
    () =>
      defineProxyGroup({
        id: "flat",
        algorithm: group.select(),
        members: [n],
        url: options.url,
      } as never),
    "UNKNOWN_FIELD",
  );
});

// @feature docs/feature/profile/library/proxies.md#目标选项与-udp
test("HTTP Surge testUrl is ignored on non-Surge targets while traffic-affecting Surge proxy options remain errors", () => {
  const httpNode = proxy.http({
    id: "http-tested",
    server: "198.51.100.10",
    port: 3128,
    password: fixtureSecrets.TEST_PASSWORD,
    surge: { testUrl: "https://www.gstatic.com/generate_204" },
  });
  const tcpRoute = defineRoutes({ when: match.network("tcp"), to: httpNode });
  const fallback = edge();
  for (const [t, ext] of [
    [target, {}],
    [
      { engine: "sing-box", platform: "linux", version: "1.14.4" },
      { singBox: { mode: "fragment" } },
    ],
    [{ engine: "mihomo", platform: "linux", version: "1.19.34" }, {}],
    [{ engine: "stash", platform: "macos", version: "5.0.0" }, {}],
  ] as const) {
    assert.equal(
      check({
        target: t,
        proxies: [httpNode, fallback],
        groups: [],
        routes: tcpRoute,
        fallback,
        ...ext,
      } as never).ok,
      true,
    );
  }
  const ssTcpOnly = proxy.shadowsocks({
    id: "ss-tcp",
    server: "198.51.100.11",
    port: 8388,
    method: "aes-256-gcm",
    password: fixtureSecrets.TEST_PASSWORD,
    surge: { udpRelay: false },
  });
  assert.ok(
    codes(
      check({
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        singBox: { mode: "fragment" },
        proxies: [ssTcpOnly, fallback],
        groups: [],
        routes: defineRoutes({ when: match.network("tcp"), to: ssTcpOnly }),
        fallback,
      } as never),
    ).includes("PROXY_OPTION_UNSUPPORTED"),
  );
  const portableTrojan = proxy.trojan({
    id: "portable-trojan",
    server: "198.51.100.12",
    port: 443,
    password: fixtureSecrets.TEST_PASSWORD,
    serverName: "edge.example.com",
    skipCertVerify: true,
    tcpFastOpen: true,
    surge: { udpRelay: true },
  });
  for (const [t, ext] of [
    [target, {}],
    [
      { engine: "sing-box", platform: "linux", version: "1.14.4" },
      { singBox: { mode: "fragment" } },
    ],
    [{ engine: "mihomo", platform: "linux", version: "1.19.34" }, {}],
    [{ engine: "stash", platform: "macos", version: "5.0.0" }, {}],
  ] as const) {
    assert.equal(
      check({
        target: t,
        proxies: [portableTrojan],
        groups: [],
        routes: [],
        fallback: portableTrojan,
        ...ext,
      } as never).ok,
      true,
    );
  }
  const portableSocks5 = proxy.socks5({
    id: "portable-socks5",
    server: "198.51.100.14",
    port: 1080,
    password: fixtureSecrets.TEST_PASSWORD,
    surge: { udpRelay: true },
  });
  for (const [t, ext] of [
    [target, {}],
    [
      { engine: "sing-box", platform: "linux", version: "1.14.4" },
      { singBox: { mode: "fragment" } },
    ],
    [{ engine: "mihomo", platform: "linux", version: "1.19.34" }, {}],
    [{ engine: "stash", platform: "macos", version: "5.0.0" }, {}],
  ] as const) {
    assert.equal(
      check({
        target: t,
        proxies: [portableSocks5],
        groups: [],
        routes: [],
        fallback: portableSocks5,
        ...ext,
      } as never).ok,
      true,
    );
  }
  const anytlsUdp = proxy.anytls({
    id: "anytls-udp",
    server: "198.51.100.13",
    port: 443,
    password: fixtureSecrets.TEST_PASSWORD,
    surge: { udpRelay: true },
  });
  for (const t of [
    { engine: "mihomo", platform: "linux", version: "1.19.34" },
    { engine: "stash", platform: "macos", version: "5.0.0" },
  ] as const) {
    assert.ok(
      codes(
        check({
          target: t,
          proxies: [anytlsUdp, fallback],
          groups: [],
          routes: defineRoutes({ when: match.network("tcp"), to: anytlsUdp }),
          fallback,
        } as never),
      ).includes("PROXY_OPTION_UNSUPPORTED"),
    );
  }
});

// @feature docs/feature/profile/library/conditions.md#真实-ip-域名
test("realIp flattens, deduplicates, lowers to Surge always-real-ip, and checks standalone vs fragment modes", async () => {
  const { runBuild } = await import("proxylang");
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const input = fixture();
  const profile = defineProfile({
    ...input,
    realIp: [
      ["*.local", "internal.example"],
      ["*.internal.example", "INTERNAL.EXAMPLE", "stun.*"],
    ],
  });
  assert.deepEqual(profile.realIp, ["*.local", "internal.example", "*.internal.example", "stun.*"]);
  assert.ok(Object.isFrozen(profile.realIp));
  assert.deepEqual(defineProfile(input).realIp, []);

  // Conflict with surge.general["always-real-ip"] when realIp is non-empty
  throws(
    () =>
      defineProfile({
        ...input,
        realIp: ["internal.example"],
        surge: { general: { "always-real-ip": ["*.local"] } },
      }),
    "REAL_IP_CONFLICT",
  );
  // Empty realIp does not conflict with legacy surge.general["always-real-ip"]
  assert.equal(
    check({
      ...input,
      realIp: [],
      surge: { general: { "always-real-ip": ["*.local"] } },
    }).ok,
    true,
  );

  // Invalid patterns rejected
  for (const bad of ["", "a, b", "foo bar", "a".repeat(254), 42])
    throws(() => defineProfile({ ...input, realIp: [bad as never] }), "INVALID_FIELD");

  // Surge renders always-real-ip in [General] even without surge.general, and group.auto() renders hidden/category
  const autoHidden = defineProxyGroup({
    id: "auto-hidden",
    name: "Auto Hidden",
    algorithm: group.auto(),
    members: [input.proxies[0]!],
    surge: { hidden: true, category: "ops" },
  });
  const surgeWithAuto = defineProfile({
    ...input,
    groups: [autoHidden],
    realIp: [
      ["*.local", "internal.example"],
      ["*.internal.example", "INTERNAL.EXAMPLE", "stun.*"],
    ],
  });
  const dir = mkdtempSync(path.join(tmpdir(), "proxylang-realip-"));
  try {
    const built = await runBuild(
      defineBuild({ outDir: dir, profiles: { surge: surgeWithAuto }, secrets: fixtureSecrets }),
      { validation: true },
    );
    assert.equal(built.published, true);
    const content = readFileSync(path.join(built.active!, "surge.conf"), "utf8");
    assert.match(
      content,
      /^always-real-ip = \*\.local, internal\.example, \*\.internal\.example, stun\.\*$/m,
    );
    assert.match(content, /^Auto Hidden = smart, edge, hidden=true, category=ops$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Standalone sing-box & Mihomo accept realIp; fragment modes reject non-empty realIp with DNS_UNSUPPORTED
  const n = edge();
  const common = {
    proxies: [n],
    groups: [],
    routes: [],
    fallback: n,
    realIp: ["internal.example", "*.internal.example"],
  };
  assert.equal(
    check({
      ...common,
      target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
      singBox: { mode: "standalone", listener: { port: 7890, resolver: "1.1.1.1" } },
    } as never).ok,
    true,
  );
  assert.equal(
    check({
      ...common,
      target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
      mihomo: { mode: "standalone", listener: { port: 7890, resolver: "1.1.1.1" } },
    } as never).ok,
    true,
  );
  for (const [t, ext] of [
    [
      { engine: "sing-box", platform: "linux", version: "1.14.4" },
      { singBox: { mode: "fragment" } },
    ],
    [{ engine: "mihomo", platform: "linux", version: "1.19.34" }, { mihomo: { mode: "fragment" } }],
    [{ engine: "stash", platform: "macos", version: "5.0.0" }, {}],
  ] as const) {
    const failed = check({ ...common, target: t, ...ext } as never);
    assert.ok(
      failed.profiles[0]!.diagnostics.some(
        (d) => d.code === "DNS_UNSUPPORTED" && d.path === "realIp",
      ),
    );
    assert.equal(check({ ...common, realIp: [], target: t, ...ext } as never).ok, true);
  }
});

// @feature docs/feature/profile/library/README.md#资源与-profile
test("all flattened Profile lists are readonly arrays and SDK-created elements retain identity", async () => {
  const { dnsRule } = await import("proxylang");
  const input = fixture();
  const rule = dnsRule("example.com", "192.0.2.53");
  const profile = defineProfile({
    ...input,
    dns: [[rule]],
    realIp: [["*.local"], "internal.example"],
    cases: [[{ name: "example", request: {}, expect: input.proxies[0]! }]],
  });
  assert.equal(profile.dns[0], rule);
  assert.deepEqual(profile.realIp, ["*.local", "internal.example"]);
  assert.equal(profile.routes[0], input.routes[0]);
  for (const array of [
    profile.proxies,
    profile.groups,
    profile.routes,
    profile.dns,
    profile.realIp,
    profile.cases,
  ])
    assert.ok(Array.isArray(array) && Object.isFrozen(array));
  const reused = defineProfile({
    ...input,
    dns: profile.dns,
    realIp: profile.realIp,
    cases: profile.cases,
  });
  assert.equal(reused.cases[0], profile.cases[0]);
  const empty = defineProfile(input);
  assert.deepEqual(empty.dns, []);
  assert.deepEqual(empty.realIp, []);
  assert.deepEqual(empty.cases, []);
});

// @feature docs/feature/profile/library/surge.md#general-与-host
test("Surge General accepts http-api-mcp on iOS and macOS and renders it in [General]", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { runBuild } = await import("../../dist/index.js");
  const input = fixture();
  const general = {
    "http-api": { password: fixtureSecrets.TEST_PASSWORD, listen: "0.0.0.0:6171" },
    "http-api-mcp": true,
  } as const;
  const iosProfile = defineProfile({
    ...input,
    target: { engine: "surge", platform: "ios", version: "6.0.0" },
    surge: { general },
  });
  const macProfile = defineProfile({
    ...input,
    target: { engine: "surge", platform: "macos", version: "6.12.0" },
    surge: { general: [general, { "http-api-mcp": false }] },
  });
  const dir = mkdtempSync(path.join(tmpdir(), "proxylang-http-api-mcp-"));
  try {
    const built = await runBuild(
      defineBuild({
        outDir: dir,
        profiles: { ios: iosProfile, mac: macProfile },
        secrets: fixtureSecrets,
      }),
      { validation: true },
    );
    assert.equal(built.published, true);
    const iosContent = readFileSync(path.join(built.active!, "ios.conf"), "utf8");
    assert.match(iosContent, /^http-api = test-only@0\.0\.0\.0:6171$/m);
    assert.match(iosContent, /^http-api-mcp = true$/m);
    const macContent = readFileSync(path.join(built.active!, "mac.conf"), "utf8");
    assert.match(macContent, /^http-api-mcp = false$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  throws(
    () =>
      defineProfile({
        ...input,
        surge: { general: { "http-api-mcp": "true" as never } },
      }),
    "INVALID_FIELD",
  );
});

// @feature docs/feature/profile/library/surge.md#general-与-host
test("Surge extraGeneral renders unmanaged options with warning and rejects managed or unsafe entries", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { runBuild } = await import("../../dist/index.js");
  const input = fixture();
  const profile = defineProfile({
    ...input,
    target: { engine: "surge", platform: "ios", version: "6.0.0" },
    surge: {
      general: { loglevel: "notify" },
      extraGeneral: [
        { "log-file-size-limit": 100, "allow-wifi-access": true },
        [{ "wifi-access-socks5-port": 6153, "custom-list": ["a", "b"] }],
      ],
    },
  });
  const checked = checkBuild(defineBuild({ profiles: { ios: profile }, secrets: fixtureSecrets }));
  assert.equal(checked.ok, true);
  assert.deepEqual(
    checked.profiles[0]!.diagnostics.filter((d) => d.code === "UNVERIFIED_SURGE_OPTION").map(
      (d) => [d.severity, d.path],
    ),
    [
      ["warning", "surge.extraGeneral.log-file-size-limit"],
      ["warning", "surge.extraGeneral.allow-wifi-access"],
      ["warning", "surge.extraGeneral.wifi-access-socks5-port"],
      ["warning", "surge.extraGeneral.custom-list"],
    ],
  );
  const dir = mkdtempSync(path.join(tmpdir(), "proxylang-extra-general-"));
  try {
    const built = await runBuild(
      defineBuild({ outDir: dir, profiles: { ios: profile }, secrets: fixtureSecrets }),
      { validation: true },
    );
    assert.equal(built.published, true);
    const content = readFileSync(path.join(built.active!, "ios.conf"), "utf8");
    assert.match(
      content,
      /\[General\]\nloglevel = notify\nlog-file-size-limit = 100\nallow-wifi-access = true\nwifi-access-socks5-port = 6153\ncustom-list = a, b\n/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const bad of [
    { loglevel: "info" },
    { "http-api": "key@0.0.0.0:6171" },
    { "http-api-mcp": true },
    { "udp-policy-not-supported-behaviour": "REJECT" },
    { BadKey: true },
    { "bad-value": "line1\nline2" },
    { "bad-list": ["a,b"] },
    { "bad-secret": fixtureSecrets.TEST_PASSWORD },
  ])
    throws(
      () => defineProfile({ ...input, surge: { extraGeneral: bad as never } }),
      "INVALID_FIELD",
    );
});

// @feature docs/feature/profile/library/surge.md#tailscale
test("Surge 6 tunnels support peer access, route advertising, WireGuard listenPort, and adaptive blockQuic", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { runBuild } = await import("../../dist/index.js");
  const ts = surge.tailscale({
    id: "home-ts",
    name: "Tailscale",
    sectionName: "HomeTS",
    authKey: fixtureSecrets.TEST_AUTH,
    hostname: "surge-iphone",
    exitNode: "edge-us",
    allowPeerAccess: true,
    advertiseExitNode: true,
    advertiseRoutes: ["192.168.0.0/24", "10.0.0.0/24"],
  });
  const wg = surge.wireguard({
    id: "home-wg",
    name: "WireGuard",
    sectionName: "HomeWG",
    privateKey: fixtureSecrets.TEST_KEY,
    selfIp: "10.8.0.1",
    listenPort: 51820,
    allowPeerAccess: true,
    peers: [
      {
        publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        allowedIps: ["10.8.0.2/32"],
      },
    ],
  });
  const adaptive = proxy.trojan({
    id: "adaptive",
    server: "192.0.2.10",
    port: 443,
    password: fixtureSecrets.TEST_PASSWORD,
    surge: { blockQuic: "adaptive" },
  });
  const profile = defineProfile({
    target: { engine: "surge", platform: "ios", version: "6.0.0" },
    proxies: [adaptive, ts, wg],
    groups: [],
    routes: [
      ...defineRoutes({ when: match.domain("ts.example"), to: ts }),
      ...defineRoutes({ when: match.domain("wg.example"), to: wg }),
    ],
    fallback: adaptive,
  });
  const dir = mkdtempSync(path.join(tmpdir(), "proxylang-surge6-"));
  try {
    const built = await runBuild(
      defineBuild({ outDir: dir, profiles: { ios: profile }, secrets: fixtureSecrets }),
      { validation: true },
    );
    assert.equal(built.published, true);
    const content = readFileSync(path.join(built.active!, "ios.conf"), "utf8");
    assert.match(content, /adaptive = trojan, .*block-quic=adaptive$/m);
    assert.match(content, /^allow-peer-access = true$/m);
    assert.match(content, /^exit-node = edge-us$/m);
    assert.match(content, /^advertise-exit-node = true$/m);
    assert.match(content, /^advertise-routes = 192\.168\.0\.0\/24, 10\.0\.0\.0\/24$/m);
    assert.match(content, /^listen-port = 51820$/m);
    assert.match(
      content,
      /^peer = \(public-key = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=, allowed-ips = "10\.8\.0\.2\/32"\)$/m,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  throws(
    () =>
      surge.tailscale({
        id: "bad-exit",
        sectionName: "BadExit",
        authKey: fixtureSecrets.TEST_AUTH,
        hostname: "client",
        exitNode: "edge-us\nallow-peer-access = true",
      }),
    "INVALID_FIELD",
  );
  // WireGuard peer without endpoint is rejected when listenPort is omitted
  throws(
    () =>
      surge.wireguard({
        id: "no-listen-wg",
        sectionName: "NoListenWG",
        privateKey: fixtureSecrets.TEST_KEY,
        selfIp: "10.8.0.1",
        peers: [
          {
            publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            allowedIps: ["10.8.0.2/32"],
          },
        ],
      }),
    "INVALID_FIELD",
  );
  // adaptive blockQuic is rejected on non-Surge targets
  const nonSurge = check({
    target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
    proxies: [adaptive],
    groups: [],
    routes: [],
    fallback: adaptive,
  } as never);
  assert.equal(nonSurge.ok, false);
  assert.ok(nonSurge.profiles[0]!.diagnostics.some((d) => d.code === "PROXY_OPTION_UNSUPPORTED"));
});
