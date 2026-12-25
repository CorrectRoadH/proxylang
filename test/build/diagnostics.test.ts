import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  defineBuild,
  defineProfile,
  defineRoutes,
  defineSecrets,
  defineProxyGroup,
  dnsRule,
  group,
  proxy,
  surge,
  singbox,
  match,
  ruleSet,
  outbound,
  checkBuild,
  explainProfile,
  type Profile,
} from "proxylang";
const surgeTarget = { engine: "surge", platform: "macos", version: "6.12.0" } as const;
const make = (p: Profile, secrets?: ReturnType<typeof defineSecrets>) =>
  checkBuild(defineBuild({ profiles: { one: p }, secrets })).profiles[0]!;
// @feature docs/feature/targets/README.md#诊断
test("unknown versions list exact releases for the requested platform", () => {
  for (const [engine, platform, version, supported] of [
    ["surge", "macos", "6.10.1", "6.9.1、6.10.0、6.11.0、6.12.0、6.13.0"],
    ["surge", "ios", "6.2.0", "5.22.0、5.23.0、6.0.0、6.1.0"],
    ["sing-box", "macos", "1.12.0", "1.14.4"],
    ["mihomo", "linux", "1.19.32", "1.19.34"],
    ["stash", "macos", "4.2.1", "5.0.0"],
  ] as const) {
    const result = make(
      defineProfile({
        target: { engine, platform, version } as never,
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
      }),
    );
    assert.equal(result.ok, false);
    const diagnostic = result.diagnostics.find((entry) => entry.code === "TARGET_UNSUPPORTED");
    assert.equal(diagnostic?.path, "target.version");
    assert.equal(diagnostic?.message, `${engine} ${platform} 支持版本：${supported}`);
  }
});
// @feature docs/feature/profile/library/README.md#秘密
test("undeclared handles report every use at its own resource, managed query and array path", () => {
  const declared = defineSecrets({ TEST_VALID: { value: "test-only", validation: "test-only" } });
  const other = defineSecrets({ TEST_SECRET: { value: "test-only", validation: "test-only" } });
  const relay = proxy.trojan({
    id: "relay",
    server: "192.0.2.1",
    port: 443,
    password: other.TEST_SECRET,
  });
  const exit = proxy.trojan({
    id: "exit",
    server: "192.0.2.2",
    port: 443,
    password: declared.TEST_VALID,
    via: relay,
  });
  const second = proxy.http({
    id: "second",
    server: "192.0.2.3",
    port: 8080,
    username: other.TEST_SECRET,
    password: other.TEST_SECRET,
  });
  const tunnel = surge.wireguard({
    id: "wg",
    sectionName: "example",
    privateKey: other.TEST_SECRET,
    selfIp: "192.0.2.4",
    peers: [
      {
        publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        endpoint: "192.0.2.5:51820",
        allowedIps: ["192.0.2.0/24"],
        presharedKey: other.TEST_SECRET,
      },
    ],
  });
  const profile = defineProfile({
    target: surgeTarget,
    proxies: [exit, relay, second, tunnel],
    groups: [],
    routes: [],
    fallback: outbound.direct,
    surge: {
      managed: {
        url: "https://config.example.com/profile",
        query: { first: other.TEST_SECRET, second: other.TEST_SECRET },
        intervalSeconds: 3600,
        strict: true,
      },
    },
  });
  const result = make(profile, declared);
  const diagnostics = result.diagnostics.filter((d) => d.code === "SECRET_UNDECLARED");
  assert.deepEqual(
    new Set(diagnostics.map((d) => d.path)),
    new Set([
      "proxies.relay.password",
      "proxies.second.username",
      "proxies.second.password",
      "proxies.wg.privateKey",
      "proxies.wg.peers[0].presharedKey",
      "surge.managed.query.first",
      "surge.managed.query.second",
    ]),
  );
  const relayError = diagnostics.find((d) => d.path === "proxies.relay.password")!;
  const secondError = diagnostics.find((d) => d.path === "proxies.second.password")!;
  assert.ok(relayError.origin);
  assert.ok(secondError.origin);
  assert.notEqual(relayError.origin.line, secondError.origin.line);
});
// @feature docs/feature/targets/README.md#诊断
test("name and group errors do not suppress proxy option and platform checks or reset selections", () => {
  const secrets = defineSecrets({
    TEST_UUID: {
      value: "11111111-2222-4333-8444-555555555555",
      validation: "11111111-2222-4333-8444-555555555555",
    },
  });
  const node = proxy.vless({
    id: "edge",
    name: "bad,name",
    server: "192.0.2.1",
    port: 443,
    uuid: secrets.TEST_UUID,
    packetEncoding: "packetaddr",
  });
  const unsupported = defineProxyGroup({
    id: "test",
    algorithm: group.urltest({ url: "https://test.example.com/probe" }),
    members: [node],
  });
  const p = defineProfile({
    target: { engine: "surge", platform: "ios", version: "6.0.0" },
    proxies: [node],
    groups: [unsupported],
    routes: defineRoutes({ when: match.processName("Example"), to: node }),
    fallback: outbound.direct,
  });
  const result = make(p, secrets);
  for (const [code, path] of [
    ["NAME_UNSAFE", "proxies.edge.name"],
    ["GROUP_ALGORITHM_UNSUPPORTED", "groups.test.algorithm"],
    ["PROXY_OPTION_UNSUPPORTED", "proxies.edge.packetEncoding"],
    ["CONDITION_UNSUPPORTED", "routes[0].when"],
  ])
    assert.ok(
      result.diagnostics.some((d) => d.code === code && d.path === path),
      JSON.stringify(result),
    );
  assert.ok(result.selections.some((s) => s.kind === "name" && s.resource === "edge"));
  const explanation = explainProfile(p, {});
  assert.ok(!explanation.ok);
  assert.ok(explanation.diagnostics.some((d) => d.code === "PROXY_OPTION_UNSUPPORTED"));
});
// @feature docs/feature/targets/format/surge.md#vless
test("Surge rejects VLESS options that its exact targets cannot preserve", () => {
  const secrets = defineSecrets({
    TEST_UUID: {
      value: "11111111-2222-4333-8444-555555555555",
      validation: "11111111-2222-4333-8444-555555555555",
    },
  });
  const base = {
    server: "192.0.2.1",
    port: 443,
    uuid: secrets.TEST_UUID,
    utlsFingerprint: "chrome",
  } as const;
  const result = make(
    defineProfile({
      target: surgeTarget,
      proxies: [
        proxy.vless({ ...base, id: "tls", tls: { serverName: "tls.example.com" } }),
        proxy.vless({
          ...base,
          id: "reality",
          tls: { serverName: "reality.example.com", skipCertVerify: true },
          reality: {
            publicKey: "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            shortId: "",
          },
          transport: { type: "ws", path: "/" },
        }),
      ],
      groups: [],
      routes: [],
      fallback: outbound.direct,
    }),
    secrets,
  );
  assert.deepEqual(
    new Set(
      result.diagnostics.filter((d) => d.code === "PROXY_OPTION_UNSUPPORTED").map((d) => d.path),
    ),
    new Set([
      "proxies.tls.utlsFingerprint",
      "proxies.reality.tls.skipCertVerify",
      "proxies.reality.transport",
    ]),
  );
});
// @feature docs/feature/targets/README.md#诊断
test("same-code errors at independent paths survive diagnostic merging", () => {
  const ep = singbox.tailscale({
    id: "mesh",
    hostname: "example",
    stateDirectory: "/var/lib/example-diagnostic-mesh",
    acceptRoutes: true,
    bootstrapResolver: "192.0.2.53",
  });
  const g1 = defineProxyGroup({ id: "first", algorithm: group.auto(), members: [ep] });
  const g2 = defineProxyGroup({
    id: "second",
    algorithm: group.urltest({ url: "https://example.com/health" }),
    members: [ep],
  });
  const p = defineProfile({
    target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
    singBox: { mode: "standalone", listener: { port: 1080, resolver: "192.0.2.53" } },
    proxies: [ep],
    groups: [g1, g2],
    routes: [],
    fallback: outbound.direct,
  });
  const result = make(p);
  assert.ok(
    result.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "groups.first.members[0]",
    ),
  );
  assert.ok(
    result.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "groups.second.members[0]",
    ),
  );
  assert.equal(
    new Set(result.diagnostics.map((d) => JSON.stringify([d.code, d.path]))).size,
    result.diagnostics.length,
  );
});
// @feature docs/feature/profile/library/proxies.md#sing-box-tailscale-endpoint
test("a Tailscale endpoint is a selector member only in sing-box standalone", () => {
  const endpoint = singbox.tailscale({
    id: "mesh",
    hostname: "example",
    stateDirectory: "identities/mesh",
    acceptRoutes: true,
    bootstrapResolver: "192.0.2.53",
  });
  const selector = defineProxyGroup({ id: "home", algorithm: group.select(), members: [endpoint] });
  const shared = { proxies: [endpoint], groups: [selector], routes: [], fallback: selector };
  const target = { engine: "sing-box", platform: "linux", version: "1.14.4" } as const;
  const standalone = make(
    defineProfile({
      ...shared,
      target,
      singBox: { listener: { port: 1080, resolver: "192.0.2.53" } },
    }),
  );
  assert.equal(standalone.ok, true, JSON.stringify(standalone));
  const fragment = make(defineProfile({ ...shared, target, singBox: { mode: "fragment" } }));
  assert.ok(
    fragment.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "groups.home.members[0]",
    ),
  );
});
// @feature docs/feature/profile/library/conditions.md#dns-规则
test("Tailscale DNS checks Profile ownership, target mode and overlapping resolvers", () => {
  const options = {
    id: "mesh",
    hostname: "example",
    stateDirectory: "identities/mesh",
    acceptRoutes: true,
    bootstrapResolver: "192.0.2.53",
  };
  const endpoint = singbox.tailscale(options);
  const target = { engine: "sing-box", platform: "linux", version: "1.14.4" } as const;
  const base = {
    target,
    proxies: [endpoint],
    groups: [],
    routes: [],
    fallback: outbound.direct,
    dns: dnsRule(["*.mesh.example", "other.example"], { endpoint }),
    singBox: {
      listener: { port: 1080, resolver: "192.0.2.53" },
      tun: {
        address: ["172.16.0.1/30"],
        stack: "mixed",
        autoRoute: false,
        strictRoute: false,
        dnsMode: "disabled",
      },
    } as const,
  };
  assert.equal(base.dns[0]!.server.endpoint, endpoint);
  const valid = make(
    defineProfile({
      ...base,
      dns: [base.dns, dnsRule("host.mesh.example", { endpoint, acceptDefaultResolvers: false })],
    }),
  );
  assert.equal(valid.ok, true, JSON.stringify(valid));
  assert.throws(
    () =>
      defineProfile({
        ...base,
        dns: [base.dns, dnsRule("host.mesh.example", { endpoint, acceptDefaultResolvers: true })],
      }),
    { code: "DNS_RULE_CONFLICT" },
  );
  assert.throws(() => dnsRule("mesh.example", { endpoint: { ...endpoint } }), {
    code: "INVALID_FIELD",
  });
  const inconsistent = make(
    defineProfile({
      ...base,
      dns: [base.dns, dnsRule("corp.example", { endpoint, acceptDefaultResolvers: true })],
    }),
  );
  assert.deepEqual(
    inconsistent.diagnostics.map(({ code, path }) => [code, path]),
    [["TAILSCALE_DNS_OPTIONS_CONFLICT", "dns[2].server.acceptDefaultResolvers"]],
  );
  const unlisted = make(defineProfile({ ...base, proxies: [singbox.tailscale(options)] }));
  assert.deepEqual(
    unlisted.diagnostics.map(({ code, path }) => [code, path]),
    [
      ["UNLISTED_EXIT", "dns[0].server.endpoint"],
      ["UNLISTED_EXIT", "dns[1].server.endpoint"],
    ],
  );
  const { singBox: _singBox, ...portable } = base;
  for (const profile of [
    defineProfile({ ...base, singBox: { mode: "fragment" } }),
    defineProfile({ ...portable, target: surgeTarget }),
  ]) {
    assert.ok(
      make(profile).diagnostics.some(
        (d) => d.code === "DNS_UNSUPPORTED" && d.path === "dns[0].server",
      ),
    );
  }
});
// @feature docs/feature/targets/README.md#诊断
test("every unsupported Surge exit and condition is located without hiding later target checks", () => {
  const targets = [
    { engine: "sing-box", platform: "linux", version: "1.14.4" },
    { engine: "mihomo", platform: "linux", version: "1.19.34" },
    { engine: "stash", platform: "macos", version: "5.0.0" },
  ] as const;
  for (const target of targets) {
    const g = defineProxyGroup({
      id: "choice",
      algorithm: group.select(),
      members: [outbound.rejectNoDrop],
    });
    const common = {
      proxies: [],
      groups: [g],
      routes: [
        defineRoutes({
          when: [
            surge.ruleSets.lan,
            surge.match.ipAsn(64512),
            surge.match.ipCidr6("2001:db8::/32"),
            surge.match.macAddress("02:ab:00:00:00:01"),
            match.sourcePort(2000),
          ],
          to: outbound.rejectDrop,
        }),
      ],
      fallback: outbound.rejectTinyGif,
      cases: [{ name: "unsupported expectation", request: {}, expect: outbound.rejectDrop }],
    };
    const p =
      target.engine === "sing-box"
        ? defineProfile({ ...common, target, singBox: { mode: "fragment" } })
        : target.engine === "mihomo"
          ? defineProfile({ ...common, target, mihomo: { mode: "fragment" } })
          : defineProfile({ ...common, target });
    const checked = checkBuild(defineBuild({ profiles: { one: p } }));
    const result = checked.profiles[0]!;
    assert.equal(checked.code, "CHECK_FAILED");
    assert.equal(checked.cases[0]?.outcome, "skipped");
    assert.ok(!result.ok);
    assert.ok(
      result.diagnostics.every((d) => d.path !== "$"),
      JSON.stringify(result),
    );
    for (const path of [
      "groups.choice.members[0]",
      "routes[0].to",
      "routes[1].to",
      "routes[2].to",
      "routes[3].to",
      "routes[4].to",
      "fallback",
      "cases[0].expect",
    ])
      assert.ok(
        result.diagnostics.some((d) => d.code === "EXIT_UNSUPPORTED" && d.path === path),
        JSON.stringify(result),
      );
    for (let i = 0; i < 4; i++)
      assert.ok(
        result.diagnostics.some(
          (d) =>
            d.code ===
              (i === 0 && target.engine === "stash"
                ? "RULESET_UNSUPPORTED"
                : "CONDITION_UNSUPPORTED") && d.path === `routes[${i}].when`,
        ),
        JSON.stringify(result),
      );
    if (target.engine === "stash")
      assert.ok(
        result.diagnostics.some(
          (d) => d.code === "CONDITION_UNSUPPORTED" && d.path === "routes[4].when",
        ),
      );
    assert.ok(result.selections.some((s) => s.kind === "name" && s.resource === "choice"));
  }
});
// @feature docs/feature/targets/README.md#诊断
test("missing rule-set sources and cross-engine tunnels do not suppress later condition errors", () => {
  const tunnel = surge.tailscale({
    id: "mesh",
    sectionName: "example",
    authKey: defineSecrets({ TEST_AUTH: { value: "test-only", validation: "test-only" } })
      .TEST_AUTH,
    hostname: "mesh.example",
  });
  const external = ruleSet({ id: "missing", surge: { url: "https://rules.example.com/list" } });
  const result = make(
    defineProfile({
      target: { engine: "stash", platform: "macos", version: "5.0.0" },
      proxies: [tunnel],
      groups: [],
      routes: defineRoutes({ when: [external, match.sourcePort(2000)], to: outbound.direct }),
      fallback: outbound.direct,
    }),
  );
  for (const code of ["TUNNEL_UNSUPPORTED", "RULESET_UNSUPPORTED", "CONDITION_UNSUPPORTED"])
    assert.ok(
      result.diagnostics.some((d) => d.code === code),
      JSON.stringify(result),
    );
  const missing = make(
    defineProfile({
      target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
      singBox: { mode: "fragment" },
      proxies: [],
      groups: [],
      routes: defineRoutes({
        when: [external, match.all(match.ipCidr("192.0.2.0/24"), match.network("tcp"))],
        to: outbound.direct,
      }),
      fallback: outbound.direct,
    }),
  );
  for (const code of ["RULESET_SOURCE_MISSING", "RESOLVE_NESTED"])
    assert.ok(
      missing.diagnostics.some((d) => d.code === code),
      JSON.stringify(missing),
    );
});

