import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkBuild,
  defineBuild,
  defineProfile,
  defineProxyGroup,
  defineRoutes,
  defineSecrets,
  dnsRule,
  group,
  match,
  outbound,
  ProfileDefinitionError,
  proxy,
  ruleSet,
  runBuild,
  singbox,
  surge,
} from "proxylang";
import { engineChecks as mihomoChecks } from "../../src/engines/mihomo/check.js";
import { engineChecks as stashChecks } from "../../src/engines/stash/check.js";
import { checkTarget } from "../../src/targets/check.js";
import type { NormalizedProfile } from "../../src/model/types.js";

const secrets = defineSecrets({
  TEST_PASSWORD: { value: "secret-pass", validation: "valid-pass" },
  TEST_AUTH: { value: "tskey-auth-test", validation: "tskey-auth-valid" },
});

const singBoxTarget = { engine: "sing-box", platform: "linux", version: "1.14.4" } as const;

const edge = proxy.trojan({
  id: "edge",
  name: "Edge Node",
  server: "192.0.2.10",
  port: 443,
  password: secrets.TEST_PASSWORD,
});

const proxyGroup = defineProxyGroup({
  id: "proxy-group",
  name: "Proxy Group",
  algorithm: group.select(),
  members: [edge, outbound.direct],
});

const mesh = singbox.tailscale({
  id: "mesh",
  name: "Home Mesh",
  hostname: "box-mesh",
  stateDirectory: "identities/box-mesh",
  acceptRoutes: true,
  bootstrapResolver: "192.0.2.53",
});

const remoteList = ruleSet({
  id: "remote-list",
  singBox: {
    url: "https://rules.example.com/list.srs",
    format: "binary",
    intervalSeconds: 86400,
  },
});

const resolveList = ruleSet({
  id: "resolve-list",
  singBox: {
    url: "https://rules.example.com/ip.srs",
    format: "binary",
    intervalSeconds: 86400,
    resolve: true,
  },
});

async function buildJson(profile: ReturnType<typeof defineProfile>) {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-sb-dns-rs-"));
  try {
    const result = await runBuild(
      defineBuild({ outDir: dir, secrets, profiles: { box: profile } }),
      { validation: true },
    );
    assert.equal(result.code, "PUBLISHED", JSON.stringify(result));
    const raw = await readFile(join(dir, "out", "box.json"), "utf8");
    return { raw, json: JSON.parse(raw) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// @feature docs/feature/targets/format/sing-box.md#条件规则集与-dns
test("sing-box defaultDns supports IP, DoH, same-IP reuse, and preserves bootstrap pl-dns", async () => {
  const baseInput = {
    target: singBoxTarget,
    proxies: [edge],
    groups: [proxyGroup],
    routes: defineRoutes({ when: remoteList, to: proxyGroup }),
    fallback: outbound.direct,
  };

  const omitted = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: { mode: "standalone", listener: { port: 7890, resolver: "192.0.2.53" } },
    }),
  );
  const sameIpv4 = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "192.0.2.53" },
        defaultDns: "192.0.2.53",
      },
    }),
  );
  assert.equal(sameIpv4.raw, omitted.raw);
  assert.equal(omitted.json.dns.final, "pl-dns");
  assert.equal(omitted.json.route.default_domain_resolver.server, "pl-dns");

  const sameIpv6Omitted = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: { mode: "standalone", listener: { port: 7890, resolver: "2001:db8::53" } },
    }),
  );
  const sameIpv6 = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "2001:db8::53" },
        defaultDns: "2001:0db8::53",
      },
    }),
  );
  assert.equal(sameIpv6.raw, sameIpv6Omitted.raw);

  const customIp = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "192.0.2.53" },
        defaultDns: "8.8.8.8",
      },
    }),
  );
  assert.deepEqual(customIp.json.dns.servers, [
    { type: "udp", tag: "pl-dns", server: "192.0.2.53", server_port: 53 },
    { type: "udp", tag: "pl-default-dns", server: "8.8.8.8", server_port: 53 },
  ]);
  assert.equal(customIp.json.dns.final, "pl-default-dns");
  assert.deepEqual(customIp.json.route.default_domain_resolver, {
    server: "pl-default-dns",
    strategy: "prefer_ipv4",
  });
  assert.deepEqual(customIp.json.route.rule_set[0].http_client.domain_resolver, {
    server: "pl-dns",
    strategy: "prefer_ipv4",
  });

  const dohNoRules = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "192.0.2.53" },
        defaultDns: "https://dns.quad9.net:8443/custom",
      },
    }),
  );
  assert.deepEqual(dohNoRules.json.dns.servers, [
    { type: "udp", tag: "pl-dns", server: "192.0.2.53", server_port: 53 },
    {
      type: "https",
      tag: "pl-default-dns",
      server: "dns.quad9.net",
      server_port: 8443,
      path: "/custom",
      tls: { enabled: true },
      domain_resolver: { server: "pl-dns", strategy: "prefer_ipv4" },
    },
  ]);
  assert.equal(dohNoRules.json.dns.final, "pl-default-dns");
  assert.deepEqual(dohNoRules.json.route.default_domain_resolver, {
    server: "pl-default-dns",
    strategy: "prefer_ipv4",
  });

  const dohWithRules = await buildJson(
    defineProfile({
      ...baseInput,
      dns: [dnsRule("*.cn.example", "https://dns.alidns.com/dns-query")],
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "192.0.2.53" },
        defaultDns: "https://[2606:4700:4700::1111]",
      },
    }),
  );
  assert.deepEqual(
    dohWithRules.json.dns.servers.map((s: { tag: string }) => s.tag),
    ["pl-dns", "pl-default-dns", "pl-routed-dns", "pl-domain-dns-0"],
  );
  assert.deepEqual(dohWithRules.json.dns.servers[1], {
    type: "https",
    tag: "pl-default-dns",
    server: "2606:4700:4700::1111",
    server_port: 443,
    path: "/dns-query",
    tls: { enabled: true },
    domain_resolver: { server: "pl-dns", strategy: "prefer_ipv4" },
  });
  assert.equal(dohWithRules.json.dns.final, "pl-default-dns");
  assert.deepEqual(dohWithRules.json.route.default_domain_resolver, {
    server: "pl-routed-dns",
    strategy: "prefer_ipv4",
  });
  assert.deepEqual(dohWithRules.json.dns.servers[3].domain_resolver, {
    server: "pl-dns",
    strategy: "prefer_ipv4",
  });
  assert.deepEqual(dohWithRules.json.route.rule_set[0].http_client.domain_resolver, {
    server: "pl-dns",
    strategy: "prefer_ipv4",
  });
});

