// @concord-file
// @concord-implements docs/feature/profile/library/README.md
import {
  exactDefinition,
  inspectDefinition,
  ProfileDefinitionError,
} from "../model/definitions.js";
import { created, frozen, requireKind, parsed } from "./data.js";
import { kindOf } from "../model/identity.js";
import { engineOptionsSchema, serverAliasesSchema } from "../model/schema.js";
import { hostSchema, managedSchema, realIpPatternSchema } from "../model/surge-schema.js";
import { dnsRulesSchema } from "../model/dns.js";
import {
  validateSurgeGeneral,
  validateSurgeExtraGeneral,
  type SurgeGeneral,
  type SurgeExtraGeneral,
  type SurgeHost,
} from "../model/surge-schema.js";
import type {
  DeepReadonly,
  Profile,
  ProfileDefinition,
  ProfileDnsRule,
  ProfileProxy,
  ProxyGroupDefinition,
  RouteDefinition,
} from "../model/profile-types.js";
export type * from "../model/profile-types.js";
const fail = (code: string): never => {
  throw new ProfileDefinitionError(code);
};
/** Keep aliases across nodes, groups and destinations; reject accessors before cloning. */
export function snapshotProfile<T>(input: T): DeepReadonly<T> {
  inspectDefinition(input);
  return frozen(input) as DeepReadonly<T>;
}
export function defineProfile<const D extends ProfileDefinition>(input: D): Profile<D>;
export function defineProfile(input: ProfileDefinition | Profile): Profile {
  if (kindOf(input) === "profile") return input as Profile;
  inspectDefinition(input);
  exactDefinition(input, [
    "target",
    "proxies",
    "groups",
    "routes",
    "fallback",
    "surge",
    "singBox",
    "mihomo",
    "dns",
    "realIp",
    "serverAliases",
    "cases",
  ]);
  exactDefinition(input.target, ["engine", "platform", "version"]);
  if (input.surge !== undefined)
    exactDefinition(input.surge, ["managed", "general", "extraGeneral", "hosts", "ipRewrite"]);
  if (input.singBox !== undefined) {
    exactDefinition(input.singBox, [
      "mode",
      "listener",
      "defaultDns",
      "ruleSetDetour",
      "tun",
      "domainMatching",
      "serverAliases",
      "cacheFile",
      "unsupportedUdp",
    ]);
    if (
      input.singBox.mode !== undefined &&
      !["fragment", "standalone"].includes(input.singBox.mode)
    )
      fail("INVALID_PROFILE_DEFINITION");
    if (input.singBox.listener !== undefined)
      exactDefinition(input.singBox.listener, ["port", "resolver"]);
    if (input.singBox.ruleSetDetour !== undefined)
      requireKind(input.singBox.ruleSetDetour, ["node", "group", "tunnel", "endpoint", "builtin"]);
  }
  if (input.mihomo !== undefined) {
    exactDefinition(input.mihomo, ["mode", "listener"]);
    if (input.mihomo.listener) exactDefinition(input.mihomo.listener, ["port", "resolver"]);
  }
  if (
    (input.surge !== undefined && input.target.engine !== "surge") ||
    (input.singBox !== undefined && input.target.engine !== "sing-box") ||
    (input.mihomo !== undefined && input.target.engine !== "mihomo")
  )
    fail("PROFILE_EXTENSION_UNSUPPORTED");
  if (
    ![input.target.engine, input.target.platform, input.target.version].every(
      (v) => typeof v === "string",
    )
  )
    fail("INVALID_FIELD");
  if (input.singBox !== undefined) parsed(engineOptionsSchema, input.singBox);
  if (input.mihomo !== undefined) parsed(engineOptionsSchema, input.mihomo);
  // Inspection above rejects getters/cycles before traversal. Count repeated DAG visits too.
  let remaining = 100000;
  function flatten<T>(fragments: unknown): T[] {
    const result: T[] = [];
    function visit(value: unknown): void {
      if (--remaining < 0) fail("DEFINITION_OUTPUT_BUDGET_EXCEEDED");
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
      } else {
        if (!value || typeof value !== "object") fail("INVALID_PROFILE_DEFINITION");
        result.push(value as T);
      }
    }
    visit(fragments);
    return result;
  }
  const proxies = [...new Set(flatten<DeepReadonly<ProfileProxy>>(input.proxies))];
  for (const proxy of proxies) requireKind(proxy, ["node", "tunnel", "endpoint"]);
  const groups = [...new Set(flatten<DeepReadonly<ProxyGroupDefinition>>(input.groups))];
  for (const group of groups) requireKind(group, ["group"]);
  const routes = flatten<DeepReadonly<RouteDefinition>>(input.routes);
  for (const route of routes) {
    requireKind(route, ["route"]);
    requireKind(route.to, ["node", "group", "tunnel", "endpoint", "builtin"]);
  }
  requireKind(input.fallback, ["node", "group", "tunnel", "endpoint", "builtin"]);
  const cases =
    input.cases === undefined
      ? []
      : flatten<import("../model/routing-types.js").RouteCase>(input.cases);
  if (cases)
    for (const item of cases) {
      exactDefinition(item, ["name", "request", "assume", "expect"]);
      if (typeof item.name !== "string" || !item.name) fail("INVALID_FIELD");
      requireKind(item.expect, ["node", "group", "tunnel", "endpoint", "builtin"]);
    }
  function flattenStrings(fragments: unknown): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    function visit(value: unknown): void {
      if (--remaining < 0) fail("DEFINITION_OUTPUT_BUDGET_EXCEEDED");
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
      } else {
        if (typeof value !== "string" || !realIpPatternSchema.safeParse(value).success)
          throw new ProfileDefinitionError("INVALID_FIELD", ["realIp"]);
        const key = value.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          result.push(value);
          if (result.length > 1000) throw new ProfileDefinitionError("INVALID_FIELD", ["realIp"]);
        }
      }
    }
    visit(fragments);
    return result;
  }
  const realIp = input.realIp === undefined ? [] : flattenStrings(input.realIp);
  let serverAliases: Record<string, string> = {};
  if (input.serverAliases !== undefined) {
    const checked = serverAliasesSchema.safeParse(input.serverAliases);
    if (!checked.success) throw new ProfileDefinitionError("INVALID_FIELD", ["serverAliases"]);
    const entries = Object.entries(checked.data);
    if (entries.length > 1000) throw new ProfileDefinitionError("INVALID_FIELD", ["serverAliases"]);
    const seen = new Set<string>();
    for (const [pattern] of entries) {
      const lower = pattern.toLowerCase();
      if (seen.has(lower)) throw new ProfileDefinitionError("INVALID_FIELD", ["serverAliases"]);
      seen.add(lower);
    }
    serverAliases = checked.data;
  }
  const serverAliasEntries = Object.entries(serverAliases);
  if (
    serverAliasEntries.length &&
    input.singBox?.serverAliases &&
    Object.keys(input.singBox.serverAliases).length
  )
    throw new ProfileDefinitionError("SERVER_ALIASES_CONFLICT", [
      "serverAliases",
      "singBox.serverAliases",
    ]);
  const dns = input.dns === undefined ? [] : flatten<ProfileDnsRule>(input.dns);
  if (dns) {
    const checked = dnsRulesSchema.safeParse(dns);
    if (!checked.success)
      fail(
        checked.error.issues.some((issue) => issue.message === "DNS_RULE_CONFLICT")
          ? "DNS_RULE_CONFLICT"
          : "INVALID_DNS_RULES",
      );
  }
  let surge: Profile["surge"];
  if (input.surge !== undefined) {
    const mergeGeneralFragments = <T extends object>(
      raw: unknown,
      validate: (fragment: unknown) => boolean,
    ): T => {
      const merged = {} as Record<string, unknown>;
      const checked = new Set<object>();
      const costs = new Map<object, number>();
      let validationRemaining = 100000;
      function cost(value: unknown): number {
        if (!value || typeof value !== "object") return 1;
        const cached = costs.get(value);
        if (cached !== undefined) return cached;
        let total = 1;
        for (const item of Object.values(value)) {
          total += cost(item);
          if (total > 100000) fail("DEFINITION_OUTPUT_BUDGET_EXCEEDED");
        }
        costs.set(value, total);
        return total;
      }
      const fragments = Array.isArray(raw) ? raw : [raw];
      for (const fragment of flatten<DeepReadonly<T>>(fragments)) {
        if (!checked.has(fragment)) {
          validationRemaining -= cost(fragment);
          if (validationRemaining < 0) fail("DEFINITION_OUTPUT_BUDGET_EXCEEDED");
          if (!validate(fragment)) fail("INVALID_SURGE_GENERAL");
          checked.add(fragment);
        }
        Object.assign(merged, fragment);
      }
      return merged as T;
    };
    const general =
      input.surge.general === undefined
        ? undefined
        : mergeGeneralFragments<SurgeGeneral>(input.surge.general, validateSurgeGeneral);
    const extraGeneral =
      input.surge.extraGeneral === undefined
        ? undefined
        : mergeGeneralFragments<SurgeExtraGeneral>(
            input.surge.extraGeneral,
            validateSurgeExtraGeneral,
          );
    surge = {
      ...input.surge,
      ...(general === undefined ? {} : { general }),
      ...(extraGeneral === undefined ? {} : { extraGeneral }),
      ...(input.surge.hosts === undefined
        ? {}
        : { hosts: flatten<DeepReadonly<SurgeHost>>(input.surge.hosts) }),
    } as Profile["surge"];
  }
  if (surge?.hosts) for (const host of surge.hosts) parsed(hostSchema, host);
  if (surge?.managed) parsed(managedSchema, surge.managed);
  if (dns.length + serverAliasEntries.length + (surge?.hosts?.length ?? 0) > 2000)
    fail("INVALID_SURGE_HOSTS");
  const dnsPatterns = new Map(dns.map((entry, index) => [entry.pattern.toLowerCase(), index]));
  for (const [pattern] of serverAliasEntries) {
    const dnsIndex = dnsPatterns.get(pattern.toLowerCase());
    if (dnsIndex !== undefined)
      throw new ProfileDefinitionError("DNS_HOSTS_CONFLICT", [
        `dns[${dnsIndex}]`,
        `serverAliases.${pattern}`,
      ]);
  }
  if (surge?.hosts?.length) {
    const aliasPatterns = new Map(
      serverAliasEntries.map(([pattern]) => [pattern.toLowerCase(), pattern]),
    );
    for (const [index, host] of surge.hosts.entries()) {
      if (typeof host?.pattern !== "string") fail("INVALID_SURGE_HOSTS");
      const lower = host.pattern.toLowerCase();
      const dnsIndex = dnsPatterns.get(lower);
      if (dnsIndex !== undefined)
        throw new ProfileDefinitionError("DNS_HOSTS_CONFLICT", [
          `dns[${dnsIndex}]`,
          `surge.hosts[${index}]`,
        ]);
      const aliasKey = aliasPatterns.get(lower);
      if (aliasKey !== undefined)
        throw new ProfileDefinitionError("SERVER_ALIASES_CONFLICT", [
          `serverAliases.${aliasKey}`,
          `surge.hosts[${index}]`,
        ]);
    }
  }
  if (realIp.length && surge?.general?.["always-real-ip"] !== undefined)
    throw new ProfileDefinitionError("REAL_IP_CONFLICT", [
      "realIp",
      "surge.general.always-real-ip",
    ]);
  const {
    dns: _dns,
    realIp: _realIp,
    serverAliases: _serverAliases,
    surge: _surge,
    proxies: _proxies,
    groups: _groups,
    routes: _routes,
    ...rest
  } = input;
  return created(
    {
      ...rest,
      dns,
      realIp,
      serverAliases,
      cases: cases.map((item) => (kindOf(item) === "case" ? item : created(item, "case"))),
      proxies,
      groups,
      routes,
      ...(surge === undefined ? {} : { surge }),
    },
    "profile",
  ) as Profile;
}