// @feature docs/feature/targets/format/surge.md#vless
test("Surge 6.11 rejects VLESS without rejecting other devices in check", () => {
  const secrets = defineSecrets({ UUID: { value: "11111111-2222-4333-8444-555555555555" } });
  const edge = proxy.vless({ id: "edge", server: "192.0.2.1", port: 443, uuid: secrets.UUID });
  const mac = (version: "6.11.0" | "6.12.0") =>
    defineProfile({
      target: { ...surgeTarget, version },
      proxies: [edge],
      groups: [],
      routes: [],
      fallback: edge,
    });
  const result = checkBuild(
    defineBuild({ secrets, profiles: { old: mac("6.11.0"), current: mac("6.12.0") } }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.profiles.find((p) => p.key === "current")?.ok, true);
  assert.ok(
    result.profiles
      .find((p) => p.key === "old")
      ?.diagnostics.some((d) => d.code === "PROTOCOL_UNSUPPORTED" && d.path === "proxies.edge"),
  );
});

// @feature docs/feature/targets/format/surge.md#vless
test("VLESS and explicit TLS fingerprints have distinct Mac and iOS release boundaries", () => {
  const secrets = defineSecrets({ UUID: { value: "11111111-2222-4333-8444-555555555555" } });
  for (const [target, expected] of [
    [{ engine: "surge", platform: "ios", version: "5.23.0" }, "PROTOCOL_UNSUPPORTED"],
    [{ engine: "surge", platform: "ios", version: "6.0.0" }, "PROXY_OPTION_UNSUPPORTED"],
    [{ engine: "surge", platform: "ios", version: "6.1.0" }, undefined],
    [{ engine: "surge", platform: "macos", version: "6.11.0" }, "PROTOCOL_UNSUPPORTED"],
    [{ engine: "surge", platform: "macos", version: "6.12.0" }, "PROXY_OPTION_UNSUPPORTED"],
    [{ engine: "surge", platform: "macos", version: "6.13.0" }, undefined],
  ] as const) {
    const edge = proxy.vless({
      id: "edge",
      server: "192.0.2.1",
      port: 443,
      uuid: secrets.UUID,
      tls: { serverName: "tls.example.com" },
      utlsFingerprint: "chrome",
    });
    const result = make(
      defineProfile({ target, proxies: [edge], groups: [], routes: [], fallback: edge }),
      secrets,
    );
    assert.equal(result.ok, expected === undefined, JSON.stringify(result.diagnostics));
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      expected ? [expected] : [],
    );
  }
});

