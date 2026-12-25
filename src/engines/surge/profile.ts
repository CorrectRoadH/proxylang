// @concord-file
// @concord-implements docs/feature/targets/format/surge.md
import { assertData, deepFreeze } from "../../model/schema.js";
import {
  key,
  inputSchema,
  type SurgeProfileInput,
  type SurgeCondition,
  type SurgeGeneral,
  type SurgePolicy,
} from "../../model/surge-schema.js";
import { nativeNameSchema, isReservedNativeName } from "../../model/names.js";
import { RenderError } from "../../model/errors.js";
import { surgeProxy } from "./proxies.js";
import { surgeCapabilities } from "../../targets/surge.js";
import { exactTarget } from "../../targets/catalog.js";
import { validateProxyOptions } from "../../targets/proxies.js";
import type { Diagnostic, Secret } from "../../model/types.js";
export type SurgeProfileCompilation = {
  readonly ok: boolean;
  readonly artifactKind: "surge-profile";
  readonly diagnostics: readonly Diagnostic[];
  readonly bindings: readonly { readonly id: string; readonly nativeName: string }[];
};
export type SurgeProfileArtifact = {
  readonly artifactKind: "surge-profile";
  readonly content: string;
};
const plans = new WeakMap<SurgeProfileCompilation, SurgeProfileInput>();

