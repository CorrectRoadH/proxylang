/// <reference types="node" />
import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBuild, defineBuild, defineProfile, outbound, runBuild } from "proxylang";
import { compileSurgeProfile } from "../../src/engines/surge/profile.js";

const targets = [
  { engine: "surge", platform: "ios", version: "6.0.0" },
  { engine: "surge", platform: "macos", version: "6.12.0" },
] as const;
const base = { routes: [], groups: [], proxies: [], fallback: outbound.direct };
const rules = [
  { target: "10.7.0.1", action: "reflect" },
  { target: "10.7.0.0/24", action: "reject" },
  { target: "2001:db8::/32", action: "drop" },
  { target: "2001:db8::1", action: "reflect" },
] as const;

// @feature docs/feature/targets/format/surge.md#ip-rewrite
test("build renders ordered IP Rewrite and included routes for both Surge targets", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "proxylang-ip-rewrite-"));
  const [ios, macos] = targets.map((target) =>
    defineProfile({
      ...base,
      target,
      surge: {
        general: { "tun-included-routes": ["10.7.0.1/32", "2001:db8::/32"] },
        ipRewrite: rules,
      },
    }),
  );
  try {
    const empty = defineProfile({ ...base, target: targets[0], surge: { ipRewrite: [] } });
    const omitted = defineProfile({ ...base, target: targets[1] });
    const result = await runBuild(
      defineBuild({ outDir, profiles: { ios: ios!, macos: macos!, empty, omitted } }),
    );
    assert.equal(result.published, true);
    for (const name of ["ios", "macos"]) {
      const content = await readFile(join(outDir, "out", `${name}.conf`), "utf8");
      assert.match(content, /^tun-included-routes = 10\.7\.0\.1\/32, 2001:db8::\/32$/m);
      assert.ok(
        content.includes(
          "[IP Rewrite]\n10.7.0.1 = reflect\n10.7.0.0/24 = reject\n2001:db8::/32 = drop\n2001:db8::1 = reflect\n\n[Host]",
        ),
      );
    }
    for (const name of ["empty", "omitted"])
      assert.doesNotMatch(
        await readFile(join(outDir, "out", `${name}.conf`), "utf8"),
        /\[IP Rewrite\]/,
      );
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

// @feature docs/feature/profile/library/surge.md#ip-rewrite
test("build check rejects an invalid target with the field location", () => {
  for (const target of [
    "example.com",
    "10.7.1/24",
    "2001:db8::1/129",
    "fe80::1%en0",
    "10.7.0.1\n[Rule]",
  ]) {
    const profile = defineProfile({
      ...base,
      target: targets[0],
      surge: { ipRewrite: [{ target, action: "reflect" }] },
    });
    const result = checkBuild(defineBuild({ profiles: { profile } }));
    assert.equal(result.ok, false);
    assert.ok(result.profiles[0]?.diagnostics.some((d) => d.path === "surge.ipRewrite[0].target"));
  }
});

// @feature docs/feature/profile/library/surge.md#ip-rewrite
test("native compiler requires the IP Rewrite minimum for the target platform", () => {
  for (const [platform, oldVersion, minVersion] of [
    ["ios", "5.22.9", "5.23.0"],
    ["macos", "6.9.9", "6.10.0"],
  ]) {
    const input = {
      nodes: [],
      groups: [],
      rules: [],
      fallback: { builtin: "DIRECT" },
      ipRewrite: rules,
      target: { engine: "surge", platform, version: oldVersion },
    };
    const failed = compileSurgeProfile(input);
    assert.equal(failed.ok, false);
    assert.ok(
      failed.diagnostics.some(
        (d) => d.code === "TARGET_UNSUPPORTED" && d.path === "surge.ipRewrite",
      ),
    );
    assert.equal(compileSurgeProfile({ ...input, ipRewrite: [] }).ok, true);
    assert.equal(
      compileSurgeProfile({ ...input, target: { ...input.target, version: minVersion } }).ok,
      true,
    );
  }
});

// @feature docs/feature/targets/format/surge.md#ip-rewrite
test("Surge check warns on tun-included-routes and deprecated IP Rewrite reflect without blocking", () => {
  const warned = checkBuild(
    defineBuild({
      profiles: {
        ios: defineProfile({
          ...base,
          target: targets[0],
          surge: {
            general: { "tun-included-routes": ["10.7.0.1/32"] },
            ipRewrite: [
              { target: "10.7.0.1", action: "reflect" },
              { target: "10.7.0.0/24", action: "reject" },
            ],
          },
        }),
      },
    }),
  );
  assert.equal(warned.ok, true);
  const warnings = warned.profiles[0]!.diagnostics.filter((d) => d.severity === "warning");
  assert.ok(
    warnings.some(
      (d) =>
        d.code === "SURGE_TUN_INCLUDED_ROUTES_WARNING" &&
        d.path === "surge.general.tun-included-routes",
    ),
  );
  assert.ok(
    warnings.some(
      (d) =>
        d.code === "SURGE_IP_REWRITE_REFLECT_DEPRECATED" && d.path === "surge.ipRewrite[0].action",
    ),
  );
  assert.equal(
    warnings.some((d) => d.path === "surge.ipRewrite[1].action"),
    false,
  );
});

// @feature docs/feature/targets/format/surge.md#ip-rewrite
test("IP Rewrite eligibility and reflect removal are independent per device", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "proxylang-version-"));
  try {
    for (const target of [
      { engine: "surge", platform: "ios", version: "5.22.0" },
      { engine: "surge", platform: "macos", version: "6.9.1" },
    ] as const) {
      const profile = defineProfile({ ...base, target, surge: { ipRewrite: rules } });
      const result = checkBuild(defineBuild({ profiles: { profile } }));
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.profiles[0]?.diagnostics.map((d) => [d.code, d.path]),
        [["TARGET_UNSUPPORTED", "surge.ipRewrite"]],
      );
    }
    const phone = defineProfile({
      ...base,
      target: { engine: "surge", platform: "ios", version: "6.1.0" },
      surge: { ipRewrite: rules },
    });
    const mac = (ipRewrite: readonly (typeof rules)[number][]) =>
      defineProfile({
        ...base,
        target: { engine: "surge", platform: "macos", version: "6.13.0" },
        surge: { ipRewrite },
      });
    const publish = (desktop: ReturnType<typeof mac>) =>
      runBuild(defineBuild({ outDir, profiles: { phone, desktop } }));
    const good = await publish(mac([rules[1], rules[2]]));
    assert.equal(good.published, true);
    const output = join(outDir, "out", "desktop.conf");
    const previous = await readFile(output, "utf8");
    assert.match(previous, /10\.7\.0\.0\/24 = reject/);
    const failed = await publish(mac(rules));
    assert.equal(failed.published, false);
    assert.equal(failed.check!.profiles.find((p) => p.key === "phone")?.ok, true);
    assert.deepEqual(
      failed
        .check!.profiles.find((p) => p.key === "desktop")
        ?.diagnostics.filter((d) => d.code === "SURGE_IP_REWRITE_REFLECT_REMOVED")
        .map((d) => d.path),
      ["surge.ipRewrite[0].action", "surge.ipRewrite[3].action"],
    );
    assert.equal(await readFile(output, "utf8"), previous);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
