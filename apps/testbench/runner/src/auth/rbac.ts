import crypto from "node:crypto";
import { type TestbenchRole, TestbenchRoleSchema } from "@pcr/contracts";
import type { Context } from "hono";
import type { TestbenchRouteDeps } from "../api/shared.ts";
import { formatTraceId, sendErrorJson } from "../api/shared.ts";

export type TestbenchOperation =
  | "ops_read"
  | "failure_claim"
  | "failure_triage"
  | "failure_close_standard"
  | "failure_close_approver"
  | "waiver_request"
  | "waiver_decision"
  | "baseline_write"
  | "recording_write"
  | "review_task_create"
  | "review_score_submit"
  | "threshold_calibrate"
  | "threshold_approve"
  | "reconciliation_import"
  | "budget_override"
  | "sample_pack_generate"
  | "qual_write";

export interface AuthenticatedTestbenchActor {
  readonly actorId: string;
  readonly role: TestbenchRole;
  readonly authMethod: "local_header" | "staging_authenticator" | "staging_signed_token";
}

export interface TestbenchAuthHeaders {
  get(name: string): string | undefined;
}

export type TestbenchAuthenticator = (
  headers: TestbenchAuthHeaders,
  nowEpochMs: number,
) => Promise<AuthenticatedTestbenchActor | null> | AuthenticatedTestbenchActor | null;

const ROLE_ALLOWED_OPS: Readonly<Record<TestbenchRole, ReadonlySet<TestbenchOperation>>> = {
  "tb-viewer": new Set<TestbenchOperation>(["ops_read"]),
  "tb-reviewer": new Set<TestbenchOperation>(["ops_read", "review_score_submit"]),
  "tb-dev": new Set<TestbenchOperation>([
    "ops_read",
    "failure_claim",
    "failure_triage",
    "failure_close_standard",
    "waiver_request",
    "baseline_write",
    "recording_write",
    "review_task_create",
    "reconciliation_import",
    "threshold_calibrate",
    "sample_pack_generate",
    "qual_write",
  ]),
  "tb-approver": new Set<TestbenchOperation>([
    "ops_read",
    "failure_claim",
    "failure_triage",
    "failure_close_standard",
    "failure_close_approver",
    "waiver_request",
    "waiver_decision",
    "baseline_write",
    "recording_write",
    "review_task_create",
    "threshold_calibrate",
    "threshold_approve",
    "reconciliation_import",
    "budget_override",
    "sample_pack_generate",
    "qual_write",
  ]),
};

const STORE_AUTHENTICATORS = new WeakMap<object, TestbenchAuthenticator>();
const STAGING_TOKEN_MAX_TTL_MS = 24 * 60 * 60 * 1000;

export function registerStoreAuthenticator(
  store: object,
  authenticator: TestbenchAuthenticator,
): void {
  STORE_AUTHENTICATORS.set(store, authenticator);
}

export function clearStoreAuthenticator(store: object): void {
  STORE_AUTHENTICATORS.delete(store);
}

export function createSignedStagingToken(params: {
  readonly actorId: string;
  readonly role: TestbenchRole;
  readonly secret: string;
  readonly issuedAtEpochMs: number;
  readonly expiresAtEpochMs: number;
}): string {
  const payloadJson = JSON.stringify({
    actor_id: params.actorId,
    role: params.role,
    iat_ms: params.issuedAtEpochMs,
    exp_ms: params.expiresAtEpochMs,
  });
  const encodedPayload = Buffer.from(payloadJson, "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", params.secret)
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `${encodedPayload}.${sig}`;
}

function timingSafeBase64UrlEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.byteLength !== rightBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

function parseVerifiedTokenPayload(
  encodedPayload: string,
  nowEpochMs: number,
): AuthenticatedTestbenchActor | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const roleParsed = TestbenchRoleSchema.safeParse(rec.role);
  const actorId = typeof rec.actor_id === "string" ? rec.actor_id.trim() : "";
  const iatMs = rec.iat_ms;
  const expMs = rec.exp_ms;
  if (
    !roleParsed.success ||
    actorId.length === 0 ||
    typeof iatMs !== "number" ||
    typeof expMs !== "number" ||
    !Number.isSafeInteger(iatMs) ||
    !Number.isSafeInteger(expMs) ||
    expMs <= nowEpochMs ||
    expMs - iatMs > STAGING_TOKEN_MAX_TTL_MS
  ) {
    return null;
  }
  return {
    actorId,
    role: roleParsed.data,
    authMethod: "staging_signed_token",
  };
}