// @feature docs/feature/targets/README.md#诊断
test("Surge emits per-deduplicated EXTERNAL_RULESET_UNVERIFIED warnings aligned with sing-box and mihomo", () => {
  const first = ruleSet({
    id: "first",
    surge: { url: "https://rules.example.com/a.txt" },
    singBox: { url: "https://rules.example.com/a.json", format: "source", intervalSeconds: 86400 },
    mihomo: {
      url: "https://rules.example.com/a.yaml",
      format: "yaml",
      behavior: "domain",
      intervalSeconds: 86400,
    },
  });
  const alias = ruleSet({
    id: "alias",
    surge: { url: "https://rules.example.com/a.txt", noResolve: true },
    singBox: { url: "https://rules.example.com/a.json", format: "source", intervalSeconds: 86400 },
    mihomo: {
      url: "https://rules.example.com/a.yaml",
      format: "yaml",
      behavior: "domain",
      intervalSeconds: 86400,
    },
  });
  const second = ruleSet({
    id: "second",
    surge: { url: "https://rules.example.com/b.txt" },
    singBox: { url: "https://rules.example.com/b.json", format: "source", intervalSeconds: 86400 },
    mihomo: {
      url: "https://rules.example.com/b.yaml",
      format: "yaml",
      behavior: "domain",
      intervalSeconds: 86400,
    },
  });
  const surgeProfile = defineProfile({
    target: surgeTarget,
    proxies: [],
    groups: [],
    routes: [
      defineRoutes({ when: surge.ruleSets.lan, to: outbound.direct }),
      defineRoutes({ when: [first, alias, match.not(second)], to: outbound.reject }),
    ],
    fallback: outbound.direct,
  });
  const singBoxProfile = defineProfile({
    target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
    singBox: { mode: "fragment" },
    proxies: [],
    groups: [],
    routes: defineRoutes({ when: [first, alias, match.not(second)], to: outbound.reject }),
    fallback: outbound.direct,
  });
  const mihomoProfile = defineProfile({
    target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
    mihomo: { mode: "fragment" },
    proxies: [],
    groups: [],
    routes: defineRoutes({ when: [first, alias, match.not(second)], to: outbound.reject }),
    fallback: outbound.direct,
  });
  for (const profile of [surgeProfile, singBoxProfile, mihomoProfile]) {
    const result = make(profile);
    assert.equal(result.ok, true, JSON.stringify(result));
    const warnings = result.diagnostics.filter((d) => d.code === "EXTERNAL_RULESET_UNVERIFIED");
    assert.deepEqual(
      warnings.map((d) => [d.severity, d.path, d.message]),
      [
        ["warning", "ruleSets.first", "External content is owned by the client"],
        ["warning", "ruleSets.second", "External content is owned by the client"],
      ],
      profile.target.engine,
    );
  }
});