// @feature docs/feature/profile/library/sing-box.md#版本与模式矩阵
test("sing-box defaultDns validates address format, TUN DNS loops, fragment mode, and non-sing-box engines", () => {
  for (const invalid of [
    "",
    "dns.quad9.net",
    "http://1.1.1.1/dns-query",
    "https://user:pass@dns.quad9.net/dns-query",
    "https://dns.quad9.net/dns-query?name=a",
    "https://dns.quad9.net/dns-query#frag",
    "fe80::1%en0",
  ])
    assert.throws(
      () =>
        defineProfile({
          target: singBoxTarget,
          proxies: [],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          singBox: {
            mode: "standalone",
            listener: { port: 7890, resolver: "192.0.2.53" },
            defaultDns: invalid,
          },
        }),
      (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
      invalid,
    );

  const tun = {
    address: ["192.0.2.1/24", "2001:db8::1/64"],
    stack: "mixed",
    autoRoute: true,
    strictRoute: true,
    dnsMode: "hijack",
  } as const;
  for (const unsafe of [
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "192.0.2.10",
    "2001:db8::53",
    "https://127.0.0.1/dns-query",
    "https://[::1]/dns-query",
    "https://192.0.2.10/dns-query",
  ]) {
    const checked = checkBuild(
      defineBuild({
        profiles: {
          box: defineProfile({
            target: singBoxTarget,
            proxies: [],
            groups: [],
            routes: [],
            fallback: outbound.direct,
            singBox: {
              mode: "standalone",
              listener: { port: 7890, resolver: "198.51.100.53" },
              defaultDns: unsafe,
              tun,
            },
          }),
        },
      }),
    );
    assert.equal(checked.ok, false, unsafe);
    assert.ok(
      checked.profiles[0]!.diagnostics.some(
        (d) => d.code === "TUN_DNS_LOOP" && d.path === "singBox.tun",
      ),
      unsafe,
    );
  }
  for (const safe of ["198.51.100.54", "https://dns.quad9.net/dns-query"]) {
    const checked = checkBuild(
      defineBuild({
        profiles: {
          box: defineProfile({
            target: singBoxTarget,
            proxies: [],
            groups: [],
            routes: [],
            fallback: outbound.direct,
            singBox: {
              mode: "standalone",
              listener: { port: 7890, resolver: "198.51.100.53" },
              defaultDns: safe,
              tun,
            },
          }),
        },
      }),
    );
    assert.equal(checked.ok, true, JSON.stringify(checked));
  }

  const fragment = checkBuild(
    defineBuild({
      profiles: {
        box: defineProfile({
          target: singBoxTarget,
          proxies: [],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          singBox: { mode: "fragment", defaultDns: "1.1.1.1" },
        }),
      },
    }),
  );
  assert.equal(fragment.ok, false);
  assert.ok(
    fragment.profiles[0]!.diagnostics.some(
      (d) => d.code === "DNS_UNSUPPORTED" && d.path === "singBox.defaultDns",
    ),
    JSON.stringify(fragment),
  );

  assert.throws(
    () =>
      defineProfile({
        target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
        mihomo: {
          mode: "standalone",
          listener: { port: 7890, resolver: "192.0.2.53" },
          defaultDns: "1.1.1.1",
        } as never,
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "UNKNOWN_FIELD",
  );
  assert.throws(
    () =>
      defineProfile({
        target: { engine: "stash", platform: "macos", version: "5.0.0" },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
        singBox: { defaultDns: "1.1.1.1" } as never,
      }),
    (err: unknown) =>
      err instanceof ProfileDefinitionError && err.code === "PROFILE_EXTENSION_UNSUPPORTED",
  );

  const mihomoModel: NormalizedProfile = {
    target: {
      id: "profile",
      engine: "mihomo",
      platform: "linux",
      version: "1.19.34",
      mode: "fragment",
    },
    nodes: [],
    endpoints: [],
    groups: [],
    rules: [],
    fallback: { type: "direct" },
    defaultDns: "1.1.1.1",
  };
  assert.ok(
    checkTarget(mihomoModel, mihomoChecks(mihomoModel)).diagnostics.some(
      (d) => d.code === "DNS_MODE_UNSUPPORTED" && d.path === "singBox.defaultDns",
    ),
  );
  const stashModel: NormalizedProfile = {
    ...mihomoModel,
    target: {
      id: "profile",
      engine: "stash",
      platform: "macos",
      version: "5.0.0",
      mode: "fragment",
    },
  };
  assert.ok(
    checkTarget(stashModel, stashChecks(stashModel)).diagnostics.some(
      (d) => d.code === "DNS_MODE_UNSUPPORTED" && d.path === "singBox.defaultDns",
    ),
  );
});

// @feature docs/feature/targets/format/sing-box.md#条件规则集与-dns
test("sing-box ruleSetDetour supports node, group, endpoint, and direct, and rejects invalid exits", async () => {
  const baseInput = {
    target: singBoxTarget,
    proxies: [edge, mesh],
    groups: [proxyGroup],
    routes: defineRoutes({ when: [remoteList, resolveList], to: proxyGroup }),
    fallback: outbound.direct,
  };

  const omitted = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: { mode: "standalone", listener: { port: 7890, resolver: "192.0.2.53" } },
    }),
  );
  const direct = await buildJson(
    defineProfile({
      ...baseInput,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "192.0.2.53" },
        ruleSetDetour: outbound.direct,
      },
    }),
  );
  assert.equal(direct.raw, omitted.raw);
  assert.equal(omitted.json.route.rule_set[0].http_client.detour, undefined);

  for (const [detour, expectedTag] of [
    [edge, "Edge Node"],
    [proxyGroup, "Proxy Group"],
    [mesh, "Home Mesh"],
  ] as const) {
    const built = await buildJson(
      defineProfile({
        ...baseInput,
        singBox: {
          mode: "standalone",
          listener: { port: 7890, resolver: "192.0.2.53" },
          ruleSetDetour: detour,
        },
      }),
    );
    assert.deepEqual(
      built.json.route.rule_set.map(
        (rs: { http_client: { detour?: string; domain_resolver?: { server: string } } }) => [
          rs.http_client.detour,
          rs.http_client.domain_resolver?.server,
        ],
      ),
      [
        [expectedTag, "pl-dns"],
        [expectedTag, "pl-dns"],
      ],
    );
  }

  const fragmentBuilt = await buildJson(
    defineProfile({
      target: singBoxTarget,
      proxies: [edge],
      groups: [proxyGroup],
      routes: defineRoutes({ when: remoteList, to: proxyGroup }),
      fallback: outbound.direct,
      singBox: { mode: "fragment", ruleSetDetour: proxyGroup },
    }),
  );
  assert.deepEqual(fragmentBuilt.json.route.rule_set[0].http_client, {
    version: 2,
    detour: "Proxy Group",
  });

  assert.throws(
    () =>
      defineProfile({
        ...baseInput,
        singBox: { mode: "fragment", ruleSetDetour: "edge" as never },
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_RESOURCE",
  );
  assert.throws(
    () =>
      defineProfile({
        ...baseInput,
        singBox: { mode: "fragment", ruleSetDetour: { ...edge } as never },
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_RESOURCE",
  );

  const unlisted = proxy.trojan({
    id: "other",
    server: "192.0.2.11",
    port: 443,
    password: secrets.TEST_PASSWORD,
  });
  const unlistedCheck = checkBuild(
    defineBuild({
      secrets,
      profiles: {
        box: defineProfile({
          ...baseInput,
          singBox: {
            mode: "standalone",
            listener: { port: 7890, resolver: "192.0.2.53" },
            ruleSetDetour: unlisted,
          },
        }),
      },
    }),
  );
  assert.ok(
    unlistedCheck.profiles[0]!.diagnostics.some(
      (d) => d.code === "UNLISTED_EXIT" && d.path === "singBox.ruleSetDetour",
    ),
    JSON.stringify(unlistedCheck),
  );

  for (const rejected of [
    outbound.reject,
    outbound.rejectDrop,
    outbound.rejectNoDrop,
    outbound.rejectTinyGif,
  ]) {
    const checked = checkBuild(
      defineBuild({
        secrets,
        profiles: {
          box: defineProfile({
            target: singBoxTarget,
            proxies: [edge],
            groups: [],
            routes: [],
            fallback: outbound.direct,
            singBox: { mode: "fragment", defaultDns: "1.1.1.1", ruleSetDetour: rejected },
          }),
        },
      }),
    );
    const diags = checked.profiles[0]!.diagnostics;
    assert.ok(
      diags.some((d) => d.code === "EXIT_UNSUPPORTED" && d.path === "singBox.ruleSetDetour"),
      JSON.stringify(diags),
    );
    assert.ok(
      diags.some((d) => d.code === "DNS_UNSUPPORTED" && d.path === "singBox.defaultDns"),
      JSON.stringify(diags),
    );
  }

  const fragmentEndpoint = checkBuild(
    defineBuild({
      secrets,
      profiles: {
        box: defineProfile({
          target: singBoxTarget,
          proxies: [edge, mesh],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          singBox: { mode: "fragment", ruleSetDetour: mesh },
        }),
      },
    }),
  );
  assert.ok(
    fragmentEndpoint.profiles[0]!.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "singBox.ruleSetDetour",
    ),
    JSON.stringify(fragmentEndpoint),
  );

  const surgeTunnel = surge.tailscale({
    id: "surge-ts",
    sectionName: "Mesh",
    authKey: secrets.TEST_AUTH,
    hostname: "mac",
  });
  const tunnelCheck = checkBuild(
    defineBuild({
      secrets,
      profiles: {
        box: defineProfile({
          target: singBoxTarget,
          proxies: [edge],
          groups: [],
          routes: [],
          fallback: outbound.direct,
          singBox: {
            mode: "standalone",
            listener: { port: 7890, resolver: "192.0.2.53" },
            ruleSetDetour: surgeTunnel,
          },
        }),
      },
    }),
  );
  assert.ok(
    tunnelCheck.profiles[0]!.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "singBox.ruleSetDetour",
    ),
    JSON.stringify(tunnelCheck),
  );
});

