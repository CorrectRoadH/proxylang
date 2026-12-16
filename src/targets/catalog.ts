// @concord-file
// @concord-implements docs/feature/targets/README.md
import { deepFreeze } from "../model/schema.js";
const surge = {
  engine: "surge",
  autoGroup: "surge-smart",
  protocols: ["hysteria2", "trojan", "http", "socks5", "anytls", "shadowsocks", "vmess", "vless"],
  endpoints: [],
  groups: ["select", "surge-smart", "surge-fallback"],
  nativeRuleSets: ["rule-set", "domain-set"],
  dns: "general",
} as const;
export const targetCatalog = deepFreeze([
  {
    engine: "sing-box",
    version: "1.14.4",
    autoGroup: "urltest",
    platforms: ["linux", "macos"],
    protocols: ["hysteria2", "trojan", "http", "socks5", "anytls", "shadowsocks", "vmess", "vless"],
    endpoints: ["sing-box-tailscale"],
    groups: ["select", "urltest"],
    nativeRuleSets: ["source", "binary"],
    dns: "typed",
  },
  { ...surge, platforms: ["ios"], version: "6.0.0" },
  {
    ...surge,
    platforms: ["macos"],
    version: "6.11.0",
    protocols: surge.protocols.filter((p) => p !== "vless"),
  },
  { ...surge, platforms: ["macos"], version: "6.12.0" },
  { ...surge, platforms: ["macos"], version: "6.13.0" },
  {
    engine: "mihomo",
    version: "1.19.34",
    autoGroup: "urltest",
    platforms: ["linux", "macos"],
    protocols: ["hysteria2", "trojan", "http", "socks5", "anytls", "shadowsocks", "vmess", "vless"],
    endpoints: [],
    groups: ["select", "urltest"],
    nativeRuleSets: ["yaml", "text"],
    dns: "clash",
  },
  {
    engine: "stash",
    version: "5.0.0",
    autoGroup: null,
    platforms: ["macos"],
    protocols: ["hysteria2", "trojan", "http", "socks5", "anytls", "shadowsocks", "vmess", "vless"],
    endpoints: [],
    groups: ["select"],
    nativeRuleSets: [],
    dns: "external",
  },
] as const);

type Descriptor = (typeof targetCatalog)[number];
type PublicTarget<D extends Descriptor> = D extends Descriptor
  ? {
      readonly engine: D["engine"];
      readonly platform: D["platforms"][number];
      readonly version: D["version"];
    }
  : never;
export type CatalogTarget = PublicTarget<Descriptor>;

export function platformTargets(target: { engine: string; platform: string }) {
  return targetCatalog.filter(
    (d) =>
      d.engine === target.engine && (d.platforms as readonly string[]).includes(target.platform),
  );
}
export function exactTarget(target: { engine: string; platform: string; version: string }) {
  return platformTargets(target).find((d) => d.version === target.version);
}
