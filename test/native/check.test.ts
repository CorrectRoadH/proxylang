import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, rm, access } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { parse, stringify } from "yaml";
import {
  defineBuild,
  defineProfile,
  defineProxyGroup,
  defineRoutes,
  dnsRule,
  group,
  match,
  outbound,
  proxy,
  ruleSet,
  runBuild,
  singbox,
} from "proxylang";
import { fixtureSecrets, scenarioProfile, scenarios } from "../fixtures/scenarios.js";
const exec = promisify(execFile),
  enabled = process.env.PROXYLANG_NATIVE_CHECK === "1";

async function assertSingBoxStarts(binary: string, args: string[], cwd: string) {
  const child = spawn(binary, ["run", ...args], {
    cwd,
    timeout: 10000,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let started = false;
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      output += chunk;
      if (!started && output.includes("sing-box started")) {
        started = true;
        child.kill("SIGTERM");
      }
    });
  }
  const [exitCode] = await once(child, "close");
  assert.match(output, /sing-box started/, output);
  assert.doesNotMatch(output, /deprecat/i);
  assert.equal(exitCode, 0, output);
}

// @feature docs/engineering/testing/README.md
for (const s of scenarios.filter((s) => s.engine === "sing-box" || s.engine === "mihomo"))
  test.skipIf(!enabled)(
    `native ${s.id}`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "proxylang-native-"));
      const binary = resolve(`.cache/native/${s.engine}-${s.version}`);
      const server = createServer((_req, res) =>
        res.end(
          s.engine === "sing-box"
            ? JSON.stringify({ version: 1, rules: [{ domain_suffix: ["example.com"] }] })
            : "payload:\n  - '.example.com'\n",
        ),
      );
      try {
        await access(binary);
        const version = await exec(binary, [s.engine === "sing-box" ? "version" : "-v"]);
        assert.ok((version.stdout + version.stderr).includes(s.version));
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        const source = await readFile(
          new URL(
            `../golden/${s.id}/expected.${s.engine === "sing-box" ? "json" : "yaml"}`,
            import.meta.url,
          ),
          "utf8",
        );
        const file = join(root, "fixture." + (s.engine === "sing-box" ? "json" : "yaml"));
        if (s.engine === "sing-box") {
          const config = JSON.parse(source);
          if (s.mode === "fragment") {
            assert.equal(config.inbounds, undefined);
            assert.equal(config.dns, undefined);
            assert.equal(config.endpoints, undefined);
            config.inbounds = [
              { type: "mixed", tag: "fixture-listener", listen: "127.0.0.1", listen_port: 16900 },
            ];
            config.dns = {
              servers: [{ type: "udp", tag: "host-dns", server: "192.0.2.53", server_port: 53 }],
              final: "host-dns",
              strategy: "prefer_ipv4",
            };
            config.route.default_domain_resolver = { server: "host-dns", strategy: "prefer_ipv4" };
          }
          for (const set of config.route.rule_set ?? [])
            set.url = `http://127.0.0.1:${address.port}/rules`;
          const statePaths: string[] = [];
          for (const [i, endpoint] of (config.endpoints ?? []).entries()) {
            assert.match(version.stdout, /\bwith_tailscale\b/);
            if (endpoint.state_directory.startsWith("/"))
              endpoint.state_directory = join(root, `identity-${i}`);
            statePaths.push(resolve(root, endpoint.state_directory));
          }
          await writeFile(file, JSON.stringify(config), { mode: 0o600 });
          const { stdout, stderr } = await exec(binary, ["check", "-c", file], {
            cwd: root,
            timeout: 15000,
          });
          assert.doesNotMatch(stdout + stderr, /deprecat/i);
          for (const path of statePaths) await assert.rejects(access(path), { code: "ENOENT" });
          if (s.scene.startsWith("tailscale-")) {
            const working = join(root, "working");
            await mkdir(working);
            const listener = createServer();
            listener.listen(0, "127.0.0.1");
            await once(listener, "listening");
            try {
              const addr = listener.address();
              assert.ok(addr && typeof addr !== "string");
              for (const inbound of config.inbounds) inbound.listen_port = addr.port;
              for (const server of config.dns.servers)
                if (server.tag === "pl-routed-dns") server.server_port = addr.port;
              config.log = { level: "info" };
              for (const endpoint of config.endpoints) {
                assert.equal(endpoint.auth_key, undefined);
                endpoint.control_url = `http://127.0.0.1:${address.port}/control`;
              }
              await writeFile(file, JSON.stringify(config));
            } finally {
              await new Promise<void>((done) => listener.close(() => done()));
            }
            await assertSingBoxStarts(binary, ["-c", file, "-D", working], root);
            for (const endpoint of config.endpoints)
              await access(join(working, endpoint.state_directory));
            for (const path of statePaths) await assert.rejects(access(path), { code: "ENOENT" });
          }
        } else {
          const config = parse(source);
          if (s.mode === "fragment") {
            for (const key of ["mixed-port", "dns", "tun"]) assert.equal(config[key], undefined);
            Object.assign(config, {
              "mixed-port": 16900,
              "allow-lan": false,
              "bind-address": "127.0.0.1",
              mode: "rule",
              ipv6: false,
              "geo-auto-update": false,
              sniffer: { enable: false },
              dns: {
                enable: true,
                ipv6: false,
                "enhanced-mode": "redir-host",
                nameserver: ["192.0.2.53"],
                "default-nameserver": ["192.0.2.53"],
                "respect-rules": false,
                "use-hosts": false,
                "use-system-hosts": false,
              },
            });
          }
          for (const provider of Object.values(config["rule-providers"] ?? {}) as { url: string }[])
            provider.url = `http://127.0.0.1:${address.port}/rules`;
          await writeFile(file, stringify(config), { mode: 0o600 });
          const { stdout, stderr } = await exec(binary, ["-t", "-d", root, "-f", file], {
            cwd: root,
            timeout: 15000,
          });
          assert.doesNotMatch(stdout + stderr, /deprecat/i);
        }
      } finally {
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
        await rm(root, { recursive: true, force: true });
      }
    },
    20000,
  );