// @feature docs/feature/targets/README.md#诊断
test("SHADOWED_ROUTE warns on strictly shadowed top-level atomic routes without failing check", () => {
  const rsA = ruleSet({
    id: "rs-a",
    surge: { url: "https://rules.example.com/a.txt", includeSniffed: true },
    singBox: {
      url: "https://rules.example.com/a.json",
      format: "source",
      intervalSeconds: 86400,
      resolve: true,
    },
    mihomo: {
      url: "https://rules.example.com/a.yaml",
      format: "yaml",
      behavior: "domain",
      intervalSeconds: 86400,
    },
  });
  const rsANarrow = ruleSet({
    id: "rs-a-narrow",
    surge: { url: "https://rules.example.com/a.txt", noResolve: true },
    singBox: {
      url: "https://rules.example.com/a.json",
      format: "source",
      intervalSeconds: 86400,
      resolve: true,
    },
    mihomo: {
      url: "https://rules.example.com/a.yaml",
      format: "yaml",
      behavior: "domain",
      intervalSeconds: 86400,
    },
  });
  const surgeProfile = defineProfile({
    target: surgeTarget,
    proxies: [],
    groups: [],
    routes: [
      ...defineRoutes({ when: match.domain("exact.example"), to: outbound.direct }),
      ...defineRoutes({ when: match.domain("exact.example"), to: outbound.reject }),
      ...defineRoutes({
        when: match.domainSuffix("example.com", { includeSniffed: true }),
        to: outbound.direct,
      }),
      ...defineRoutes({ when: match.domain("example.com"), to: outbound.reject }),
      ...defineRoutes({ when: match.domain("api.example.com"), to: outbound.reject }),
      ...defineRoutes({ when: match.domainSuffix("sub.example.com"), to: outbound.reject }),
      ...defineRoutes({ when: match.ipCidr("192.0.2.0/24"), to: outbound.direct }),
      ...defineRoutes({
        when: match.ipCidr("192.0.2.0/24", { noResolve: true }),
        to: outbound.reject,
      }),
      ...defineRoutes({ when: match.ipCidr("2001:db8::/32"), to: outbound.direct }),
      ...defineRoutes({
        when: surge.match.ipCidr6("2001:db8:0::/32", { noResolve: true }),
        to: outbound.reject,
      }),
      ...defineRoutes({ when: surge.match.ipAsn(64512), to: outbound.direct }),
      ...defineRoutes({
        when: surge.match.ipAsn(64512, { noResolve: true }),
        to: outbound.reject,
      }),
      ...defineRoutes({ when: match.sourceIp("192.0.2.1"), to: outbound.direct }),
      ...defineRoutes({ when: match.sourceIp("192.0.2.1/32"), to: outbound.reject }),
      ...defineRoutes({ when: match.processName("Example"), to: outbound.direct }),
      ...defineRoutes({ when: match.processName("Example"), to: outbound.reject }),
      ...defineRoutes({ when: surge.match.macAddress("02:ab:00:00:00:01"), to: outbound.direct }),
      ...defineRoutes({ when: surge.match.macAddress("02:AB:00:00:00:01"), to: outbound.reject }),
      ...defineRoutes({ when: match.port(80, 90), to: outbound.direct }),
      ...defineRoutes({ when: match.port(85), to: outbound.reject }),
      ...defineRoutes({ when: match.sourcePort(2000, 2010), to: outbound.direct }),
      ...defineRoutes({ when: match.sourcePort(2000, 2010), to: outbound.reject }),
      ...defineRoutes({ when: match.network("udp"), to: outbound.direct }),
      ...defineRoutes({ when: match.network("udp"), to: outbound.reject }),
      ...defineRoutes({ when: surge.ruleSets.lan, to: outbound.direct }),
      ...defineRoutes({ when: surge.ruleSets.lan, to: outbound.reject }),
      ...defineRoutes({ when: rsA, to: outbound.direct }),
      ...defineRoutes({ when: rsANarrow, to: outbound.reject }),
    ],
    fallback: outbound.direct,
  });
  const surgeResult = make(surgeProfile);
  assert.equal(surgeResult.ok, true, JSON.stringify(surgeResult));
  const shadowed = surgeResult.diagnostics.filter((d) => d.code === "SHADOWED_ROUTE");
  assert.deepEqual(
    shadowed.map((d) => [d.severity, d.path, d.message]),
    [
      ["warning", "routes[1]", "Route is shadowed by routes[0]"],
      ["warning", "routes[3]", "Route is shadowed by routes[2]"],
      ["warning", "routes[4]", "Route is shadowed by routes[2]"],
      ["warning", "routes[5]", "Route is shadowed by routes[2]"],
      ["warning", "routes[7]", "Route is shadowed by routes[6]"],
      ["warning", "routes[9]", "Route is shadowed by routes[8]"],
      ["warning", "routes[11]", "Route is shadowed by routes[10]"],
      ["warning", "routes[13]", "Route is shadowed by routes[12]"],
      ["warning", "routes[15]", "Route is shadowed by routes[14]"],
      ["warning", "routes[17]", "Route is shadowed by routes[16]"],
      ["warning", "routes[19]", "Route is shadowed by routes[18]"],
      ["warning", "routes[21]", "Route is shadowed by routes[20]"],
      ["warning", "routes[23]", "Route is shadowed by routes[22]"],
      ["warning", "routes[25]", "Route is shadowed by routes[24]"],
      ["warning", "routes[27]", "Route is shadowed by routes[26]"],
    ],
  );
  assert.ok(shadowed.every((d) => d.origin?.file.endsWith("diagnostics.test.ts")));

  for (const engine of ["sing-box", "mihomo"] as const) {
    const target =
      engine === "sing-box"
        ? ({ engine: "sing-box", platform: "linux", version: "1.14.4" } as const)
        : ({ engine: "mihomo", platform: "linux", version: "1.19.34" } as const);
    const p = defineProfile({
      target,
      ...(engine === "sing-box"
        ? { singBox: { mode: "fragment" } }
        : { mihomo: { mode: "fragment" } }),
      proxies: [],
      groups: [],
      routes: defineRoutes({ when: [rsA, rsANarrow], to: outbound.direct }),
      fallback: outbound.direct,
    } as never);
    const r = make(p);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(
      r.diagnostics.filter((d) => d.code === "SHADOWED_ROUTE").map((d) => [d.path, d.message]),
      [["routes[1]", "Route is shadowed by routes[0]"]],
      engine,
    );
  }
});