// @feature docs/feature/targets/format/sing-box.md#辅助规则与序号映射
test("sing-box emits at most one resolve guard before the first resolving rule", async () => {
  const { json } = await buildJson(
    defineProfile({
      target: singBoxTarget,
      proxies: [edge],
      groups: [],
      routes: defineRoutes({
        when: [
          match.domain("before.example"),
          match.ipCidr("10.0.0.0/8", { noResolve: true }),
          match.ipCidr("192.0.2.0/24"),
          match.ipCidr("2001:db8::/32"),
          match.domain("between.example"),
          resolveList,
          match.ipCidr("198.51.100.0/24"),
        ],
        to: outbound.direct,
      }),
      fallback: edge,
      singBox: { mode: "fragment" },
    }),
  );

  const rules = json.route.rules as Record<string, unknown>[];
  const resolveIndices = rules.flatMap((r, i) => (r.action === "resolve" ? [i] : []));
  assert.deepEqual(resolveIndices, [2]);
  assert.deepEqual(rules[2], { ip_cidr: ["0.0.0.0/0", "::/0"], invert: true, action: "resolve" });
  assert.deepEqual(rules[3], {
    ip_cidr: ["192.0.2.0/24"],
    action: "route",
    outbound: "pl-direct",
  });
  assert.deepEqual(rules[4], {
    ip_cidr: ["2001:db8::/32"],
    action: "route",
    outbound: "pl-direct",
  });
  assert.deepEqual(rules[6], {
    rule_set: ["resolve-list"],
    action: "route",
    outbound: "pl-direct",
  });

  const noResolve = await buildJson(
    defineProfile({
      target: singBoxTarget,
      proxies: [edge],
      groups: [],
      routes: defineRoutes({
        when: [match.ipCidr("192.0.2.0/24", { noResolve: true }), remoteList],
        to: outbound.direct,
      }),
      fallback: edge,
      singBox: { mode: "fragment" },
    }),
  );
  assert.equal(
    (noResolve.json.route.rules as Record<string, unknown>[]).filter((r) => r.action === "resolve")
      .length,
    0,
  );
});
