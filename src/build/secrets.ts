// @concord-file
// @concord-implements docs/feature/profile/library/README.md#秘密
import { RenderError } from "../model/errors.js";
import { kindOf } from "../model/identity.js";
import { sourceFor } from "../model/secret-store.js";
import type { Secret } from "../model/types.js";
import type { Secrets, SecretRef } from "../model/profile-types.js";
type SecretFailureDetail = {
  readonly secretName: string;
  readonly secretNames?: readonly string[];
  readonly hint?: string;
};
const failures = new WeakMap<object, SecretFailureDetail>();
export function secretFailure(error: unknown): Partial<SecretFailureDetail> {
  return error && typeof error === "object" ? (failures.get(error) ?? {}) : {};
}
export function collectSecrets(roots: readonly unknown[]): readonly Secret[] {
  const seen = new Set<object>();
  const tokens: Secret[] = [];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (kindOf(value) === "secret") {
      tokens.push(value as Secret);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    for (const item of Object.values(value)) visit(item);
  };
  for (const root of roots) visit(root);
  return tokens;
}
export function preflightSecrets(
  roots: readonly unknown[],
  read: (token: Secret) => string,
  validation: boolean,
): void {
  const tokens = collectSecrets(roots);
  let firstCode: string | undefined;
  const failedNames: string[] = [];
  for (const token of tokens) {
    try {
      read(token);
    } catch (error) {
      if (error instanceof RenderError) {
        if (!firstCode) firstCode = error.code;
        const name = failures.get(error)?.secretName ?? token.name;
        if (!failedNames.includes(name)) failedNames.push(name);
      } else {
        throw error;
      }
    }
  }
  if (firstCode) {
    failedNames.sort();
    const error = new RenderError(firstCode);
    const hint =
      firstCode === "SECRET_MISSING" && !validation
        ? "Set the missing environment variable(s) or run with --validation"
        : undefined;
    failures.set(error, {
      secretName: failedNames[0]!,
      ...(failedNames.length > 1 ? { secretNames: failedNames } : {}),
      ...(hint ? { hint } : {}),
    });
    throw error;
  }
}
export function secretReader(
  secrets: Secrets | undefined,
  validation: boolean,
): (ref: Secret) => string {
  const values = new Map<Secret, string>();
  return (token) => {
    if (values.has(token)) return values.get(token)!;
    const source = sourceFor(secrets, token as SecretRef);
    let code: string | undefined;
    let value: string | undefined;
    if (!source) code = "SECRET_UNDECLARED";
    else if (validation) {
      if (source.validation === undefined) code = "SECRET_VALIDATION_MISSING";
      else value = source.validation;
    } else value = source.value ?? (source.env === undefined ? undefined : process.env[source.env]);
    if (!code && (typeof value !== "string" || !value.length)) code = "SECRET_MISSING";
    if (code) {
      const error = new RenderError(code);
      failures.set(error, { secretName: token.name });
      throw error;
    }
    values.set(token, value!);
    return value!;
  };
}
