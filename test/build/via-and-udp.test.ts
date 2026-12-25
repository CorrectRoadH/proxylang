import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import {
  checkBuild,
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
  ProfileDefinitionError,
  type Exit,
  type Profile,
} from "proxylang";

const secrets = defineSecrets({
  TEST_PASSWORD: { value: "test-only", validation: "test-only" },
  TEST_USER: { value: "test-user", validation: "test-user" },
  TEST_UUID: {
    value: "11111111-2222-4333-8444-555555555555",
    validation: "11111111-2222-4333-8444-555555555555",
  },
  TEST_AUTH: { value: "test-auth", validation: "test-auth" },
  TEST_KEY: {
    value: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    validation: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  },
});

const surgeTarget = { engine: "surge", platform: "macos", version: "6.12.0" } as const;
const singBoxTarget = { engine: "sing-box", platform: "linux", version: "1.14.4" } as const;
const mihomoTarget = { engine: "mihomo", platform: "linux", version: "1.19.34" } as const;
const stashTarget = { engine: "stash", platform: "macos", version: "5.0.0" } as const;

const check = (profile: Profile) =>
  checkBuild(defineBuild({ profiles: { fixture: profile }, secrets })).profiles[0]!;

async function renderOne(profile: Profile, ext: "conf" | "json" | "yaml"): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "proxylang-via-udp-"));
  try {
    const built = await runBuild(
      defineBuild({ outDir: dir, profiles: { fixture: profile }, secrets }),
      { validation: true },
    );
    assert.equal(built.published, true, JSON.stringify(built));
    return readFileSync(join(built.active!, `fixture.${ext}`), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const makeSurgeTailscale = (name?: string) =>
  surge.tailscale({
    id: "home-ts",
    ...(name ? { name } : {}),
    sectionName: "HomeTS",
    authKey: secrets.TEST_AUTH,
    hostname: "device",
  });

const makeSurgeWireguard = (name?: string) =>
  surge.wireguard({
    id: "home-wg",
    ...(name ? { name } : {}),
    sectionName: "HomeWG",
    privateKey: secrets.TEST_KEY,
    selfIp: "192.0.2.2",
    peers: [
      {
        publicKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        endpoint: "192.0.2.3:51820",
        allowedIps: ["192.0.2.0/24"],
      },
    ],
  });

const makeSingBoxEndpoint = (name?: string) =>
  singbox.tailscale({
    id: "home-ep",
    ...(name ? { name } : {}),
    hostname: "device",
    stateDirectory: "identities/home-ep",
    acceptRoutes: true,
    bootstrapResolver: "192.0.2.53",
  });

// @feature docs/feature/profile/library/proxies.md#共同字段
test("via: outbound.direct omits native relay fields across all engines and avoids listing, cycle, and TCP-only edges", async () => {
  const httpRelay = proxy.http({
    id: "http-relay",
    server: "192.0.2.9",
    port: 8080,
    password: secrets.TEST_PASSWORD,
  });
  const chained = proxy.trojan({
    id: "over-http",
    server: "192.0.2.10",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: httpRelay,
  });
  const directViaCtor = proxy.trojan({
    id: "direct-ctor",
    server: "192.0.2.11",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: outbound.direct,
  });
  // Overriding an existing TCP-only via with outbound.direct removes the dependency edge.
  const directViaBuilder = proxy.builder(chained).via(outbound.direct).build();
  const hy2Hopping = proxy.hysteria2({
    id: "hy2-direct",
    server: "192.0.2.12",
    port: 443,
    password: secrets.TEST_PASSWORD,
    portHopping: "40000-40010",
    via: outbound.direct,
  });
  const selfGroup = defineProxyGroup({
    id: "wrap",
    algorithm: group.select(),
    members: [directViaCtor, directViaBuilder],
  });

  const surgeProfile = defineProfile({
    target: surgeTarget,
    proxies: [directViaCtor, directViaBuilder, hy2Hopping],
    groups: [selfGroup],
    routes: defineRoutes({ when: match.domain("example.com"), to: hy2Hopping }),
    fallback: selfGroup,
  });
  const surgeConf = await renderOne(surgeProfile, "conf");
  assert.doesNotMatch(surgeConf, /underlying-proxy=/);

  for (const mode of ["standalone", "fragment"] as const) {
    const sbProfile = defineProfile({
      target: singBoxTarget,
      singBox: {
        mode,
        ...(mode === "standalone" ? { listener: { port: 16900, resolver: "192.0.2.53" } } : {}),
      },
      proxies: [directViaCtor, directViaBuilder],
      groups: [selfGroup],
      routes: defineRoutes({ when: match.domain("example.com"), to: directViaBuilder }),
      fallback: selfGroup,
    });
    const sbJson = JSON.parse(await renderOne(sbProfile, "json")) as {
      outbounds: { tag: string; detour?: string }[];
    };
    for (const tag of ["direct-ctor", "over-http"]) {
      const ob = sbJson.outbounds.find((o) => o.tag === tag);
      assert.ok(ob);
      assert.equal(ob.detour, undefined);
    }
  }

  for (const [target, ext] of [
    [mihomoTarget, { mihomo: { mode: "fragment" as const } }],
    [stashTarget, {}],
  ] as const) {
    const yamlText = await renderOne(
      defineProfile({
        target,
        proxies: [directViaCtor, directViaBuilder],
        groups: [selfGroup],
        routes: defineRoutes({ when: match.domain("example.com"), to: directViaBuilder }),
        fallback: selfGroup,
        ...ext,
      } as never),
      "yaml",
    );
    const parsed = parse(yamlText) as { proxies: { name: string; "dialer-proxy"?: string }[] };
    for (const name of ["direct-ctor", "over-http"]) {
      const p = parsed.proxies.find((item) => item.name === name);
      assert.ok(p);
      assert.equal(p["dialer-proxy"], undefined);
    }
  }
});

// @feature docs/feature/profile/library/proxies.md#共同字段
test("via rejects REJECT* builtins with MEMBER_TYPE_UNSUPPORTED at proxies.<id>.via on every engine without crashing", () => {
  const rejectBuiltins = [
    outbound.reject,
    outbound.rejectDrop,
    outbound.rejectNoDrop,
    outbound.rejectTinyGif,
  ] as const;
  const targets = [
    { target: surgeTarget },
    { target: singBoxTarget, singBox: { mode: "fragment" as const } },
    { target: mihomoTarget, mihomo: { mode: "fragment" as const } },
    { target: stashTarget },
  ] as const;

  for (const t of targets) {
    for (const bad of rejectBuiltins) {
      const base = proxy.trojan({
        id: "via-ctor",
        server: "192.0.2.10",
        port: 443,
        password: secrets.TEST_PASSWORD,
        via: bad,
      });
      const built = proxy
        .builder(
          proxy.trojan({
            id: "via-builder",
            server: "192.0.2.11",
            port: 443,
            password: secrets.TEST_PASSWORD,
          }),
        )
        .via(bad)
        .build();
      const result = check(
        defineProfile({
          ...t,
          proxies: [base, built],
          groups: [],
          routes: [],
          fallback: outbound.direct,
        } as never),
      );
      assert.equal(result.ok, false);
      assert.ok(
        result.diagnostics.every((d) => d.path !== "$"),
        JSON.stringify(result.diagnostics),
      );
      for (const path of ["proxies.via-ctor.via", "proxies.via-builder.via"])
        assert.ok(
          result.diagnostics.some((d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === path),
          JSON.stringify(result.diagnostics),
        );
    }
  }
});

// @feature docs/feature/profile/library/surge.md#wireguard
test("via: SurgeTunnel renders underlying-proxy on Surge, requires listing, and fails cleanly on non-Surge targets", async () => {
  const ts = makeSurgeTailscale("Home Mesh");
  const wg = makeSurgeWireguard("Office WG");
  const overTs = proxy.trojan({
    id: "over-ts",
    server: "192.0.2.20",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: ts,
  });
  const overWg = proxy
    .builder(
      proxy.socks5({
        id: "over-wg",
        server: "192.0.2.21",
        port: 1080,
        password: secrets.TEST_PASSWORD,
        surge: { udpRelay: true },
      }),
    )
    .via(wg)
    .build();

  const surgeConf = await renderOne(
    defineProfile({
      target: surgeTarget,
      proxies: [ts, wg, overTs, overWg],
      groups: [],
      routes: defineRoutes({ when: match.domain("mesh.example"), to: overTs }),
      fallback: overWg,
    }),
    "conf",
  );
  assert.match(surgeConf, /^over-ts = trojan, .*underlying-proxy=Home Mesh$/m);
  assert.match(surgeConf, /^over-wg = socks5, .*udp-relay=true, underlying-proxy=Office WG$/m);

  // Unlisted SurgeTunnel reports UNLISTED_EXIT at proxies.<id>.via
  const unlisted = check(
    defineProfile({
      target: surgeTarget,
      proxies: [overTs],
      groups: [],
      routes: [],
      fallback: overTs,
    }),
  );
  assert.equal(unlisted.ok, false);
  assert.ok(
    unlisted.diagnostics.some(
      (d) => d.code === "UNLISTED_EXIT" && d.path === "proxies.over-ts.via",
    ),
  );

  // Port hopping + via SurgeTunnel is rejected on Surge
  const hy2 = proxy.hysteria2({
    id: "hy2-via-ts",
    server: "192.0.2.22",
    port: 443,
    password: secrets.TEST_PASSWORD,
    portHopping: "40000-40010",
    via: ts,
  });
  const hopping = check(
    defineProfile({
      target: surgeTarget,
      proxies: [ts, hy2],
      groups: [],
      routes: [],
      fallback: hy2,
    }),
  );
  assert.equal(hopping.ok, false);
  assert.ok(
    hopping.diagnostics.some(
      (d) => d.code === "PROXY_OPTION_UNSUPPORTED" && d.path === "proxies.hy2-via-ts",
    ),
  );

  // Non-Surge targets reject SurgeTunnel in via with TUNNEL_UNSUPPORTED without crashing
  for (const t of [
    {
      target: singBoxTarget,
      singBox: { mode: "standalone" as const, listener: { port: 16900, resolver: "192.0.2.53" } },
    },
    { target: singBoxTarget, singBox: { mode: "fragment" as const } },
    { target: mihomoTarget, mihomo: { mode: "fragment" as const } },
    { target: stashTarget },
  ] as const) {
    for (const proxies of [[ts, overTs], [overTs]]) {
      const result = check(
        defineProfile({
          ...t,
          proxies,
          groups: [],
          routes: [],
          fallback: outbound.direct,
        } as never),
      );
      assert.equal(result.ok, false);
      assert.ok(
        result.diagnostics.every((d) => d.path !== "$"),
        JSON.stringify(result.diagnostics),
      );
      assert.ok(
        result.diagnostics.some((d) => d.code === "TUNNEL_UNSUPPORTED"),
        JSON.stringify(result.diagnostics),
      );
    }
  }
});

// @feature docs/feature/profile/library/proxies.md#sing-box-tailscale-endpoint
test("via: SingBoxEndpoint renders detour in sing-box standalone, requires listing, and rejects fragment and non-sing-box targets", async () => {
  const ep = makeSingBoxEndpoint("Home Mesh");
  const overEp = proxy.trojan({
    id: "over-ep",
    server: "192.0.2.30",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: ep,
  });
  const httpOverEp = proxy
    .builder(
      proxy.http({
        id: "http-over-ep",
        server: "192.0.2.31",
        port: 8080,
        password: secrets.TEST_PASSWORD,
      }),
    )
    .via(ep)
    .build();

  const sbJson = JSON.parse(
    await renderOne(
      defineProfile({
        target: singBoxTarget,
        singBox: {
          mode: "standalone",
          listener: { port: 16900, resolver: "192.0.2.53" },
          unsupportedUdp: "reject",
        },
        proxies: [ep, overEp, httpOverEp],
        groups: [],
        routes: defineRoutes({ when: match.domain("mesh.example"), to: httpOverEp }),
        fallback: overEp,
      }),
      "json",
    ),
  ) as { outbounds: { tag: string; detour?: string }[] };
  assert.equal(sbJson.outbounds.find((o) => o.tag === "over-ep")?.detour, "Home Mesh");
  assert.equal(sbJson.outbounds.find((o) => o.tag === "http-over-ep")?.detour, "Home Mesh");

  // Unlisted SingBoxEndpoint reports UNLISTED_EXIT
  const unlisted = check(
    defineProfile({
      target: singBoxTarget,
      singBox: { mode: "standalone", listener: { port: 16900, resolver: "192.0.2.53" } },
      proxies: [overEp],
      groups: [],
      routes: [],
      fallback: overEp,
    }),
  );
  assert.equal(unlisted.ok, false);
  assert.ok(
    unlisted.diagnostics.some(
      (d) => d.code === "UNLISTED_EXIT" && d.path === "proxies.over-ep.via",
    ),
  );

  // sing-box fragment rejects via: SingBoxEndpoint with MEMBER_TYPE_UNSUPPORTED
  const fragment = check(
    defineProfile({
      target: singBoxTarget,
      singBox: { mode: "fragment" },
      proxies: [ep, overEp],
      groups: [],
      routes: [],
      fallback: outbound.direct,
    }),
  );
  assert.equal(fragment.ok, false);
  assert.ok(
    fragment.diagnostics.some(
      (d) => d.code === "MEMBER_TYPE_UNSUPPORTED" && d.path === "proxies.over-ep.via",
    ),
  );

  // Non-sing-box targets reject via: SingBoxEndpoint without crashing
  for (const t of [
    { target: surgeTarget },
    { target: mihomoTarget, mihomo: { mode: "fragment" as const } },
    { target: stashTarget },
  ] as const) {
    for (const proxies of [[ep, overEp], [overEp]]) {
      const result = check(
        defineProfile({
          ...t,
          proxies,
          groups: [],
          routes: [],
          fallback: outbound.direct,
        } as never),
      );
      assert.equal(result.ok, false);
      assert.ok(
        result.diagnostics.every((d) => d.path !== "$"),
        JSON.stringify(result.diagnostics),
      );
      assert.ok(
        result.diagnostics.some(
          (d) =>
            (d.code === "MEMBER_TYPE_UNSUPPORTED" || d.code === "TUNNEL_UNSUPPORTED") &&
            d.path === "proxies.over-ep.via",
        ),
        JSON.stringify(result.diagnostics),
      );
    }
  }
});

// @feature docs/feature/profile/library/sing-box.md#版本与模式矩阵
test("sing-box unsupportedUdp: reject exempts TCP-only terminals but rejects any TCP-only via path", () => {
  const ep = makeSingBoxEndpoint();
  const http = (id: string, via?: Exit) =>
    proxy.http({
      id,
      server: "192.0.2.10",
      port: 8080,
      password: secrets.TEST_PASSWORD,
      ...(via ? { via } : {}),
    });
  const hy2 = (id: string, via?: Exit) =>
    proxy.hysteria2({
      id,
      server: "192.0.2.20",
      port: 443,
      password: secrets.TEST_PASSWORD,
      ...(via ? { via } : {}),
    });
  const trojan = (id: string, via?: Exit) =>
    proxy.trojan({
      id,
      server: "192.0.2.21",
      port: 443,
      password: secrets.TEST_PASSWORD,
      ...(via ? { via } : {}),
    });
  const select = (id: string, members: readonly Exit[]) =>
    defineProxyGroup({ id, algorithm: group.select(), members });

  const limited = http("limited");
  const vmess = proxy.vmess({
    id: "vmess-limited",
    server: "192.0.2.22",
    port: 443,
    uuid: secrets.TEST_UUID,
  });
  const vlessTcp = proxy.vless({
    id: "vless-tcp",
    server: "192.0.2.23",
    port: 443,
    uuid: secrets.TEST_UUID,
  });
  const capable = trojan("capable");
  const udpRelay = select("udp-relay", [capable]);
  const mixedRelay = select("mixed-relay", [limited, capable]);
  const deep = trojan("deep", mixedRelay);
  const deepGroup = select("deep-group", [deep]);

  for (const mode of ["standalone", "fragment"] as const) {
    const sbOpts = {
      mode,
      unsupportedUdp: "reject" as const,
      ...(mode === "standalone" ? { listener: { port: 16900, resolver: "192.0.2.53" } } : {}),
    };

    // Valid terminals under unsupportedUdp: "reject"
    const validViaList: Exit[] = [capable, udpRelay, outbound.direct];
    if (mode === "standalone") validViaList.push(ep);
    for (const [idx, via] of validViaList.entries()) {
      const terminal = http(`http-ok-${idx}`, via);
      const mixed = select(`mixed-ok-${idx}`, [terminal, capable, outbound.direct]);
      for (const exit of [terminal, mixed]) {
        const res = check(
          defineProfile({
            target: singBoxTarget,
            singBox: sbOpts,
            proxies: [...(mode === "standalone" ? [ep] : []), limited, capable, terminal],
            groups: [udpRelay, mixed],
            routes: defineRoutes({ when: match.domain("example.com"), to: exit }),
            fallback: exit,
          }),
        );
        assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
      }
    }

    // Any TCP-only preceding hop must still fail with TCP_ONLY_EXIT even with unsupportedUdp: "reject"
    const badTerminals = [
      hy2("hy2-over-http", limited),
      http("http-over-http", limited),
      hy2("hy2-over-vmess", vmess),
      hy2("hy2-over-vless-tcp", vlessTcp),
      hy2("hy2-over-mixed", mixedRelay),
      http("http-over-mixed", mixedRelay),
      hy2("hy2-over-deep", deep),
      http("http-over-deep-group", deepGroup),
    ];
    for (const terminal of badTerminals) {
      const top = select("top", [terminal, capable]);
      const res = check(
        defineProfile({
          target: singBoxTarget,
          singBox: sbOpts,
          proxies: [limited, vmess, vlessTcp, capable, deep, terminal],
          groups: [mixedRelay, deepGroup, top],
          routes: defineRoutes({ when: match.domain("example.com"), to: top }),
          fallback: top,
        }),
      );
      assert.equal(res.ok, false, terminal.id);
      assert.deepEqual(
        res.diagnostics.filter((d) => d.code === "TCP_ONLY_EXIT").map((d) => d.path),
        ["routes[0].to", "fallback"],
        terminal.id,
      );

      // TCP-only route to the same chain still passes
      const tcpOnlyRes = check(
        defineProfile({
          target: singBoxTarget,
          singBox: sbOpts,
          proxies: [limited, vmess, vlessTcp, capable, deep, terminal],
          groups: [mixedRelay, deepGroup, top],
          routes: defineRoutes({ when: match.network("tcp"), to: top }),
          fallback: outbound.direct,
        }),
      );
      assert.equal(tcpOnlyRes.ok, true, JSON.stringify(tcpOnlyRes.diagnostics));
    }
  }
});

// @feature docs/feature/profile/library/proxies.md#目标选项与-udp
test("Surge anytls and socks5 align TCP-only checking with surge.udpRelay rendering", async () => {
  const anytlsDefault = proxy.anytls({
    id: "anytls-default",
    server: "192.0.2.40",
    port: 443,
    password: secrets.TEST_PASSWORD,
  });
  const anytlsUdp = proxy.anytls({
    id: "anytls-udp",
    server: "192.0.2.41",
    port: 443,
    password: secrets.TEST_PASSWORD,
    surge: { udpRelay: true },
  });
  const socksDefault = proxy.socks5({
    id: "socks-default",
    server: "192.0.2.42",
    port: 1080,
    username: secrets.TEST_USER,
    password: secrets.TEST_PASSWORD,
  });
  const socksUdp = proxy.socks5({
    id: "socks-udp",
    server: "192.0.2.43",
    port: 1080,
    username: secrets.TEST_USER,
    password: secrets.TEST_PASSWORD,
    surge: { udpRelay: true },
  });

  // Schema rejects false and blockQuic on socks5
  assert.throws(
    () =>
      proxy.socks5({
        id: "bad-false",
        server: "192.0.2.44",
        port: 1080,
        password: secrets.TEST_PASSWORD,
        surge: { udpRelay: false } as never,
      }),
    (e: unknown) => e instanceof ProfileDefinitionError && e.code === "INVALID_FIELD",
  );
  assert.throws(
    () =>
      proxy.socks5({
        id: "bad-quic",
        server: "192.0.2.45",
        port: 1080,
        password: secrets.TEST_PASSWORD,
        surge: { blockQuic: "off" } as never,
      }),
    (e: unknown) => e instanceof ProfileDefinitionError && e.code === "UNKNOWN_FIELD",
  );

  // Without surge.udpRelay: true, both anytls and socks5 are TCP-only on Surge
  for (const node of [anytlsDefault, socksDefault]) {
    const strict = check(
      defineProfile({
        target: surgeTarget,
        proxies: [node],
        groups: [],
        routes: defineRoutes({ when: match.domain("example.com"), to: node }),
        fallback: node,
      }),
    );
    assert.equal(strict.ok, false, node.id);
    assert.deepEqual(
      strict.diagnostics.filter((d) => d.code === "TCP_ONLY_EXIT").map((d) => d.path),
      ["routes[0].to", "fallback"],
    );

    // Terminal exempt under Surge REJECT
    const terminalReject = check(
      defineProfile({
        target: surgeTarget,
        proxies: [node],
        groups: [],
        routes: defineRoutes({ when: match.domain("example.com"), to: node }),
        fallback: node,
        surge: { general: { "udp-policy-not-supported-behaviour": "REJECT" } },
      }),
    );
    assert.equal(terminalReject.ok, true, node.id);

    // As via hop, still rejected even under Surge REJECT
    const chained = proxy.trojan({
      id: `over-${node.id}`,
      server: "192.0.2.50",
      port: 443,
      password: secrets.TEST_PASSWORD,
      via: node,
    });
    const viaReject = check(
      defineProfile({
        target: surgeTarget,
        proxies: [node, chained],
        groups: [],
        routes: defineRoutes({ when: match.domain("example.com"), to: chained }),
        fallback: chained,
        surge: { general: { "udp-policy-not-supported-behaviour": "REJECT" } },
      }),
    );
    assert.equal(viaReject.ok, false, node.id);
    assert.deepEqual(
      viaReject.diagnostics.filter((d) => d.code === "TCP_ONLY_EXIT").map((d) => d.path),
      ["routes[0].to", "fallback"],
    );
  }

  // With surge.udpRelay: true, both support UDP directly and as via, and emit udp-relay=true
  const overAnytlsUdp = proxy.trojan({
    id: "over-anytls-udp",
    server: "192.0.2.51",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: anytlsUdp,
  });
  const overSocksUdp = proxy.trojan({
    id: "over-socks-udp",
    server: "192.0.2.52",
    port: 443,
    password: secrets.TEST_PASSWORD,
    via: socksUdp,
  });
  const surgeConf = await renderOne(
    defineProfile({
      target: surgeTarget,
      proxies: [anytlsDefault, anytlsUdp, socksDefault, socksUdp, overAnytlsUdp, overSocksUdp],
      groups: [],
      routes: [
        ...defineRoutes({ when: match.network("tcp"), to: anytlsDefault }),
        ...defineRoutes({ when: match.network("tcp"), to: socksDefault }),
        ...defineRoutes({ when: match.domain("a.example"), to: overAnytlsUdp }),
        ...defineRoutes({ when: match.domain("b.example"), to: overSocksUdp }),
      ],
      fallback: socksUdp,
    }),
    "conf",
  );
  assert.match(surgeConf, /^anytls-default = anytls, 192\.0\.2\.40, 443, password=test-only$/m);
  assert.match(
    surgeConf,
    /^anytls-udp = anytls, 192\.0\.2\.41, 443, password=test-only, udp-relay=true$/m,
  );
  assert.match(
    surgeConf,
    /^socks-default = socks5, 192\.0\.2\.42, 1080, username=test-user, password=test-only$/m,
  );
  assert.match(
    surgeConf,
    /^socks-udp = socks5, 192\.0\.2\.43, 1080, username=test-user, password=test-only, udp-relay=true$/m,
  );

  // On sing-box, anytls without surge.udpRelay and socks5 with/without surge.udpRelay all support UDP
  for (const node of [anytlsDefault, socksDefault, socksUdp]) {
    const res = check(
      defineProfile({
        target: singBoxTarget,
        singBox: { mode: "fragment" },
        proxies: [node],
        groups: [],
        routes: defineRoutes({ when: match.domain("example.com"), to: node }),
        fallback: node,
      }),
    );
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  }

  // On Mihomo and Stash, socks5 with surge: { udpRelay: true } is exempt, while empty surge: {} fails
  const socksEmptySurge = proxy.socks5({
    id: "socks-empty-surge",
    server: "192.0.2.46",
    port: 1080,
    password: secrets.TEST_PASSWORD,
    surge: {},
  });
  for (const [target, ext] of [
    [singBoxTarget, { singBox: { mode: "fragment" as const } }],
    [mihomoTarget, { mihomo: { mode: "fragment" as const } }],
    [stashTarget, {}],
  ] as const) {
    assert.equal(
      check(
        defineProfile({
          target,
          proxies: [socksUdp],
          groups: [],
          routes: defineRoutes({ when: match.domain("example.com"), to: socksUdp }),
          fallback: socksUdp,
          ...ext,
        } as never),
      ).ok,
      true,
    );
    const bad = check(
      defineProfile({
        target,
        proxies: [socksEmptySurge],
        groups: [],
        routes: [],
        fallback: socksEmptySurge,
        ...ext,
      } as never),
    );
    assert.equal(bad.ok, false);
    assert.ok(bad.diagnostics.some((d) => d.code === "PROXY_OPTION_UNSUPPORTED"));
  }
});

// @feature docs/feature/targets/README.md#资源图
test("checkTarget matches inspectProfile on sing-box unsupportedUdp via enforcement and endpoint via", async () => {
  const src = await import("../../src/index.js");
  const { normalizeProfile } = await import("../../src/model/normalize.js");
  const { checkTarget } = await import("../../src/targets/check.js");
  const { engineChecks } = await import("../../src/engines/sing-box/check.js");
  const srcSecrets = src.defineSecrets({
    TEST_PASSWORD: { value: "test-only", validation: "test-only" },
  });
  const ep = src.singbox.tailscale({
    id: "home-ep",
    hostname: "device",
    stateDirectory: "identities/home-ep",
    acceptRoutes: true,
    bootstrapResolver: "192.0.2.53",
  });
  const httpViaEp = src.proxy.http({
    id: "http-ep",
    server: "192.0.2.60",
    port: 8080,
    password: srcSecrets.TEST_PASSWORD,
    via: ep,
  });
  const okModel = normalizeProfile(
    src.defineProfile({
      target: singBoxTarget,
      singBox: {
        mode: "standalone",
        listener: { port: 16900, resolver: "192.0.2.53" },
        unsupportedUdp: "reject",
      },
      proxies: [ep, httpViaEp],
      groups: [],
      routes: src.defineRoutes({ when: src.match.domain("example.com"), to: httpViaEp }),
      fallback: httpViaEp,
    }),
  );
  const okRes = checkTarget(okModel, engineChecks(okModel));
  assert.equal(okRes.ok, true, JSON.stringify(okRes.diagnostics));

  const limited = src.proxy.http({
    id: "limited",
    server: "192.0.2.61",
    port: 8080,
    password: srcSecrets.TEST_PASSWORD,
  });
  const hy2OverHttp = src.proxy.hysteria2({
    id: "hy2-http",
    server: "192.0.2.62",
    port: 443,
    password: srcSecrets.TEST_PASSWORD,
    via: limited,
  });
  const badModel = normalizeProfile(
    src.defineProfile({
      target: singBoxTarget,
      singBox: {
        mode: "standalone",
        listener: { port: 16900, resolver: "192.0.2.53" },
        unsupportedUdp: "reject",
      },
      proxies: [limited, hy2OverHttp],
      groups: [],
      routes: src.defineRoutes({ when: src.match.domain("example.com"), to: hy2OverHttp }),
      fallback: hy2OverHttp,
    }),
  );
  const badRes = checkTarget(badModel, engineChecks(badModel));
  assert.equal(badRes.ok, false);
  assert.deepEqual(
    badRes.diagnostics.filter((d) => d.code === "NETWORK_UNSUPPORTED").map((d) => d.path),
    ["routes[0].to", "fallback"],
  );
});