export function compileSurgeProfile(input: unknown): SurgeProfileCompilation {
  const diagnostics: Diagnostic[] = [];
  const error = (code: string, path = "$") =>
    diagnostics.push({ severity: "error", code, path, message: code });
  const failure = (): SurgeProfileCompilation =>
    deepFreeze({ ok: false, artifactKind: "surge-profile", diagnostics, bindings: [] });
  try {
    assertData(input);
  } catch {
    error("INVALID_INPUT_GRAPH");
    return failure();
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.path[0] === "ipRewrite") {
        const [, index, field] = issue.path;
        const path = typeof index === "number" ? `surge.ipRewrite[${index}]` : "surge.ipRewrite";
        error("INVALID_SCHEMA", typeof field === "string" ? `${path}.${field}` : path);
      } else if (!diagnostics.some((d) => d.path === "$")) error("INVALID_SCHEMA");
    }
    return failure();
  }
  // Zod object parsing follows schema order; native profile ordering follows the author.
  if (parsed.data.general) {
    const general = parsed.data.general;
    parsed.data.general = Object.fromEntries(
      Object.keys((input as SurgeProfileInput).general!).map((key) => [
        key,
        general[key as keyof SurgeGeneral],
      ]),
    ) as SurgeGeneral;
  }
  if (parsed.data.extraGeneral) {
    const extraGeneral = parsed.data.extraGeneral;
    parsed.data.extraGeneral = Object.fromEntries(
      Object.keys((input as SurgeProfileInput).extraGeneral!).map((key) => [
        key,
        extraGeneral[key]!,
      ]),
    );
  }
  const p: SurgeProfileInput = deepFreeze(parsed.data);
  const capabilities = surgeCapabilities(p.target.platform, p.target.version);
  if (p.ipRewrite?.length && !capabilities.ipRewrite)
    diagnostics.push({
      severity: "error",
      code: "TARGET_UNSUPPORTED",
      path: "surge.ipRewrite",
      message: "IP Rewrite 需要 Surge Mac 6.10.0 或 iOS 5.23.0 及以上版本",
    });
  else
    for (const [i, rule] of (p.ipRewrite ?? []).entries()) {
      if (rule.action !== "reflect") continue;
      const path = `surge.ipRewrite[${i}].action`;
      diagnostics.push(
        capabilities.reflectRemoved
          ? {
              severity: "error",
              code: "SURGE_IP_REWRITE_REFLECT_REMOVED",
              path,
              message: `Surge ${p.target.platform} ${p.target.version} 会忽略 reflect，请移除此规则并检查后续匹配`,
            }
          : {
              severity: "warning",
              code: "SURGE_IP_REWRITE_REFLECT_DEPRECATED",
              path,
              message: "升级到 Surge Mac 6.13.0 或 iOS 6.2.0 后 reflect 将失效",
            },
      );
    }
  const tunnels = p.tunnels ?? [];
  const resources = [...p.nodes, ...tunnels, ...p.groups];
  if (resources.length > 1000) error("RESOURCE_LIMIT");
  const ids = new Set(resources.map((r) => r.id));
  if (ids.size !== resources.length) error("DUPLICATE_RESOURCE");
  if (Object.keys(p.names ?? {}).some((id) => !ids.has(id))) error("UNKNOWN_NAME_MAPPING");
  const bindings = resources.map((r) => ({ id: r.id, nativeName: p.names?.[r.id] ?? r.id }));
  if (
    bindings.some(
      (b) =>
        !nativeNameSchema.safeParse(b.nativeName).success ||
        isReservedNativeName(b.nativeName, "surge"),
    )
  )
    error("INVALID_NATIVE_NAME");
  if (new Set(bindings.map((b) => b.nativeName)).size !== bindings.length)
    error("DUPLICATE_NATIVE_NAME");
  if (new Set(tunnels.map((t) => t.sectionName)).size !== tunnels.length)
    error("DUPLICATE_TUNNEL_SECTION");
  if (
    p.target.platform === "ios" &&
    ["bypass-system", "replica", "tls-provider", "bypass-tun", "external-controller-access"].some(
      (k) => Object.hasOwn(p.general ?? {}, k),
    )
  )
    error("PLATFORM_OPTION_UNSUPPORTED");
  if (new Set((p.hosts ?? []).map((h) => h.pattern.toLowerCase())).size !== (p.hosts ?? []).length)
    error("DUPLICATE_HOST_PATTERN");
  const checkPolicy = (action: SurgePolicy, path = "$") => {
    if ("ref" in action && !ids.has(action.ref)) error("MISSING_REFERENCE", path);
  };
  const edges = new Map(resources.map((r) => [r.id, [] as string[]]));
  const proxyIds = new Set([...p.nodes, ...tunnels].map((n) => n.id));
  const descriptor = exactTarget(p.target);
  for (const node of p.nodes) {
    if (!descriptor?.protocols.some((protocol) => protocol === node.type))
      diagnostics.push({
        severity: "error",
        code: "PROTOCOL_UNSUPPORTED",
        path: `proxies.${node.id}`,
        message: `Surge ${p.target.platform} ${p.target.version} 不支持 ${node.type}`,
      });
    else validateProxyOptions(node, { id: "profile", ...p.target }, diagnostics);
    if (node.via) {
      checkPolicy({ ref: node.via }, `proxies.${node.id}.via`);
      edges.get(node.id)!.push(node.via);
    }
  }
  for (const group of p.groups) {
    if (
      group.type === "smart" &&
      (group.url !== undefined ||
        group.intervalSeconds !== undefined ||
        group.timeoutSeconds !== undefined)
    )
      error("GROUP_OPTION_UNSUPPORTED", `groups.${group.id}.surge`);
    for (const [i, member] of group.members.entries()) {
      checkPolicy(member, `groups.${group.id}.members[${i}]`);
      if (group.type === "smart" && (!("ref" in member) || !proxyIds.has(member.ref)))
        error("SMART_MEMBER_UNSUPPORTED", `groups.${group.id}.members[${i}]`);
      if ("ref" in member) edges.get(group.id)!.push(member.ref);
    }
  }
  const active = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string): void => {
    if (active.has(id)) {
      error("RESOURCE_CYCLE", `${p.groups.some((g) => g.id === id) ? "groups" : "proxies"}.${id}`);
      return;
    }
    if (visited.has(id)) return;
    active.add(id);
    for (const next of edges.get(id) ?? []) visit(next);
    active.delete(id);
    visited.add(id);
  };
  if (resources.length <= 1000) for (const id of ids) visit(id);
  const formats = new Map<string, { settings: string; id?: string }>();
  const checkCondition = (c: SurgeCondition, depth: number, path: string): void => {
    if (depth > 10) {
      error("LOGICAL_DEPTH_EXCEEDED", path);
      return;
    }
    if (c.noResolve !== undefined && !["ipCidr", "ipCidr6", "ipAsn", "ruleSet"].includes(c.type))
      error("RULE_OPTION_UNSUPPORTED", path);
    if (c.includeSniffed !== undefined && !["domain", "domainSuffix", "ruleSet"].includes(c.type))
      error("RULE_OPTION_UNSUPPORTED", path);
    if (p.target.platform === "ios" && ["processName", "macAddress"].includes(c.type))
      error("PLATFORM_RULE_UNSUPPORTED", path);
    if (c.type === "all" || c.type === "any")
      for (const [i, child] of c.conditions.entries())
        checkCondition(child, depth + 1, `${path}.conditions[${i}]`);
    if (c.type === "not") checkCondition(c.condition, depth + 1, path + ".condition");
    if (c.type === "ruleSet") {
      if (c.intervalSeconds !== undefined && (depth > 0 || c.builtin))
        error("RULESET_COMPOSITION_UNSUPPORTED", path);
      if (c.builtin && c.format !== "rule-set") error("BUILTIN_RULESET_FORMAT");
      if (c.url) {
        const key = c.url;
        const settings = `${c.format}:${c.intervalSeconds ?? 86400}`;
        const previous = formats.get(key);
        if (previous && previous.settings !== settings) error("RULESET_FORMAT_CONFLICT");
        if (!previous) formats.set(key, { settings, id: c.id });
      }
    }
  };
  for (const [i, rule] of p.rules.entries()) {
    checkPolicy(rule.then, `routes[${i}].to`);
    checkCondition(rule.when, 0, `routes[${i}].when`);
  }
  checkPolicy(p.fallback, "fallback");
  if (diagnostics.some((d) => d.severity === "error")) return failure();
  let unindexedRuleSet = false;
  for (const { id } of formats.values()) {
    if (!id) {
      if (unindexedRuleSet) continue;
      unindexedRuleSet = true;
    }
    diagnostics.push({
      severity: "warning",
      code: "EXTERNAL_RULESET_UNVERIFIED",
      path: id ? `ruleSets.${id}` : "rules",
      message: "External content is owned by the client",
    });
  }
  for (const key of Object.keys(p.extraGeneral ?? {}))
    diagnostics.push({
      severity: "warning",
      code: "UNVERIFIED_SURGE_OPTION",
      path: `surge.extraGeneral.${key}`,
      message: `Unverified Surge [General] option "${key}" is emitted without SDK target validation.`,
    });
  if (p.general?.["tun-included-routes"]?.length)
    diagnostics.push({
      severity: "warning",
      code: "SURGE_TUN_INCLUDED_ROUTES_WARNING",
      path: "surge.general.tun-included-routes",
      message: "Surge warns against configuring tun-included-routes unless explicitly required.",
    });
  const result: SurgeProfileCompilation = deepFreeze({
    ok: true,
    artifactKind: "surge-profile",
    diagnostics,
    bindings,
  });
  plans.set(result, p);
  return result;
}

