import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defineBuild, defineProfile, dnsRule, outbound, runBuild } from "../../src/index.js";

// @feature docs/feature/targets/format/sing-box.md#条件规则集与-dns
test("sing-box deduplicates identical IP and DoH DNS servers across rules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "proxylang-dns-dedup-"));
  try {
    const profile = defineProfile({
      target: { engine: "sing-box", platform: "macos", version: "1.14.4" },
      dns: [
        dnsRule(["*.a.example", "*.b.example"], "https://223.5.5.5/dns-query"),
        dnsRule("c.example", "https://223.5.5.5:443/dns-query"),
        dnsRule(["*.d.example", "*.e.example"], "223.5.5.5"),
        dnsRule("f.example", "https://dns.alidns.com/dns-query"),
      ],
      proxies: [],
      groups: [],
      routes: [],
      fallback: outbound.direct,
      singBox: {
        mode: "standalone",
        listener: { port: 7890, resolver: "1.1.1.1" },
      },
    });
    const result = await runBuild(defineBuild({ outDir: dir, profiles: { box: profile } }), {
      validation: true,
    });
    assert.equal(result.code, "PUBLISHED", JSON.stringify(result));

    const json = JSON.parse(await readFile(join(dir, "out", "box.json"), "utf8")) as {
      dns: {
        servers: { tag: string; type: string; server: string }[];
        rules: { server: string }[];
      };
    };
    const domainServers = json.dns.servers.filter((s) => s.tag.startsWith("pl-domain-dns-"));
    assert.deepEqual(
      domainServers.map((s) => `${s.tag}:${s.type}:${s.server}`),
      [
        "pl-domain-dns-0:https:223.5.5.5",
        "pl-domain-dns-3:udp:223.5.5.5",
        "pl-domain-dns-5:https:dns.alidns.com",
      ],
    );
    assert.deepEqual(
      json.dns.rules.map((r) => r.server),
      [
        "pl-domain-dns-0",
        "pl-domain-dns-0",
        "pl-domain-dns-0",
        "pl-domain-dns-3",
        "pl-domain-dns-3",
        "pl-domain-dns-5",
      ],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