// @feature docs/feature/targets/format/surge.md
for (const s of scenarios.filter((s) => s.engine === "surge" && s.platform === "macos"))
  test.skipIf(!enabled || process.platform !== "darwin")(
    `native ${s.id}`,
    async () => {
      const binary = resolve(
        `.cache/native/surge-${s.version}/Surge.app/Contents/Applications/surge-cli`,
      );
      const file = resolve(`test/golden/${s.id}/expected.conf`);
      const { stdout, stderr } = await exec(binary, ["--check", file], { timeout: 15000 });
      assert.match(stdout.trim(), /^OK$/);
      assert.doesNotMatch(stdout + stderr, /deprecat/i);
    },
    20000,
  );

// @feature docs/feature/targets/format/surge.md#dns-与隧道
for (const version of ["6.9.1", "6.10.0"] as const)
  test.skipIf(!enabled || process.platform !== "darwin")(
    `native surge-macos-${version} accepts multi-server [Host] DNS entries`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "proxylang-native-surge-multi-dns-"));
      try {
        const binary = resolve(
          `.cache/native/surge-${version}/Surge.app/Contents/Applications/surge-cli`,
        );
        const built = await runBuild(
          defineBuild({
            outDir: root,
            profiles: {
              fixture: defineProfile({
                target: { engine: "surge", platform: "macos", version },
                proxies: [],
                groups: [],
                routes: [],
                fallback: outbound.direct,
                dns: dnsRule(
                  ["internal.example", "*.internal.example"],
                  ["192.0.2.52", "192.0.2.53"],
                ),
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
            },
          }),
          { validation: true },
        );
        assert.equal(built.published, true, JSON.stringify(built));
        const file = join(built.active!, "fixture.conf");
        const { stdout, stderr } = await exec(binary, ["--check", file], { timeout: 15000 });
        assert.match(stdout.trim(), /^OK$/);
        assert.doesNotMatch(stdout + stderr, /deprecat/i);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    20000,
  );

const bootstrapScenario = scenarios.find(
  (s) =>
    s.engine === "sing-box" &&
    s.platform === "macos" &&
    s.mode === "standalone" &&
    s.scene === "rulesets",
)!;
// @feature docs/feature/targets/format/sing-box.md
test.skipIf(!enabled)(
  `native sing-box ${bootstrapScenario.version} starts with an empty cache and a remote rule set hostname`,
  async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-bootstrap-"));
    const downloadedHosts: (string | undefined)[] = [];
    const http = createServer((req, res) => {
      downloadedHosts.push(req.headers.host);
      res.end(JSON.stringify({ version: 1, rules: [{ domain_suffix: ["example.com"] }] }));
    });
    const dns = createSocket("udp4");
    const portReservation = createServer();
    try {
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      const httpAddress = http.address();
      assert.ok(httpAddress && typeof httpAddress !== "string");

      dns.on("message", (query, client) => {
        // Return a single A record, or an empty answer for other question types.
        const questionEnd = query.indexOf(0, 12) + 5;
        const reply = Buffer.from(query.subarray(0, questionEnd));
        const isA = reply.readUInt16BE(questionEnd - 4) === 1;
        reply.writeUInt16BE(0x8180, 2);
        reply.writeUInt16BE(isA ? 1 : 0, 6);
        reply.writeUInt16BE(0, 10);
        const answer = Buffer.from("c00c000100010000003c00047f000001", "hex");
        dns.send(isA ? Buffer.concat([reply, answer]) : reply, client.port, client.address);
      });
      dns.bind(0, "127.0.0.1");
      await once(dns, "listening");

      const result = await runBuild(
        defineBuild({
          outDir: root,
          profiles: { fixture: scenarioProfile(bootstrapScenario) },
          secrets: fixtureSecrets,
        }),
      );
      assert.equal(result.published, true, JSON.stringify(result));

      portReservation.listen(0, "127.0.0.1");
      await once(portReservation, "listening");
      const listenerAddress = portReservation.address();
      assert.ok(listenerAddress && typeof listenerAddress !== "string");

      const file = join(root, "out", "fixture.json");
      const config = JSON.parse(await readFile(file, "utf8"));
      config.log = { level: "info" };
      for (const inbound of config.inbounds) inbound.listen_port = listenerAddress.port;
      for (const server of config.dns.servers) {
        if (server.tag === "pl-routed-dns") server.server_port = listenerAddress.port;
        if (server.tag === "pl-dns") {
          server.server = "127.0.0.1";
          server.server_port = dns.address().port;
        }
      }
      config.route.rule_set[0].url = `http://rules.example.com:${httpAddress.port}/rules`;
      await writeFile(file, JSON.stringify(config));
      await new Promise<void>((done) => portReservation.close(() => done()));

      await assertSingBoxStarts(
        resolve(`.cache/native/sing-box-${bootstrapScenario.version}`),
        ["-c", file],
        root,
      );
      assert.deepEqual(downloadedHosts, [`rules.example.com:${httpAddress.port}`]);
    } finally {
      portReservation.close();
      try {
        dns.close();
      } catch {
        // The socket may not have been bound if fixture setup failed.
      }
      await new Promise<void>((done) => {
        http.close(() => done());
        http.closeAllConnections();
      });
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);

// @feature docs/feature/targets/format/sing-box.md#分组与协议
test.skipIf(!enabled)(
  "native sing-box 1.14.4 accepts outbound detour to Tailscale endpoint and direct via omission",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-native-via-"));
    try {
      const endpoint = singbox.tailscale({
        id: "home-ep",
        name: "Home Mesh",
        hostname: "test-device",
        stateDirectory: "identities/home-ep",
        acceptRoutes: true,
        bootstrapResolver: "192.0.2.53",
      });
      const viaEp = proxy.http({
        id: "via-ep",
        server: "192.0.2.20",
        port: 8080,
        password: fixtureSecrets.TEST_PASSWORD,
        via: endpoint,
      });
      const viaDirect = proxy.socks5({
        id: "via-direct",
        server: "192.0.2.21",
        port: 1080,
        password: fixtureSecrets.TEST_PASSWORD,
        surge: { udpRelay: true },
        via: outbound.direct,
      });
      const built = await runBuild(
        defineBuild({
          outDir: root,
          profiles: {
            fixture: defineProfile({
              target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
              singBox: {
                mode: "standalone",
                listener: { port: 16900, resolver: "192.0.2.53" },
                unsupportedUdp: "reject",
              },
              proxies: [endpoint, viaEp, viaDirect],
              groups: [],
              routes: defineRoutes({ when: match.domain("mesh.example"), to: viaEp }),
              fallback: viaDirect,
            }),
          },
          secrets: fixtureSecrets,
        }),
        { validation: true },
      );
      assert.equal(built.published, true, JSON.stringify(built));
      const file = join(built.active!, "fixture.json");
      const { stdout, stderr } = await exec(
        resolve(".cache/native/sing-box-1.14.4"),
        ["check", "-c", file],
        { cwd: root, timeout: 15000 },
      );
      assert.doesNotMatch(stdout + stderr, /deprecat/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);

// @feature docs/feature/targets/format/mihomo.md#名字节点和分组
test.skipIf(!enabled)(
  "native mihomo 1.19.34 accepts socks5 with Surge udpRelay and via: outbound.direct",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-native-mihomo-via-"));
    try {
      const node = proxy.socks5({
        id: "via-direct",
        server: "192.0.2.21",
        port: 1080,
        password: fixtureSecrets.TEST_PASSWORD,
        surge: { udpRelay: true },
        via: outbound.direct,
      });
      const built = await runBuild(
        defineBuild({
          outDir: root,
          profiles: {
            fixture: defineProfile({
              target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
              mihomo: { mode: "standalone", listener: { port: 16900, resolver: "192.0.2.53" } },
              proxies: [node],
              groups: [],
              routes: defineRoutes({ when: match.domain("example.com"), to: node }),
              fallback: node,
            }),
          },
          secrets: fixtureSecrets,
        }),
        { validation: true },
      );
      assert.equal(built.published, true, JSON.stringify(built));
      const file = join(built.active!, "fixture.yaml");
      const { stdout, stderr } = await exec(
        resolve(".cache/native/mihomo-1.19.34"),
        ["-t", "-d", root, "-f", file],
        { cwd: root, timeout: 15000 },
      );
      assert.doesNotMatch(stdout + stderr, /deprecat/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);

// @feature docs/feature/targets/format/sing-box.md#条件规则集与-dns
test.skipIf(!enabled)(
  `native sing-box ${bootstrapScenario.version} check accepts defaultDns DoH, ruleSetDetour, and single resolve guard without deprecation`,
  async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-sb-dns-rs-native-"));
    const binary = resolve(`.cache/native/sing-box-${bootstrapScenario.version}`);
    try {
      await access(binary);
      const edge = proxy.trojan({
        id: "edge",
        name: "Edge",
        server: "192.0.2.10",
        port: 443,
        password: fixtureSecrets.TEST_PASSWORD,
        serverName: "proxy.example.com",
      });
      const selector = defineProxyGroup({
        id: "proxy",
        name: "Proxy",
        algorithm: group.select(),
        members: [edge, outbound.direct],
      });
      const mesh = singbox.tailscale({
        id: "mesh",
        name: "Home Mesh",
        hostname: "native-check-mesh",
        stateDirectory: join(root, "mesh-state"),
        acceptRoutes: true,
        bootstrapResolver: "192.0.2.53",
      });
      const rs = ruleSet({
        id: "geo",
        singBox: {
          url: "https://rules.example.com/geo.srs",
          format: "binary",
          intervalSeconds: 86400,
        },
      });
      const standaloneRouted = defineProfile({
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        proxies: [edge],
        groups: [selector],
        dns: [dnsRule("*.corp.example", "https://dns.alidns.com/dns-query")],
        routes: defineRoutes({
          when: [rs, match.ipCidr("192.0.2.0/24"), match.ipCidr("2001:db8::/32")],
          to: selector,
        }),
        fallback: outbound.direct,
        singBox: {
          mode: "standalone",
          listener: { port: 16900, resolver: "192.0.2.53" },
          defaultDns: "https://dns.quad9.net/dns-query",
          ruleSetDetour: selector,
          cacheFile: true,
        },
      });
      const standaloneDirect = defineProfile({
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        proxies: [edge, mesh],
        groups: [],
        routes: defineRoutes({ when: rs, to: edge }),
        fallback: outbound.direct,
        singBox: {
          mode: "standalone",
          listener: { port: 16901, resolver: "192.0.2.53" },
          defaultDns: "https://dns.quad9.net/dns-query",
          ruleSetDetour: mesh,
        },
      });
      const fragmentDetour = defineProfile({
        target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
        proxies: [edge],
        groups: [selector],
        routes: defineRoutes({ when: rs, to: selector }),
        fallback: outbound.direct,
        singBox: { mode: "fragment", ruleSetDetour: edge },
      });

      const outDir = join(root, "build");
      const result = await runBuild(
        defineBuild({
          outDir,
          secrets: fixtureSecrets,
          profiles: {
            routed: standaloneRouted,
            direct: standaloneDirect,
            fragment: fragmentDetour,
          },
        }),
      );
      assert.equal(result.published, true, JSON.stringify(result));

      for (const name of ["routed", "direct"] as const) {
        const file = join(outDir, "out", `${name}.json`);
        const { stdout, stderr } = await exec(binary, ["check", "-c", file], {
          cwd: root,
          timeout: 15000,
        });
        assert.doesNotMatch(stdout + stderr, /deprecat/i);
      }

      const fragmentFile = join(root, "fragment-merged.json");
      const fragmentConfig = JSON.parse(
        await readFile(join(outDir, "out", "fragment.json"), "utf8"),
      );
      fragmentConfig.inbounds = [
        { type: "mixed", tag: "fixture-listener", listen: "127.0.0.1", listen_port: 16902 },
      ];
      fragmentConfig.dns = {
        servers: [{ type: "udp", tag: "host-dns", server: "192.0.2.53", server_port: 53 }],
        final: "host-dns",
        strategy: "prefer_ipv4",
      };
      fragmentConfig.route.default_domain_resolver = {
        server: "host-dns",
        strategy: "prefer_ipv4",
      };
      await writeFile(fragmentFile, JSON.stringify(fragmentConfig), { mode: 0o600 });
      const { stdout, stderr } = await exec(binary, ["check", "-c", fragmentFile], {
        cwd: root,
        timeout: 15000,
      });
      assert.doesNotMatch(stdout + stderr, /deprecat/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);
