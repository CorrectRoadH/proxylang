// @concord-file
// @concord-implements docs/feature/profile/library/README.md#引用规则
// @concord-implements docs/feature/targets/README.md#诊断
import ipaddr from "ipaddr.js";
import { nodeIsTcpOnly } from "./protocols.js";
import { truthPossibilities } from "./network.js";
import type {
  Profile,
  Exit,
  Condition,
  SecretRef,
  Secrets,
  RuleSet,
  ExternalRuleSet,
} from "./profile-types.js";
import type { Diagnostic, NativeRuleSet, Match } from "./types.js";
import { kindOf, originOf } from "./identity.js";
import { nativeNameSchema, isReservedNativeName } from "./names.js";
import { sourceFor } from "./secret-store.js";
export type Selection =
  | { kind: "name"; resource: string; nativeName: string }
  | { kind: "algorithm"; group: string; algorithm: "surge-smart" | "urltest"; parameters?: object }
  | {
      kind: "ruleSet";
      ruleSet: string;
      branch: "surge" | "singBox" | "mihomo";
      nativeName: string;
    };
export type InspectedProfile = {
  diagnostics: Diagnostic[];
  selections: Selection[];
  names: Map<string, string>;
  rules: { type: "route"; when: Condition | Match; to: Exit }[];
  secretRefs: Set<SecretRef>;
  ruleSets: Set<RuleSet>;
  mapped: Map<ExternalRuleSet, NativeRuleSet>;
};
export function inspectProfile(
  profile: Profile,
  key: string,
  secrets?: Secrets,
  checkSecrets = true,
): InspectedProfile {
  const diagnostics: Diagnostic[] = [];
  const selections: Selection[] = [];
  const error = (code: string, path: string, object: unknown, message = code) =>
    diagnostics.push({
      severity: "error",
      code,
      profile: key,
      path,
      message,
      origin: originOf(object) ?? originOf(profile),
    });
  const warn = (code: string, path: string, object: unknown, message = code) =>
    diagnostics.push({
      severity: "warning",
      code,
      profile: key,
      path,
      message,
      origin: originOf(object) ?? originOf(profile),
    });
  const resources = [...profile.proxies, ...profile.groups];
  const listed = new Set<object>(resources);
  const ids = new Map<string, object>();
  const names = new Map<string, string>();
  const usedNames = new Map<string, object>();
  const id = (object: { id: string }, path: string) => {
    const old = ids.get(object.id);
    if (old && old !== object) error("DUPLICATE_ID", path, object);
    else ids.set(object.id, object);
  };
  for (const resource of resources) {
    const path =
      resource.type === "proxy-group" ? `groups.${resource.id}` : `proxies.${resource.id}`;
    id(resource, path + ".id");
    const name = resource.name ?? resource.id;
    names.set(resource.id, name);
    if (
      usedNames.has(name) ||
      ["DIRECT", "REJECT", "REJECT-DROP", "REJECT-NO-DROP", "REJECT-TINYGIF"].includes(
        name.toUpperCase(),
      ) ||
      isReservedNativeName(name, profile.target.engine)
    )
      error("DUPLICATE_NATIVE_NAME", path + ".name", resource);
    else usedNames.set(name, resource);
    if (
      !nativeNameSchema.safeParse(name).success &&
      !["DIRECT", "REJECT"].includes(name.toUpperCase())
    )
      error("NAME_UNSAFE", path + ".name", resource);
    selections.push({ kind: "name", resource: resource.id, nativeName: name });
  }
  for (const resource of resources) {
    const path =
      resource.type === "proxy-group" ? `groups.${resource.id}` : `proxies.${resource.id}`;
    if (
      (kindOf(resource) === "tunnel" && profile.target.engine !== "surge") ||
      (kindOf(resource) === "endpoint" && profile.target.engine !== "sing-box")
    )
      error("TUNNEL_UNSUPPORTED", path, resource);
    if (resource.type === "proxy-group") {
      if (resource.surge !== undefined) {
        const hasTest =
          resource.surge.url !== undefined ||
          resource.surge.intervalSeconds !== undefined ||
          resource.surge.timeoutSeconds !== undefined;
        const allowed =
          resource.algorithm.type === "select" ||
          resource.algorithm.type === "surge-fallback" ||
          (!hasTest &&
            (resource.algorithm.type === "surge-smart" || resource.algorithm.type === "auto"));
        if (!allowed) error("GROUP_OPTION_UNSUPPORTED", path + ".surge", resource);
      }
      if (
        ["surge-smart", "surge-fallback"].includes(resource.algorithm.type) &&
        profile.target.engine !== "surge"
      )
        error("ALGORITHM_ENGINE_MISMATCH", path + ".algorithm", resource);
      else if (
        (resource.algorithm.type === "auto" && profile.target.engine === "stash") ||
        (resource.algorithm.type === "urltest" &&
          ["surge", "stash"].includes(profile.target.engine))
      )
        error("GROUP_ALGORITHM_UNSUPPORTED", path + ".algorithm", resource);
    }
  }
  const reference = (exit: Exit, path: string, owner: unknown) => {
    if (kindOf(exit) !== "builtin" && !listed.has(exit)) error("UNLISTED_EXIT", path, owner);
    if (
      profile.target.engine !== "surge" &&
      "builtin" in exit &&
      !["DIRECT", "REJECT"].includes(exit.builtin)
    )
      error("EXIT_UNSUPPORTED", path, owner);
  };
  const tailscaleDnsDefaults = new Map<object, boolean>();
  profile.dns?.forEach((rule, i) => {
    const server = rule.server;
    if (typeof server === "string") return;
    if (!("endpoint" in server)) {
      if (server.length > 1 && profile.target.engine === "sing-box")
        error(
          "DNS_UNSUPPORTED",
          `dns[${i}].server`,
          rule,
          "Multiple DNS servers per rule are not supported by sing-box",
        );
      return;
    }
    const { endpoint, acceptDefaultResolvers = false } = server;
    const path = `dns[${i}].server`;
    reference(endpoint, `${path}.endpoint`, rule);
    if (profile.target.engine !== "sing-box" || profile.singBox?.mode === "fragment")
      error("DNS_UNSUPPORTED", path, rule, "Tailscale DNS requires sing-box standalone");
    const previous = tailscaleDnsDefaults.get(endpoint);
    if (previous === undefined) tailscaleDnsDefaults.set(endpoint, acceptDefaultResolvers);
    else if (previous !== acceptDefaultResolvers)
      error("TAILSCALE_DNS_OPTIONS_CONFLICT", `${path}.acceptDefaultResolvers`, rule);
  });
  if (profile.singBox?.ruleSetDetour !== undefined) {
    const detour = profile.singBox.ruleSetDetour;
    const path = "singBox.ruleSetDetour";
    if (kindOf(detour) !== "builtin" && !listed.has(detour)) error("UNLISTED_EXIT", path, profile);
    if ("builtin" in detour && detour.builtin !== "DIRECT")
      error("EXIT_UNSUPPORTED", path, profile);
    if (
      kindOf(detour) === "tunnel" ||
      (kindOf(detour) === "endpoint" && profile.singBox.mode === "fragment")
    )
      error("MEMBER_TYPE_UNSUPPORTED", path, profile);
  }
  const edges = new Map<object, object[]>();
  for (const resource of resources) {
    const path =
      resource.type === "proxy-group" ? `groups.${resource.id}` : `proxies.${resource.id}`;
    if (resource.type === "proxy-group") {
      resource.members.forEach((m, i) => {
        reference(m, `${path}.members[${i}]`, resource);
        if (
          kindOf(m) === "endpoint" &&
          (profile.target.engine !== "sing-box" ||
            profile.singBox?.mode === "fragment" ||
            resource.algorithm.type !== "select")
        )
          error("MEMBER_TYPE_UNSUPPORTED", `${path}.members[${i}]`, resource);
      });
      edges.set(
        resource,
        resource.members.filter((m) => kindOf(m) !== "builtin"),
      );
      if (resource.algorithm.type === "auto" && profile.target.engine !== "stash")
        selections.push({
          kind: "algorithm",
          group: resource.id,
          algorithm: profile.target.engine === "surge" ? "surge-smart" : "urltest",
          ...(profile.target.engine === "surge"
            ? {}
            : {
                parameters: {
                  url: "https://www.gstatic.com/generate_204",
                  intervalSeconds: 180,
                  toleranceMs: 50,
                },
              }),
        });
    } else if ("via" in resource && resource.via) {
      const via = resource.via;
      const viaKind = kindOf(via);
      if (viaKind === "builtin") {
        if ("builtin" in via && via.builtin !== "DIRECT")
          error("MEMBER_TYPE_UNSUPPORTED", path + ".via", resource);
      } else {
        reference(via, path + ".via", resource);
        if (viaKind === "tunnel" && profile.target.engine !== "surge")
          error("TUNNEL_UNSUPPORTED", path + ".via", resource);
        if (
          viaKind === "endpoint" &&
          (profile.target.engine !== "sing-box" || profile.singBox?.mode === "fragment")
        )
          error("MEMBER_TYPE_UNSUPPORTED", path + ".via", resource);
        edges.set(resource, [via]);
      }
    }
  }
  const active: object[] = [];
  const visited = new Set<object>();
  const cycleKeys = new Set<string>();
  const visit = (v: object) => {
    const at = active.indexOf(v);
    if (at !== -1) {
      const cycle = active.slice(at) as { id: string }[];
      const ids = cycle.map((r) => r.id);
      const signature = [...ids].sort().join(",");
      if (!cycleKeys.has(signature)) {
        cycleKeys.add(signature);
        error(
          "GROUP_CYCLE",
          `${kindOf(v) === "group" ? "groups" : "proxies"}.${ids[0]}`,
          v,
          `Dependency cycle: ${ids.join(" -> ")}`,
        );
      }
      return;
    }
    if (visited.has(v)) return;
    active.push(v);
    for (const edge of edges.get(v) ?? []) visit(edge);
    active.pop();
    visited.add(v);
  };
  resources.forEach(visit);
  const tcpCache = new Map<object, boolean>();
  const tcpVisiting = new Set<object>();
  const tcpOnly = (exit: Exit): boolean => {
    const cached = tcpCache.get(exit);
    if (cached !== undefined) return cached;
    if (tcpVisiting.has(exit)) return false;
    tcpVisiting.add(exit);
    let tcp =
      kindOf(exit) === "node" &&
      nodeIsTcpOnly(exit as unknown as import("./types.js").ProxyNode, profile.target.engine);
    for (const edge of edges.get(exit) ?? []) tcp = tcpOnly(edge as Exit) || tcp;
    tcpVisiting.delete(exit);
    tcpCache.set(exit, tcp);
    return tcp;
  };
  const rejectUnsupportedUdp =
    (profile.target.engine === "surge" &&
      profile.surge?.general?.["udp-policy-not-supported-behaviour"] === "REJECT") ||
    (profile.target.engine === "sing-box" && profile.singBox?.unsupportedUdp === "reject");
  const relayCache = new Map<object, boolean>();
  const relayVisiting = new Set<object>();
  // @concord-code
  // @concord-implements docs/feature/profile/library/surge.md#不支持-udp-的出口
  // @concord-implements docs/feature/profile/library/sing-box.md#版本与模式矩阵
  const unsafeRelay = (exit: Exit): boolean => {
    const cached = relayCache.get(exit);
    if (cached !== undefined) return cached;
    if (relayVisiting.has(exit)) return false;
    relayVisiting.add(exit);
    // Only terminal capability is exempt. Every possible preceding hop stays strict.
    const unsafe =
      kindOf(exit) === "group"
        ? (edges.get(exit) ?? []).some((member) => unsafeRelay(member as Exit))
        : "via" in exit &&
          exit.via !== undefined &&
          kindOf(exit.via) !== "builtin" &&
          tcpOnly(exit.via);
    relayVisiting.delete(exit);
    relayCache.set(exit, unsafe);
    return unsafe;
  };
  const requiresTcp = (exit: Exit) => (rejectUnsupportedUdp ? unsafeRelay(exit) : tcpOnly(exit));
  profile.routes.forEach((route, i) => {
    if (requiresTcp(route.to) && truthPossibilities(route.when as Match, "udp").includes(true))
      error("TCP_ONLY_EXIT", `routes[${i}].to`, route);
  });
  if (requiresTcp(profile.fallback)) error("TCP_ONLY_EXIT", "fallback", profile);
  const secretRefs = new Set<SecretRef>();
  const scanned = new WeakSet<object>();
  function scan(value: unknown, path: string, owner: unknown) {
    if (!value || typeof value !== "object") return;
    if (kindOf(value) === "secret") {
      const ref = value as SecretRef;
      secretRefs.add(ref);
      if (checkSecrets && !sourceFor(secrets, ref)) error("SECRET_UNDECLARED", path, owner);
      return;
    }
    // References own their diagnostics; shared containers are checked at every use path.
    if (value !== owner && ["node", "group", "tunnel", "endpoint"].includes(kindOf(value) ?? ""))
      return;
    if (scanned.has(value)) return;
    scanned.add(value);
    if (Array.isArray(value)) value.forEach((v, i) => scan(v, `${path}[${i}]`, owner));
    else for (const [k, v] of Object.entries(value)) scan(v, `${path}.${k}`, owner);
    scanned.delete(value);
  }
  profile.proxies.forEach((r) => scan(r, `proxies.${r.id}`, r));
  if (profile.surge) scan(profile.surge, "surge", profile);
  const sources = new Map<string, { signature: string; nativeName: string }>();
  const conflictedUrls = new Set<string>();
  const mapped = new Map<ExternalRuleSet, NativeRuleSet>();
  const usedSets = new Set<RuleSet>();
  const branch =
    profile.target.engine === "sing-box"
      ? "singBox"
      : profile.target.engine === "mihomo"
        ? "mihomo"
        : "surge";
  function lower(condition: Condition, path: string, depth = 0): Match | Condition {
    if (
      profile.target.engine === "surge" &&
      depth >= 10 &&
      ["all", "any", "not"].includes(condition.type)
    ) {
      error("LOGICAL_DEPTH_EXCEEDED", path, condition);
      return { type: "domain", value: "diagnostic.example" };
    }
    if (condition.type === "all" || condition.type === "any")
      return {
        ...condition,
        conditions: condition.conditions.map((c, i) =>
          lower(c, `${path}.conditions[${i}]`, depth + 1),
        ),
      } as Condition;
    if (condition.type === "not")
      return {
        ...condition,
        condition: lower(condition.condition, path + ".condition", depth + 1),
      } as Condition;
    const placeholder: Match = { type: "domain", value: "diagnostic.example" };
    if (profile.target.engine === "surge" && depth > 10) {
      error("LOGICAL_DEPTH_EXCEEDED", path, condition);
      return placeholder;
    }
    if (
      profile.target.engine !== "surge" &&
      ["ruleSet", "ipAsn", "ipCidr6", "macAddress"].includes(condition.type)
    ) {
      error(
        condition.type === "ruleSet" && profile.target.engine === "stash"
          ? "RULESET_UNSUPPORTED"
          : "CONDITION_UNSUPPORTED",
        path,
        condition,
      );
      return placeholder;
    }
    if (condition.type !== "ruleSetSource") return condition;
    const set = condition;
    id(set, path);
    if (profile.target.engine === "stash") {
      error("RULESET_UNSUPPORTED", path, set);
      return placeholder;
    }
    const source = set[branch];
    if (!source) {
      error("RULESET_SOURCE_MISSING", path, set);
      return placeholder;
    }
    const format = "format" in source ? (source.format ?? "rule-set") : "rule-set";
    const signature = JSON.stringify([
      format,
      source.intervalSeconds ?? 86400,
      "behavior" in source ? source.behavior : undefined,
      branch === "singBox" ? Boolean("resolve" in source && source.resolve) : undefined,
    ]);
    const previous = sources.get(source.url);
    if (previous && previous.signature !== signature) {
      conflictedUrls.add(source.url);
      error("RULESET_SOURCE_CONFLICT", path, set);
    }
    const nativeName = previous && branch !== "surge" ? previous.nativeName : set.id;
    if (!previous) sources.set(source.url, { signature, nativeName: set.id });
    if (!usedSets.has(set)) {
      selections.push({ kind: "ruleSet", ruleSet: set.id, branch, nativeName });
      usedSets.add(set);
    }
    if (branch === "surge" && depth && source.intervalSeconds !== undefined)
      error("CONDITION_UNSUPPORTED", path, set);
    const native = {
      type: "nativeRuleSet",
      id: nativeName,
      engine: profile.target.engine,
      format,
      ...source,
      ...(branch === "surge" && depth ? { intervalSeconds: undefined } : {}),
    } as NativeRuleSet;
    mapped.set(set, native);
    return native;
  }
  const rules = profile.routes.map((route, i) => {
    reference(route.to, `routes[${i}].to`, route);
    return { ...route, when: lower(route.when, `routes[${i}].when`) };
  });
  const ipResolves = (noResolve: boolean | undefined): boolean =>
    profile.target.engine === "surge" || profile.target.engine === "sing-box"
      ? noResolve !== true
      : profile.target.engine === "mihomo" || profile.target.engine === "stash"
        ? noResolve === false
        : false;
  const normalizeIpOrCidr = (value: string): string => {
    try {
      if (value.includes("/")) {
        const [network, bits] = ipaddr.parseCIDR(value);
        return `${network.kind()}:${network.toNormalizedString()}/${bits}`;
      }
      const address = ipaddr.parse(value);
      return `${address.kind()}:${address.toNormalizedString()}/${address.kind() === "ipv4" ? 32 : 128}`;
    } catch {
      return value.toLowerCase();
    }
  };
  const domainSuffixChain = (lowerValue: string): string[] => {
    const parts = [lowerValue];
    let dot = lowerValue.indexOf(".");
    while (dot !== -1) {
      parts.push(lowerValue.slice(dot + 1));
      dot = lowerValue.indexOf(".", dot + 1);
    }
    return parts;
  };
  const domains = new Map<string, { index: number; includeSniffed: boolean }[]>();
  const domainSuffixes = new Map<string, { index: number; includeSniffed: boolean }[]>();
  const ipCidrs = new Map<string, { index: number; resolves: boolean }[]>();
  const ipAsns = new Map<number, { index: number; resolves: boolean }[]>();
  const sourceIps = new Map<string, number>();
  const processNames = new Map<string, number>();
  const macAddresses = new Map<string, number>();
  const networks = new Map<string, number>();
  const builtinRuleSets = new Map<string, number>();
  const externalRuleSets = new Map<string, { index: number; native: NativeRuleSet }[]>();
  const ports: { index: number; from: number; to: number }[] = [];
  const sourcePorts: { index: number; from: number; to: number }[] = [];
  const addBucket = <K, V>(map: Map<K, V[]>, bucketKey: K, entry: V) => {
    const list = map.get(bucketKey);
    if (list) list.push(entry);
    else map.set(bucketKey, [entry]);
  };
  const firstShadow = (condition: Condition): number | undefined => {
    if (condition.type === "all" || condition.type === "any" || condition.type === "not")
      return undefined;
    if (
      profile.target.engine !== "surge" &&
      ["ruleSet", "ipAsn", "ipCidr6", "macAddress"].includes(condition.type)
    )
      return undefined;
    switch (condition.type) {
      case "domain":
      case "domainSuffix": {
        const lowerValue = condition.value.toLowerCase();
        const includeSniffed = Boolean(condition.includeSniffed);
        let earliest: number | undefined;
        const checkList = (entries: { index: number; includeSniffed: boolean }[] | undefined) => {
          if (!entries) return;
          for (const entry of entries) {
            if (entry.includeSniffed || !includeSniffed) {
              if (earliest === undefined || entry.index < earliest) earliest = entry.index;
              break;
            }
          }
        };
        if (condition.type === "domain") checkList(domains.get(lowerValue));
        for (const suffix of domainSuffixChain(lowerValue)) checkList(domainSuffixes.get(suffix));
        return earliest;
      }
      case "ipCidr":
      case "ipCidr6": {
        const resolves = ipResolves(condition.noResolve);
        const entries = ipCidrs.get(normalizeIpOrCidr(condition.value));
        return entries?.find((e) => e.resolves || !resolves)?.index;
      }
      case "ipAsn": {
        const resolves = ipResolves(condition.noResolve);
        const entries = ipAsns.get(condition.value);
        return entries?.find((e) => e.resolves || !resolves)?.index;
      }
      case "sourceIp":
        return sourceIps.get(normalizeIpOrCidr(condition.value));
      case "processName":
        return processNames.get(condition.value);
      case "macAddress":
        return macAddresses.get(condition.value.toLowerCase());
      case "port":
      case "sourcePort": {
        const to = condition.to ?? condition.from;
        const list = condition.type === "port" ? ports : sourcePorts;
        return list.find((e) => e.from <= condition.from && to <= e.to)?.index;
      }
      case "network":
        return networks.get(condition.value);
      case "ruleSet":
        return builtinRuleSets.get(condition.id);
      case "ruleSetSource": {
        const native = mapped.get(condition);
        if (!native || conflictedUrls.has(native.url)) return undefined;
        const canonical = sources.get(native.url)?.nativeName ?? native.id;
        const entries = externalRuleSets.get(canonical);
        return entries?.find(({ native: prev }) => {
          if (prev.engine === "surge" && native.engine === "surge") {
            if (!prev.includeSniffed && native.includeSniffed) return false;
            if (prev.noResolve === true && native.noResolve !== true) return false;
            return true;
          }
          if (prev.engine === "sing-box" && native.engine === "sing-box") {
            return Boolean(prev.resolve) || !native.resolve;
          }
          return true;
        })?.index;
      }
    }
  };
  const recordAtom = (condition: Condition, index: number) => {
    if (condition.type === "all" || condition.type === "any" || condition.type === "not") return;
    if (
      profile.target.engine !== "surge" &&
      ["ruleSet", "ipAsn", "ipCidr6", "macAddress"].includes(condition.type)
    )
      return;
    switch (condition.type) {
      case "domain":
        addBucket(domains, condition.value.toLowerCase(), {
          index,
          includeSniffed: Boolean(condition.includeSniffed),
        });
        break;
      case "domainSuffix":
        addBucket(domainSuffixes, condition.value.toLowerCase(), {
          index,
          includeSniffed: Boolean(condition.includeSniffed),
        });
        break;
      case "ipCidr":
      case "ipCidr6":
        addBucket(ipCidrs, normalizeIpOrCidr(condition.value), {
          index,
          resolves: ipResolves(condition.noResolve),
        });
        break;
      case "ipAsn":
        addBucket(ipAsns, condition.value, {
          index,
          resolves: ipResolves(condition.noResolve),
        });
        break;
      case "sourceIp": {
        const normalized = normalizeIpOrCidr(condition.value);
        if (!sourceIps.has(normalized)) sourceIps.set(normalized, index);
        break;
      }
      case "processName":
        if (!processNames.has(condition.value)) processNames.set(condition.value, index);
        break;
      case "macAddress": {
        const lowerValue = condition.value.toLowerCase();
        if (!macAddresses.has(lowerValue)) macAddresses.set(lowerValue, index);
        break;
      }
      case "port":
        ports.push({ index, from: condition.from, to: condition.to ?? condition.from });
        break;
      case "sourcePort":
        sourcePorts.push({ index, from: condition.from, to: condition.to ?? condition.from });
        break;
      case "network":
        if (!networks.has(condition.value)) networks.set(condition.value, index);
        break;
      case "ruleSet":
        if (!builtinRuleSets.has(condition.id)) builtinRuleSets.set(condition.id, index);
        break;
      case "ruleSetSource": {
        const native = mapped.get(condition);
        if (!native || conflictedUrls.has(native.url)) return;
        const canonical = sources.get(native.url)?.nativeName ?? native.id;
        addBucket(externalRuleSets, canonical, { index, native });
        break;
      }
    }
  };
  profile.routes.forEach((route, i) => {
    const prev = firstShadow(route.when);
    if (prev !== undefined)
      warn("SHADOWED_ROUTE", `routes[${i}]`, route, `Route is shadowed by routes[${prev}]`);
    recordAtom(route.when, i);
  });
  reference(profile.fallback, "fallback", profile);
  profile.cases?.forEach((c, i) => reference(c.expect, `cases[${i}].expect`, c));
  return { diagnostics, selections, names, rules, secretRefs, ruleSets: usedSets, mapped };
}