function extractStagingTokenParts(headers: TestbenchAuthHeaders): readonly [string, string] | null {
  const authHeader = headers.get("authorization") ?? "";
  const tokenHeader = headers.get("x-tb-auth-token") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const token = bearer.length > 0 ? bearer : tokenHeader.trim();
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }
  return [parts[0], parts[1]];
}

export function createHmacStagingAuthenticator(secret: string): TestbenchAuthenticator {
  return (headers, nowEpochMs) => {
    const parts = extractStagingTokenParts(headers);
    if (parts === null) {
      return null;
    }
    const [encodedPayload, sig] = parts;
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(encodedPayload, "utf8")
      .digest("base64url");
    if (!timingSafeBase64UrlEquals(sig, expectedSig)) {
      return null;
    }
    return parseVerifiedTokenPayload(encodedPayload, nowEpochMs);
  };
}

export function isRoleAuthorized(role: TestbenchRole, operation: TestbenchOperation): boolean {
  return ROLE_ALLOWED_OPS[role].has(operation);
}

function resolveLocalActor(c: Context): {
  readonly actor?: AuthenticatedTestbenchActor;
  readonly error?: Response;
} {
  const rawRole = c.req.header("x-tb-role")?.trim() ?? "";
  const roleValue = rawRole.length > 0 ? rawRole : "tb-viewer";
  const parsedRole = TestbenchRoleSchema.safeParse(roleValue);
  if (!parsedRole.success) {
    return {
      error: sendErrorJson(c, 403, "TESTBENCH_RBAC_FORBIDDEN", "Invalid x-tb-role header"),
    };
  }
  const rawActorId = c.req.header("x-tb-actor-id")?.trim() ?? "";
  const actorId = rawActorId.length > 0 ? rawActorId : `local_${parsedRole.data}`;
  return {
    actor: {
      actorId,
      role: parsedRole.data,
      authMethod: "local_header",
    },
  };
}

async function resolveStagingActor(
  c: Context,
  deps: TestbenchRouteDeps,
): Promise<AuthenticatedTestbenchActor | null> {
  const headerAdapter: TestbenchAuthHeaders = {
    get: (name) => c.req.header(name),
  };
  const nowEpochMs = deps.nowMs();

  const optionAuth = (deps.options as { readonly authenticator?: TestbenchAuthenticator })
    .authenticator;
  const boundAuth = optionAuth ?? STORE_AUTHENTICATORS.get(deps.store);
  if (boundAuth !== undefined) {
    return boundAuth(headerAdapter, nowEpochMs);
  }

  const envSecret = process.env.PCR_TESTBENCH_AUTH_SECRET?.trim() ?? "";
  if (envSecret.length >= 16) {
    return createHmacStagingAuthenticator(envSecret)(headerAdapter, nowEpochMs);
  }

  return null;
}

export async function authorizeTestbenchRequest(
  c: Context,
  deps: TestbenchRouteDeps,
  operation: TestbenchOperation,
): Promise<
  | { readonly ok: true; readonly actor: AuthenticatedTestbenchActor }
  | { readonly ok: false; readonly response: Response }
> {
  if (deps.policy.appEnv === "local") {
    const localResult = resolveLocalActor(c);
    if (localResult.error !== undefined || localResult.actor === undefined) {
      return {
        ok: false,
        response:
          localResult.error ??
          sendErrorJson(c, 403, "TESTBENCH_RBAC_FORBIDDEN", "Forbidden testbench role"),
      };
    }
    if (!isRoleAuthorized(localResult.actor.role, operation)) {
      return {
        ok: false,
        response: sendErrorJson(
          c,
          403,
          "TESTBENCH_RBAC_FORBIDDEN",
          `Role ${localResult.actor.role} is not permitted to perform ${operation}`,
        ),
      };
    }
    return { ok: true, actor: localResult.actor };
  }

  const stagingActor = await resolveStagingActor(c, deps);
  if (stagingActor === null) {
    return {
      ok: false,
      response: c.json(
        {
          error_code: "AUTH_UNAUTHENTICATED",
          message: "Staging environment requires verified identity from authenticator",
          trace_id: formatTraceId(),
        },
        401,
      ),
    };
  }
  if (!isRoleAuthorized(stagingActor.role, operation)) {
    return {
      ok: false,
      response: sendErrorJson(
        c,
        403,
        "TESTBENCH_RBAC_FORBIDDEN",
        `Role ${stagingActor.role} is not permitted to perform ${operation}`,
      ),
    };
  }
  return { ok: true, actor: stagingActor };
}
