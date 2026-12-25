import {
  defineSecrets,
  defineBuild,
  defineProfile,
  defineProxyGroup,
  defineRoutes,
  checkBuild,
  runBuild,
  proxy,
  match,
  group,
  surge,
  singbox,
  dnsRule,
  ruleSet,
  outbound,
  type Target,
  type Exit,
  type Condition,
  type SecretRef,
  type Secrets,
  type Profile,
  type ProxyNode,
  type Route,
} from "proxylang";
// @feature docs/feature/profile/library/README.md
const secrets = defineSecrets({
  TEST_PASSWORD: { value: "test", validation: "test-valid" },
  TEST_UUID: { env: "TEST_UUID", validation: "11111111-2222-4333-8444-555555555555" },
});
const edge = proxy.trojan({
  id: "edge",
  name: "Edge",
  server: "192.0.2.10",
  port: 443,
  password: secrets.TEST_PASSWORD,
});
const relay = defineProxyGroup({
  id: "relay",
  algorithm: group.select(),
  members: [[edge], outbound.direct],
});
const chained = proxy.http({
  id: "chained",
  server: "192.0.2.20",
  port: 8080,
  password: secrets.TEST_PASSWORD,
  via: relay,
});
const conditions: Condition[] = match.domainSuffix(["one.example", "two.example"], {
  includeSniffed: true,
});
const routes: Route[] = defineRoutes({
  when: [conditions, match.not(match.network("udp"))],
  to: edge,
});
const profile: Profile = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [edge, chained],
  groups: [relay],
  routes,
  fallback: outbound.direct,
});
const build = defineBuild({ profiles: { laptop: profile }, secrets });
checkBuild(build);
void runBuild(build, { validation: true });
const ref: SecretRef = secrets.TEST_PASSWORD;
const collection: Secrets = secrets;
const exit: Exit = relay;
const node: ProxyNode = edge;
void [ref, collection, exit, node];
const source = ruleSet({
  id: "external",
  surge: { url: "https://rules.example.com/list.txt" },
  singBox: { url: "https://rules.example.com/list.srs", format: "binary", intervalSeconds: 86400 },
});
defineRoutes({ when: source, to: outbound.direct });
proxy.builder(edge).via(relay).name("Named").tcpFastOpen(true).build();
// @ts-expect-error unknown secret names fail before runtime
void secrets.TEST_MISSING;
// @ts-expect-error raw values cannot stand in for secret handles
proxy.trojan({ id: "edge", server: "192.0.2.10", port: 443, password: "test" });
// @ts-expect-error secret handle shape cannot be forged
const forged: SecretRef = { type: "env", name: "TEST_PASSWORD" };
void forged;
// @ts-expect-error destinations are objects only
defineRoutes({ when: match.domain("example.com"), to: "edge" });
// @ts-expect-error group members are objects only
defineProxyGroup({ id: "invalid", algorithm: group.select(), members: ["edge"] });
// @ts-expect-error via is an exit resource, not an id
proxy.trojan({ ...edge, via: "relay" });
proxy.builder(edge).via(outbound.direct).build();
proxy.trojan({ ...edge, via: outbound.direct });
const tunnel = surge.tailscale({
  id: "mesh",
  sectionName: "Example",
  authKey: secrets.TEST_PASSWORD,
  hostname: "example-device",
});
proxy.builder(edge).via(tunnel).build();
proxy.http({
  id: "http-via-tunnel",
  server: "192.0.2.10",
  port: 8080,
  password: secrets.TEST_PASSWORD,
  via: tunnel,
});
const endpoint = singbox.tailscale({
  id: "sb-mesh",
  hostname: "example-device",
  stateDirectory: "identities/mesh",
  acceptRoutes: true,
  bootstrapResolver: "192.0.2.53",
});
proxy.builder(edge).via(endpoint).build();
proxy.http({
  id: "http-via-endpoint",
  server: "192.0.2.10",
  port: 8080,
  password: secrets.TEST_PASSWORD,
  via: endpoint,
});
proxy.socks5({
  id: "socks-udp",
  server: "192.0.2.10",
  port: 1080,
  password: secrets.TEST_PASSWORD,
  surge: { udpRelay: true },
});
proxy.socks5({
  id: "socks-bad-udp",
  server: "192.0.2.10",
  port: 1080,
  password: secrets.TEST_PASSWORD,
  // @ts-expect-error socks5 surge.udpRelay only accepts true
  surge: { udpRelay: false },
});
proxy.socks5({
  id: "socks-bad-quic",
  server: "192.0.2.10",
  port: 1080,
  password: secrets.TEST_PASSWORD,
  // @ts-expect-error socks5 does not accept blockQuic
  surge: { blockQuic: "off" },
});
// @ts-expect-error label is replaced by name
proxy.builder(edge).label("Old");
// @ts-expect-error application metadata is not protocol data
proxy.trojan({ ...edge, region: "TEST" });
proxy.http({
  id: "http",
  server: "192.0.2.10",
  port: 443,
  password: secrets.TEST_PASSWORD,
  // @ts-expect-error HTTP does not accept UUID
  uuid: secrets.TEST_UUID,
});
// @ts-expect-error exact versions only
const badTarget: Target = { engine: "surge", platform: "macos", version: "0.0.0" };
void badTarget;
// @ts-expect-error a listed Mac version cannot be used on iOS
const wrongSurgePlatform: Target = { engine: "surge", platform: "ios", version: "6.13.0" };
void wrongSurgePlatform;
// @ts-expect-error Stash only supports macOS
const badPlatform: Target = { engine: "stash", platform: "linux", version: "5.0.0" };
void badPlatform;
// @ts-expect-error nested target selects the engine-specific extension
defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  singBox: { mode: "fragment" },
});
// @ts-expect-error Stash has no engine-specific extension
defineProfile({
  target: { engine: "stash", platform: "macos", version: "5.0.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  mihomo: { mode: "fragment" },
});
const smart = defineProxyGroup({ id: "smart", algorithm: surge.smart(), members: edge });
// @ts-expect-error Surge-only algorithms cannot be used in sing-box Profiles
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [edge],
  groups: [smart],
  routes: [],
  fallback: edge,
});
// @ts-expect-error includeSniffed is not an IP condition option
match.ipCidr("192.0.2.0/24", { includeSniffed: false });
// @ts-expect-error noResolve is not a domain condition option
match.domain("example.com", { noResolve: false });
// @ts-expect-error source IP has no matching options
match.sourceIp("192.0.2.1", { noResolve: false });
// @ts-expect-error source and validation values have strict types
defineSecrets({ TEST_PASSWORD: { value: "test", env: "TEST_PASSWORD" } });
// @ts-expect-error rule sets need a stable id
ruleSet({ surge: { url: "https://rules.example.com/list.txt" } });
// @ts-expect-error cross-engine rule sets do not accept destinations
ruleSet({ id: "test", surge: { url: "https://rules.example.com/list.txt" }, to: edge });
// @ts-expect-error build accepts a declared collection, not a resolver callback
defineBuild({ profiles: { one: profile }, secrets: () => "" });
import {
  // @ts-expect-error removed public API
  compile,
  // @ts-expect-error removed public API
  render,
  // @ts-expect-error removed public API
  secret,
  // @ts-expect-error removed public API
  secrets as oldSecrets,
  // @ts-expect-error removed public API
  mihomo,
  // @ts-expect-error removed public API
  defineRoute,
  // @ts-expect-error removed public API
  defineConfig,
} from "proxylang";
void [compile, render, secret, oldSecrets, mihomo, defineRoute, defineConfig, singbox];

defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  // @ts-expect-error case expectations are object references
  cases: [{ name: "invalid", request: {}, expect: "edge" }],
});

defineProxyGroup({
  id: "tested",
  algorithm: group.select(),
  members: [edge],
  surge: { url: "https://test.example.com/probe", intervalSeconds: 300, timeoutSeconds: 10 },
});
defineProxyGroup({
  id: "invalid",
  algorithm: group.select(),
  members: [edge],
  // @ts-expect-error select availability test fields live inside the surge branch
  url: "https://test.example.com/probe",
});

// @feature docs/feature/profile/library/README.md#资源与-profile
const flattened = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [[edge]],
  groups: [[relay]],
  routes: [[routes]],
  dns: [dnsRule(["internal.example", "*.internal.example"], ["192.0.2.52", "192.0.2.53"])],
  surge: {
    hosts: [{ pattern: "alias.example", server: ["192.0.2.52", "192.0.2.53"] }],
  },
  cases: [[{ name: "example", request: { domain: "example.com" }, expect: edge }]],
  fallback: edge,
});
flattened.proxies.forEach((resource) => {
  const id: string = resource.id;
  void id;
});
flattened.groups.forEach((resource) => {
  const members: readonly Exit[] = resource.members;
  void members;
});
flattened.routes.forEach((route) => {
  const to: Exit = route.to;
  const when: Condition = route.when;
  void [to, when];
});
flattened.dns.forEach((rule) => {
  const pattern: string = rule.pattern;
  void pattern;
});
flattened.cases.forEach((routeCase) => {
  const expect: Exit = routeCase.expect;
  void expect;
});
// @ts-expect-error returned resource lists are readonly
flattened.proxies.push(edge);
// @ts-expect-error returned group lists are readonly
flattened.groups.push(relay);
// @ts-expect-error returned routes are readonly
flattened.routes.push(routes[0]!);
// @ts-expect-error returned DNS rules are readonly
flattened.dns.push({ pattern: "example.com", server: "192.0.2.53" });
// @ts-expect-error returned case lists are readonly
flattened.cases.push({ name: "invalid", request: {}, expect: edge });
// @ts-expect-error concrete Profile target still narrows extension fields after a spread
defineProfile({ ...flattened, singBox: { mode: "fragment" } });