// @feature docs/feature/targets/README.md#诊断
test("SHADOWED_ROUTE avoids false positives for compound conditions, narrower options and distinct targets", () => {
  const rsNoResolve = ruleSet({
    id: "rs-no-resolve",
    surge: { url: "https://rules.example.com/same.txt", noResolve: true },
    singBox: {
      url: "https://rules.example.com/same.json",
      format: "source",
      intervalSeconds: 86400,
    },
  });
  const rsResolves = ruleSet({
    id: "rs-resolves",
    surge: { url: "https://rules.example.com/same.txt" },
    singBox: {
      url: "https://rules.example.com/same.json",
      format: "source",
      intervalSeconds: 86400,
      resolve: true,
    },
  });
  const rsSniffed = ruleSet({
    id: "rs-sniffed",
    surge: { url: "https://rules.example.com/same.txt", includeSniffed: true },
  });
  const surgeSafe = defineProfile({
    target: surgeTarget,
    proxies: [],
    groups: [],
    routes: [
      ...defineRoutes({
        when: [
          match.all(match.domain("compound.example"), match.network("tcp")),
          match.domain("compound.example"),
          match.all(match.domain("compound.example"), match.network("udp")),
          match.not(match.domain("neg.example")),
          match.not(match.domain("neg.example")),
          match.domain("narrow.example"),
          match.domainSuffix("narrow.example"),
          match.domain("sniff.example"),
          match.domain("sniff.example", { includeSniffed: true }),
          match.domainSuffix("example.com"),
          match.domain("notexample.com"),
          match.domain("sub.example.com", { includeSniffed: true }),
          match.ipCidr("192.0.2.0/24", { noResolve: true }),
          match.ipCidr("192.0.2.0/24"),
          surge.match.ipCidr6("2001:db8::/32", { noResolve: true }),
          surge.match.ipCidr6("2001:db8::/32"),
          surge.match.ipAsn(64512, { noResolve: true }),
          surge.match.ipAsn(64512),
          match.processName("Example"),
          match.processName("example"),
          match.port(80, 90),
          match.port(85, 95),
          surge.ruleSets.lan,
          surge.ruleSets.system,
          rsNoResolve,
          rsResolves,
          rsSniffed,
        ],
        to: outbound.direct,
      }),
    ],
    fallback: outbound.direct,
  });
  const surgeResult = make(surgeSafe);
  assert.equal(surgeResult.ok, true, JSON.stringify(surgeResult));
  assert.deepEqual(
    surgeResult.diagnostics.filter((d) => d.code === "SHADOWED_ROUTE"),
    [],
  );

  const singBoxSafe = defineProfile({
    target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
    singBox: { mode: "fragment" },
    proxies: [],
    groups: [],
    routes: defineRoutes({ when: [rsNoResolve, rsResolves], to: outbound.direct }),
    fallback: outbound.direct,
  });
  assert.deepEqual(
    make(singBoxSafe).diagnostics.filter((d) => d.code === "SHADOWED_ROUTE"),
    [],
  );

  const mihomoSafe = defineProfile({
    target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
    mihomo: { mode: "fragment" },
    proxies: [],
    groups: [],
    routes: defineRoutes({
      when: [match.ipCidr("192.0.2.0/24"), match.ipCidr("192.0.2.0/24", { noResolve: false })],
      to: outbound.direct,
    }),
    fallback: outbound.direct,
  });
  assert.deepEqual(
    make(mihomoSafe).diagnostics.filter((d) => d.code === "SHADOWED_ROUTE"),
    [],
  );
});