function conditionOptions(c: SurgeCondition): string[] {
  return [
    ...(c.noResolve ? ["no-resolve"] : []),
    ...("includeSniffed" in c && c.includeSniffed ? ["extended-matching"] : []),
    ...(c.type === "ruleSet" && c.intervalSeconds !== undefined
      ? [`update-interval=${c.intervalSeconds}`]
      : []),
  ];
}
function conditionText(c: SurgeCondition): string {
  switch (c.type) {
    case "all":
    case "any":
      return `${c.type === "all" ? "AND" : "OR"},(${c.conditions.map((x) => `(${[conditionText(x), ...conditionOptions(x)].join(",")})`).join(",")})`;
    case "not":
      return `NOT,((${[conditionText(c.condition), ...conditionOptions(c.condition)].join(",")}))`;
    case "port":
    case "sourcePort":
      return `${c.type === "port" ? "DEST-PORT" : "SRC-PORT"},${c.from}${c.to === undefined || c.to === c.from ? "" : `-${c.to}`}`;
    case "network":
      return `PROTOCOL,${c.value.toUpperCase()}`;
    case "ruleSet":
      return `${c.format === "rule-set" ? "RULE-SET" : "DOMAIN-SET"},${c.url ?? c.builtin}`;
    default: {
      const types = {
        domain: "DOMAIN",
        domainSuffix: "DOMAIN-SUFFIX",
        ipCidr: "IP-CIDR",
        ipCidr6: "IP-CIDR6",
        ipAsn: "IP-ASN",
        sourceIp: "SRC-IP",
        processName: "PROCESS-NAME",
        macAddress: "MAC-ADDRESS",
      };
      return `${types[c.type]},${c.value}`;
    }
  }
}
function renderProfile(
  compilation: SurgeProfileCompilation,
  read: (token: Secret) => string,
): SurgeProfileArtifact {
  const p = plans.get(compilation);
  if (!p) throw new RenderError("COMPILATION_FAILED");
  const name = (id: string) => p.names?.[id] ?? id;
  const action = (value: SurgePolicy) => ("ref" in value ? name(value.ref) : value.builtin);
  const credential = (token: Secret, kind: "key" | "control" | "tailscale"): string => {
    const value = read(token);
    const valid =
      kind === "key"
        ? key.safeParse(value).success
        : kind === "control"
          ? /^[A-Za-z0-9_.+%-]+$/.test(value)
          : /^[A-Za-z0-9_-]+$/.test(value);
    if (!valid) throw new RenderError("SURGE_VALUE_UNREPRESENTABLE");
    return value;
  };
  const lines: string[] = [];
  if (p.managed) {
    const address = new URL(p.managed.url);
    for (const [k, v] of Object.entries(p.managed.query ?? {}))
      address.searchParams.set(k, typeof v === "string" ? v : read(v));
    lines.push(
      `#!MANAGED-CONFIG ${address.href} interval=${p.managed.intervalSeconds} strict=${p.managed.strict}`,
      "",
    );
  }
  lines.push("[General]");
  for (const [k, v] of Object.entries(p.general ?? {})) {
    const value = Array.isArray(v)
      ? v.join(", ")
      : typeof v === "object"
        ? `${credential((v as { password: Secret }).password, "control")}@${(v as { listen: string }).listen}`
        : String(v);
    lines.push(`${k} = ${value}`);
  }
  for (const [k, v] of Object.entries(p.extraGeneral ?? {})) {
    const value = Array.isArray(v) ? v.join(", ") : String(v);
    lines.push(`${k} = ${value}`);
  }
  if (p.ipRewrite?.length) {
    lines.push("", "[IP Rewrite]");
    for (const { target, action } of p.ipRewrite) lines.push(`${target} = ${action}`);
  }
  lines.push("", "[Host]");
  for (const h of p.hosts ?? [])
    lines.push(
      `${h.pattern} = ${[
        ...(h.address ? [h.address] : []),
        ...(h.server ? [`server:${Array.isArray(h.server) ? h.server.join(",") : h.server}`] : []),
      ].join(", ")}`,
    );
  lines.push("", "[Proxy]");
  for (const n of p.nodes) lines.push(surgeProxy(n, read, name));
  for (const t of p.tunnels ?? [])
    lines.push(`${name(t.id)} = ${t.type}, section-name=${t.sectionName}`);
  for (const t of p.tunnels ?? []) {
    lines.push("", `[${t.type === "tailscale" ? "Tailscale" : "WireGuard"} ${t.sectionName}]`);
    if (t.type === "tailscale") {
      lines.push(`auth-key = ${credential(t.authKey, "tailscale")}`, `hostname = ${t.hostname}`);
      if (t.dnsServer) lines.push(`dns-server = ${t.dnsServer.join(", ")}`);
      if (t.autoAddMagicDnsRule !== undefined)
        lines.push(`auto-add-magic-dns-rule = ${t.autoAddMagicDnsRule}`);
      if (t.idleKeepalive !== undefined) lines.push(`idle-keepalive = ${t.idleKeepalive}`);
      if (t.exitNode !== undefined) lines.push(`exit-node = ${t.exitNode}`);
      if (t.allowPeerAccess !== undefined) lines.push(`allow-peer-access = ${t.allowPeerAccess}`);
      if (t.advertiseExitNode !== undefined)
        lines.push(`advertise-exit-node = ${t.advertiseExitNode}`);
      if (t.advertiseRoutes) lines.push(`advertise-routes = ${t.advertiseRoutes.join(", ")}`);
    } else {
      lines.push(`private-key = ${credential(t.privateKey, "key")}`, `self-ip = ${t.selfIp}`);
      if (t.dnsServer) lines.push(`dns-server = ${t.dnsServer.join(", ")}`);
      if (t.mtu !== undefined) lines.push(`mtu = ${t.mtu}`);
      if (t.listenPort !== undefined) lines.push(`listen-port = ${t.listenPort}`);
      if (t.allowPeerAccess !== undefined) lines.push(`allow-peer-access = ${t.allowPeerAccess}`);
      for (const peer of t.peers) {
        const values = [`public-key = ${peer.publicKey}`];
        if (peer.presharedKey)
          values.push(`preshared-key = ${credential(peer.presharedKey, "key")}`);
        values.push(`allowed-ips = "${peer.allowedIps.join(", ")}"`);
        if (peer.endpoint) values.push(`endpoint = ${peer.endpoint}`);
        if (peer.persistentKeepalive !== undefined)
          values.push(`keepalive = ${peer.persistentKeepalive}`);
        lines.push(`peer = (${values.join(", ")})`);
      }
    }
  }
  lines.push("", "[Proxy Group]");
  for (const g of p.groups)
    lines.push(
      `${name(g.id)} = ${[g.type, ...g.members.map(action), ...(g.hidden !== undefined ? [`hidden=${g.hidden}`] : []), ...(g.category ? [`category=${g.category}`] : []), ...(g.url ? [`url=${g.url}`] : []), ...(g.intervalSeconds !== undefined ? [`interval=${g.intervalSeconds}`] : []), ...(g.timeoutSeconds !== undefined ? [`timeout=${g.timeoutSeconds}`] : [])].join(", ")}`,
    );
  lines.push("", "[Rule]");
  for (const r of p.rules)
    lines.push([conditionText(r.when), action(r.then), ...conditionOptions(r.when)].join(","));
  lines.push(`FINAL,${action(p.fallback)}`, "");
  return deepFreeze({ artifactKind: "surge-profile", content: lines.join("\n") });
}
export function renderSurgeProfile(
  compilation: SurgeProfileCompilation,
  resolveSecret: (token: Secret) => string,
): SurgeProfileArtifact {
  return renderProfile(compilation, resolveSecret);
}
export function renderSurgeProfiles(
  compilations: readonly SurgeProfileCompilation[],
  resolveSecret: (token: Secret) => string,
): readonly SurgeProfileArtifact[] {
  if (compilations.some((c) => !plans.has(c))) throw new RenderError("COMPILATION_FAILED");
  const read = resolveSecret;
  return deepFreeze(compilations.map((c) => renderProfile(c, read)));
}