// @feature docs/feature/routing-cases/library.md#explainprofile
import {
  explainProfile,
  type RouteRequest,
  type Assumptions,
  type Explanation,
  type CaseResult,
} from "proxylang";
const request: RouteRequest = { domain: "example.com", resolvedIp: "192.0.2.7", network: "tcp" };
const assumptions: Assumptions = { hit: [], restMiss: true };
const explained = explainProfile(flattened, request, assumptions);
explainProfile(flattened, request, { restMiss: false });
// @ts-expect-error restMiss must be boolean
const badRestMiss: Assumptions = { restMiss: "true" };
void badRestMiss;
if (explained.ok) {
  const value: Explanation = explained.explanation;
  const exit: string | undefined = value.exit;
  void exit;
} else
  explained.diagnostics.forEach((d) => {
    const code: string = d.code;
    void code;
  });
// @ts-expect-error requests use the supported transport union
explainProfile(flattened, { network: "icmp" });
// @ts-expect-error assumptions reference SDK objects, not IDs
explainProfile(flattened, {}, { hit: ["external"] });
// @ts-expect-error cases expect SDK exits, not IDs
const invalidCase: RouteCase = { name: "invalid", request: {}, expect: "edge" };
void invalidCase;
const caseResult: CaseResult = {
  profile: "example",
  name: "example",
  ok: false,
  outcome: "indeterminate",
  expected: "edge",
  needs: { kind: "dns" },
};
void caseResult;

// @feature docs/feature/profile/library/surge.md#不支持-udp-的出口
const surgeUdpGeneral: import("proxylang").SurgeGeneral = {
  "udp-policy-not-supported-behaviour": "REJECT",
};
const surgeDirectGeneral: import("proxylang").SurgeGeneral = {
  "udp-policy-not-supported-behaviour": "DIRECT",
};
defineProfile({
  target: { engine: "surge", platform: "ios", version: "6.0.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  surge: { general: [[surgeUdpGeneral], surgeDirectGeneral] },
});
const invalidUdpGeneral: import("proxylang").SurgeGeneral = {
  // @ts-expect-error the Surge option uses an uppercase literal union
  "udp-policy-not-supported-behaviour": "reject",
};
void invalidUdpGeneral;

// @feature docs/feature/profile/library/conditions.md#真实-ip-域名
const realIpProfile = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  realIp: [["*.local"], "internal.example"],
});
const flattenedRealIp: readonly string[] = realIpProfile.realIp;
void flattenedRealIp;
defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  // @ts-expect-error realIp accepts string fragments only
  realIp: [123],
});

