import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  checkBuild,
  defineBuild,
  defineProfile,
  defineSecrets,
  dnsRule,
  outbound,
  ProfileDefinitionError,
  proxy,
  runBuild,
} from "../../src/index.js";

const secrets = defineSecrets({
  TEST_PASSWORD: { value: "secret-pass", validation: "valid-pass" },
});

const edge = proxy.trojan({
  id: "edge",
  name: "Edge",
  server: "alias.example.com",
  port: 443,
  password: secrets.TEST_PASSWORD,
});

// @feature docs/feature/profile/library/conditions.md#服务端域名别名
test("top-level serverAliases renders into Surge [Host] and sing-box server address", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-aliases-"));
  try {
    const surgeProfile = defineProfile({
      target: { engine: "surge", platform: "macos", version: "6.12.0" },
      dns: [dnsRule("internal.example.com", "223.5.5.5")],
      serverAliases: { "alias.example.com": "origin.example.com" },
      surge: { hosts: [{ pattern: "extra.example.com", address: "192.0.2.5" }] },
      proxies: [edge],
      groups: [],
      routes: [],
      fallback: edge,
    });
    const singBoxProfile = defineProfile({
      target: { engine: "sing-box", platform: "macos", version: "1.14.4" },
      serverAliases: { "alias.example.com": "origin.example.com" },
      proxies: [edge],
      groups: [],
      routes: [],
      fallback: edge,
      singBox: { mode: "fragment" },
    });
    const result = await runBuild(
      defineBuild({
        outDir: dir,
        secrets,
        profiles: { mac: surgeProfile, box: singBoxProfile },
      }),
      { validation: true },
    );
    assert.equal(result.code, "PUBLISHED", JSON.stringify(result));

    const conf = await readFile(join(dir, "out", "mac.conf"), "utf8");
    const hostSection = conf.split("[Host]\n")[1]!.split("\n\n")[0]!;
    assert.equal(
      hostSection,
      [
        "internal.example.com = server:223.5.5.5",
        "alias.example.com = origin.example.com",
        "extra.example.com = 192.0.2.5",
      ].join("\n"),
    );

    const json = JSON.parse(await readFile(join(dir, "out", "box.json"), "utf8")) as {
      outbounds: { tag: string; server?: string; tls?: { server_name?: string } }[];
    };
    const outboundEdge = json.outbounds.find((o) => o.tag === "Edge")!;
    assert.equal(outboundEdge.server, "origin.example.com");
    assert.equal(outboundEdge.tls?.server_name, "alias.example.com");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @feature docs/feature/profile/library/conditions.md#服务端域名别名
test("top-level serverAliases validates conflicts, case-insensitive duplicates, and unsupported engines", () => {
  assert.throws(
    () =>
      defineProfile({
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        serverAliases: { "a.example.com": "b.example.com" },
        singBox: { mode: "fragment", serverAliases: { "c.example.com": "d.example.com" } },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
      }),
    (err: unknown) =>
      err instanceof ProfileDefinitionError && err.code === "SERVER_ALIASES_CONFLICT",
  );

  assert.throws(
    () =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        dns: [dnsRule("Alias.Example.com", "223.5.5.5")],
        serverAliases: { "alias.example.com": "origin.example.com" },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "DNS_HOSTS_CONFLICT",
  );

  assert.throws(
    () =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        serverAliases: { "alias.example.com": "origin.example.com" },
        surge: { hosts: [{ pattern: "Alias.Example.com", address: "192.0.2.9" }] },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
      }),
    (err: unknown) =>
      err instanceof ProfileDefinitionError && err.code === "SERVER_ALIASES_CONFLICT",
  );

  assert.throws(
    () =>
      defineProfile({
        target: { engine: "surge", platform: "macos", version: "6.12.0" },
        serverAliases: {
          "Alias.example.com": "a.example.com",
          "alias.example.com": "b.example.com",
        },
        proxies: [],
        groups: [],
        routes: [],
        fallback: outbound.direct,
      }),
    (err: unknown) => err instanceof ProfileDefinitionError && err.code === "INVALID_FIELD",
  );

  const mihomoProfile = defineProfile({
    target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
    serverAliases: { "alias.example.com": "192.0.2.10" },
    proxies: [],
    groups: [],
    routes: [],
    fallback: outbound.direct,
  });
  const stashProfile = defineProfile({
    target: { engine: "stash", platform: "macos", version: "5.0.0" },
    serverAliases: { "alias.example.com": "192.0.2.10" },
    proxies: [],
    groups: [],
    routes: [],
    fallback: outbound.direct,
  });
  const checked = checkBuild(
    defineBuild({ profiles: { mihomo: mihomoProfile, stash: stashProfile } }),
  );
  assert.equal(checked.ok, false);
  assert.ok(
    checked.profiles[0]!.diagnostics.some(
      (d) => d.code === "PROGRAM_OPTION_UNSUPPORTED" && d.path === "serverAliases",
    ),
  );
  assert.ok(
    checked.profiles[1]!.diagnostics.some(
      (d) => d.code === "PROGRAM_OPTION_UNSUPPORTED" && d.path === "serverAliases",
    ),
  );
});