// @feature docs/feature/profile/library/conditions.md#服务端域名别名
const aliasedProfile = defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  serverAliases: { "edge.example.com": "origin.example.com" },
});
const flattenedAliases: Readonly<Record<string, string>> = aliasedProfile.serverAliases;
void flattenedAliases;
void runBuild(build, { validation: true, dryRun: true });
defineProfile({
  target: { engine: "surge", platform: "macos", version: "6.12.0" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  // @ts-expect-error serverAliases values must be strings
  serverAliases: { "edge.example.com": 123 },
});

// @feature docs/feature/profile/library/surge.md#general-与-host
const surgeMcpGeneral: import("proxylang").SurgeGeneral = {
  "http-api-mcp": true,
};
void surgeMcpGeneral;
const invalidMcpGeneral: import("proxylang").SurgeGeneral = {
  // @ts-expect-error http-api-mcp is boolean
  "http-api-mcp": "true",
};
void invalidMcpGeneral;

const surgeExtra: import("proxylang").SurgeExtraGeneral = {
  "log-file-size-limit": 100,
  "allow-wifi-access": true,
  "custom-list": ["a", "b"],
};
void surgeExtra;
defineProfile({
  target: { engine: "surge", platform: "ios", version: "6.0.0" },
  proxies: [
    proxy.trojan({
      id: "adaptive",
      server: "192.0.2.10",
      port: 443,
      password: secrets.TEST_PASSWORD,
      surge: { blockQuic: "adaptive" },
    }),
    surge.tailscale({
      id: "ts",
      sectionName: "HomeTS",
      authKey: secrets.TEST_PASSWORD,
      hostname: "iphone",
      allowPeerAccess: true,
      exitNode: "edge-us",
      advertiseExitNode: false,
      advertiseRoutes: ["192.168.0.0/24"],
    }),
  ],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  surge: { extraGeneral: [[surgeExtra]] },
});

// @feature docs/feature/profile/library/sing-box.md#版本与模式矩阵
const sbMesh = singbox.tailscale({
  id: "sb-mesh",
  hostname: "box",
  stateDirectory: "identities/box",
  acceptRoutes: true,
  bootstrapResolver: "192.0.2.53",
});
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [edge, sbMesh],
  groups: [relay],
  routes: [],
  fallback: outbound.direct,
  singBox: {
    mode: "standalone",
    listener: { port: 7890, resolver: "192.0.2.53" },
    defaultDns: "https://dns.quad9.net/dns-query",
    ruleSetDetour: relay,
  },
});
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [edge, sbMesh],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  singBox: {
    mode: "standalone",
    listener: { port: 7890, resolver: "192.0.2.53" },
    ruleSetDetour: sbMesh,
  },
});
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  singBox: {
    mode: "fragment",
    ruleSetDetour: outbound.direct,
  },
});
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  singBox: {
    // @ts-expect-error defaultDns must be a string IP or DoH URL
    defaultDns: 123,
  },
});
defineProfile({
  target: { engine: "sing-box", platform: "linux", version: "1.14.4" },
  proxies: [edge],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  singBox: {
    // @ts-expect-error ruleSetDetour references an Exit object, not an id string
    ruleSetDetour: "edge",
  },
});
defineProfile({
  target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
  proxies: [],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  mihomo: {
    // @ts-expect-error Mihomo does not accept defaultDns
    defaultDns: "1.1.1.1",
  },
});
defineProfile({
  target: { engine: "mihomo", platform: "linux", version: "1.19.34" },
  proxies: [edge],
  groups: [],
  routes: [],
  fallback: outbound.direct,
  mihomo: {
    // @ts-expect-error Mihomo does not accept ruleSetDetour
    ruleSetDetour: edge,
  },
});
