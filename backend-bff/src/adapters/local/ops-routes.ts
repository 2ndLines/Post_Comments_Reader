import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import type { BffError, BffHttpStatus, RegionCode } from "../../domain/contracts";
import { type RuntimeParams, mergeRuntimeParams } from "../../domain/runtime-params";
import { sha256HexSync } from "../../domain/sha256";
import { RouteSimulationInputSchema, simulateTtsRoutingCosts } from "../../domain/tts-pricing";
import {
  type SecurityGateDeps,
  extractSanitizedTraceId,
  verifySignedGatewayRequest,
} from "../../pipeline/security-gate";
import type {
  StandardLlmGatewayPort,
  TtsProviderPort,
  VerificationDeliveryRouterPort,
} from "../../ports";
import { HttpStandardLlmGateway } from "../cloud/standard-llm-client";
import {
  RegionalVerificationDeliveryRouter,
  type VerificationDeliveryRuntimeConfig,
  resolveVerificationDeliveryConfig,
} from "../cloud/verification-delivery";
import type { DiskBackedDualDomainAudioCache } from "./disk-dual-domain-cache";
import {
  AppleSignInRequestSchema,
  EMAIL_CODE_TTL_SEC,
  EmailCodeChallengeStore,
  GoogleSignInRequestSchema,
  PHONE_CODE_TTL_SEC,
  PhoneCodeChallengeStore,
  SendEmailCodeRequestSchema,
  SendPhoneCodeRequestSchema,
  VerifyEmailCodeRequestSchema,
  VerifyPhoneCodeRequestSchema,
  XSignInRequestSchema,
} from "./ios-auth-store";
import { detectUnitsLanguagesViaLocalService } from "./local-language-detector";
import { inspectMacOsNativeTts } from "./macos-say-tts";
import {
  type OidcAuthRuntimeConfig,
  OidcJwksVerifier,
  exchangeXAuthorizationCode,
  resolveOidcAuthRuntimeConfig,
} from "./oidc-jwks";
import type { PersistentProviderHubStore } from "./persistent-provider-hub";
import type { PersistentQuotaLedger } from "./persistent-quota-ledger";
import {
  type PersistentTestReportStore,
  type TestRunKind,
  TestRunKindSchema,
} from "./persistent-report-store";
import {
  type PersistentRoutingPolicyStore,
  type PersistentTtsVendorStore,
  TTS_VENDOR_CATALOG_PRESETS,
  UpdateRoutingPolicySchema,
} from "./persistent-tts-store";
import {
  BatchSeedUsersRequestSchema,
  LoginUserRequestSchema,
  PatchUserRequestSchema,
  type PersistentUserStore,
  RegisterUserRequestSchema,
} from "./persistent-user-store";
import {
  AddUserPostLinkRequestSchema,
  IngestExtractedPostRequestSchema,
  ParseUserPostRequestSchema,
  type PersistentUserWorkspaceStore,
  UpdateUserWorkspacePolicyRequestSchema,
  UpsertUserPostScriptRequestSchema,
} from "./persistent-user-workspace-store";
import {
  type PersistentVerificationConfigStore,
  TestVerificationSendRequestSchema,
  UpdateVerificationProvidersRequestSchema,
} from "./persistent-verification-store";
import { parseUserPostSource } from "./post-link-parser";
import { registerProviderHubOpsRoutes } from "./provider-hub-ops";
import type { PersistentRecommendedFeedStore } from "./recommended-feed";
import { registerRecommendedFeedOpsRoutes } from "./recommended-feed-ops";
import type { ScriptSynthesisService } from "./script-synthesis";
import {
  type PersistentBillingTransactionStore,
  type StoreKitBillingRuntimeConfig,
  processAppleBillingVerification,
  resolveStoreKitBillingConfig,
} from "./storekit-billing";
import { SuiteExecutionOptionsSchema, type TestingSuiteRunner } from "./testing-suite-runner";

export interface OpsRoutesDeps {
  readonly userStore: PersistentUserStore;
  readonly userWorkspaceStore: PersistentUserWorkspaceStore;
  readonly quotaLedger: PersistentQuotaLedger;
  readonly ttsVendorStore: PersistentTtsVendorStore;
  readonly routingPolicyStore: PersistentRoutingPolicyStore;
  readonly diskAudioCache: DiskBackedDualDomainAudioCache;
  readonly scriptSynthesis: ScriptSynthesisService;
  readonly reportStore: PersistentTestReportStore;
  readonly testingSuiteRunner: TestingSuiteRunner;
  readonly securityDeps: SecurityGateDeps;
  readonly orchestratorUrl: string;
  readonly deployRegion?: RegionCode;
  readonly runtimeParams?: RuntimeParams;
  readonly emailChallengeStore?: EmailCodeChallengeStore;
  readonly phoneChallengeStore?: PhoneCodeChallengeStore;
  readonly oidcConfig?: Partial<OidcAuthRuntimeConfig>;
  readonly verificationDeliveryConfig?: Partial<VerificationDeliveryRuntimeConfig>;
  readonly verificationDeliveryRouter?: VerificationDeliveryRouterPort;
  readonly verificationConfigStore?: PersistentVerificationConfigStore;
  readonly storeKitBillingConfig?: Partial<StoreKitBillingRuntimeConfig>;
  readonly billingTxStore?: PersistentBillingTransactionStore;
  readonly recommendedFeedStore?: PersistentRecommendedFeedStore;
  readonly providerHubStore?: PersistentProviderHubStore;
  readonly llmGateway?: StandardLlmGatewayPort;
  readonly warmupTtsProvider?: TtsProviderPort;
  readonly enableOpsRoutes?: boolean;
  readonly exposeDevVerificationCode?: boolean;
  readonly fetchImpl?: typeof fetch;
}

function isProductionNodeEnv(env: Record<string, string | undefined>): boolean {
  return (env.NODE_ENV?.trim().toLowerCase() ?? "") === "production";
}

export function resolveOpsRoutesEnabledFromEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (isProductionNodeEnv(env)) {
    return false;
  }
  const explicit = env.PCR_ENABLE_OPS_ROUTES?.trim().toLowerCase();
  if (explicit === "0" || explicit === "false") {
    return false;
  }
  if (explicit === "1" || explicit === "true") {
    return true;
  }
  return true;
}

function normalizeHeadersMap(rawHeaders: Headers): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  rawHeaders.forEach((value, key) => {
    map.set(key.toLowerCase(), value);
  });
  return map;
}

function resolveTraceIdOrFallback(c: Context): string {
  const sanitized = extractSanitizedTraceId(c.req.header("X-Trace-ID"));
  return sanitized === "invalid_trace_id"
    ? `trc_${crypto.randomBytes(8).toString("hex")}`
    : sanitized;
}

function respondBffError(c: Context, err: BffError): Response {
  return c.json(
    {
      error_code: err.error_code,
      message: err.message,
      trace_id: err.trace_id,
    },
    err.status,
  );
}

async function parseJsonOrNull(c: Context): Promise<unknown | null> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return null;
  }
}

const BLOCKED_ORCHESTRATOR_PROXY_PATHS = new Set(["vendors/resolve-linked-key"]);

function resolveSafeOrchestratorTargetUrl(
  orchestratorBaseUrl: string,
  reqUrlStr: string,
): string | null {
  const parsedReqUrl = new URL(reqUrlStr, "http://127.0.0.1");
  const prefix = "/v2/ops/orchestrator";
  const rawSuffix = parsedReqUrl.pathname.startsWith(prefix)
    ? parsedReqUrl.pathname.slice(prefix.length).replace(/^\/+|\/+$/g, "")
    : "";
  const decodedSuffix = rawSuffix
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join("/");
  if (
    decodedSuffix.includes("..") ||
    decodedSuffix.includes("\\") ||
    BLOCKED_ORCHESTRATOR_PROXY_PATHS.has(decodedSuffix.toLowerCase())
  ) {
    return null;
  }
  const cleanBase = orchestratorBaseUrl.replace(/\/+$/, "");
  if (rawSuffix === "healthz") {
    return `${cleanBase}/healthz${parsedReqUrl.search}`;
  }
  return `${cleanBase}/internal/v2/${rawSuffix}${parsedReqUrl.search}`;
}

function mapUpstreamStatusToBffStatus(status: number): BffHttpStatus {
  const valid: readonly BffHttpStatus[] = [
    400, 401, 402, 403, 404, 409, 410, 422, 429, 500, 502, 503,
  ];
  return valid.includes(status as BffHttpStatus) ? (status as BffHttpStatus) : 502;
}

async function forwardOrchestratorProxyRequest(
  c: Context,
  orchestratorUrl: string,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const targetUrl = resolveSafeOrchestratorTargetUrl(orchestratorUrl, c.req.url);
  if (!targetUrl) {
    return respondBffError(c, {
      status: 403,
      error_code: "FORBIDDEN_PROXY_PATH",
      message: "Access to internal credential or traversal proxy path is forbidden.",
      trace_id: traceId,
    });
  }
  const method = c.req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const rawBody = hasBody ? await c.req.text() : "";

  const forwardHeaders: Record<string, string> = {
    Accept: c.req.header("Accept") ?? "application/json",
    "X-Trace-ID": traceId,
  };
  const contentType = c.req.header("Content-Type");
  if (contentType) {
    forwardHeaders["Content-Type"] = contentType;
  }

  try {
    const upstreamResp = await fetchImpl(targetUrl, {
      method,
      headers: forwardHeaders,
      ...(hasBody && rawBody.length > 0 ? { body: rawBody } : {}),
    });

    const outHeaders = new Headers();
    const upstreamCt = upstreamResp.headers.get("content-type");
    if (upstreamCt) {
      outHeaders.set("Content-Type", upstreamCt);
    }
    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      headers: outHeaders,
    });
  } catch {
    return respondBffError(c, {
      status: mapUpstreamStatusToBffStatus(503),
      error_code: "ORCHESTRATOR_UNAVAILABLE",
      message: "Backend AI Orchestrator is unreachable.",
      trace_id: traceId,
    });
  }
}

function extractLogoutAccountId(rawBody: unknown): string | null {
  if (typeof rawBody !== "object" || rawBody === null) {
    return null;
  }
  const rec = rawBody as { account_id?: unknown };
  if (typeof rec.account_id !== "string") {
    return null;
  }
  const trimmed = rec.account_id.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function handleLogoutRequest(c: Context): Promise<Response> {
  const body = await parseJsonOrNull(c);
  const accountId = extractLogoutAccountId(body);
  return c.json({ logged_out: true, account_id: accountId }, 200);
}

async function handleDeleteOpsUserRequest(c: Context, deps: OpsRoutesDeps): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const accountId = c.req.param("accountId") ?? "";
  if (accountId === "usr_test_bench") {
    return respondBffError(c, {
      status: 400,
      error_code: "DEFAULT_ACCOUNT_PROTECTED",
      message: "默认预置测试账号受保护，不支持删除。",
      trace_id: traceId,
    });
  }
  const removed = deps.userStore.removeUserRecord(accountId);
  if (!removed) {
    return respondBffError(c, {
      status: 404,
      error_code: "USER_NOT_FOUND",
      message: "未找到对应测试账号。",
      trace_id: traceId,
    });
  }
  await deps.quotaLedger.eraseUserLedger(accountId);
  deps.userWorkspaceStore.deleteAccountWorkspace(accountId);
  return c.json({ deleted: true, account_id: accountId }, 200);
}

function buildRangeAudioResponse(
  bytes: Uint8Array,
  mimeType: string,
  rangeHeader: string | undefined,
): Response {
  const totalBytes = bytes.byteLength;
  const baseHeaders: Record<string, string> = {
    "Content-Type": mimeType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const rangeMatch = rangeHeader ? /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim()) : null;
  if (!rangeMatch) {
    const fullCopy = new ArrayBuffer(totalBytes);
    new Uint8Array(fullCopy).set(bytes);
    return new Response(fullCopy, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(totalBytes) },
    });
  }
  const startBytes = Number.parseInt(rangeMatch[1] ?? "0", 10);
  const rawEndBytes = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : totalBytes - 1;
  const endBytes = Math.min(totalBytes - 1, rawEndBytes);
  if (
    !Number.isFinite(startBytes) ||
    !Number.isFinite(endBytes) ||
    startBytes >= totalBytes ||
    startBytes > endBytes
  ) {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, "Content-Range": `bytes */${totalBytes}` },
    });
  }
  const sliced = bytes.subarray(startBytes, endBytes + 1);
  const partCopy = new ArrayBuffer(sliced.byteLength);
  new Uint8Array(partCopy).set(sliced);
  return new Response(partCopy, {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${startBytes}-${endBytes}/${totalBytes}`,
      "Content-Length": String(sliced.byteLength),
    },
  });
}

async function handleIngestExtractedPostRequest(
  c: Context,
  deps: OpsRoutesDeps,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const accountId = c.req.param("accountId") ?? "";
  const userRec = deps.userStore.getUserRecord(accountId);
  if (!userRec) {
    return respondBffError(c, {
      status: 404,
      error_code: "USER_NOT_FOUND",
      message: "未找到对应测试账号。",
      trace_id: traceId,
    });
  }
  const parsed = IngestExtractedPostRequestSchema.safeParse(await parseJsonOrNull(c));
  if (!parsed.success) {
    return respondBffError(c, {
      status: 400,
      error_code: "INVALID_EXTRACTED_POST_PAYLOAD",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const lid = await detectUnitsLanguagesViaLocalService({
    orchestratorUrl: deps.orchestratorUrl,
    fetchImpl,
    units: parsed.data.units.map((u) => ({
      unit_id: u.unit_id,
      unit_kind: u.unit_kind,
      text: u.clean_text ?? u.raw_text,
    })),
    fallbackLang: "en-US",
  });
  const ingested = deps.userWorkspaceStore.ingestExtractedPost(
    accountId,
    parsed.data,
    "PRIVATE",
    traceId,
    {
      primaryLang: lid.primaryLang,
      unitLanguages: lid.unitLanguages,
    },
  );
  if (!ingested.ok) {
    return respondBffError(c, ingested.error);
  }
  return c.json({ post: ingested.value }, 201);
}

async function handleParseUserPostRequest(
  c: Context,
  deps: OpsRoutesDeps,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const accountId = c.req.param("accountId") ?? "";
  const postId = c.req.param("postId") ?? "";
  const existingPost = deps.userWorkspaceStore.getPost(accountId, postId);
  if (!existingPost) {
    return respondBffError(c, {
      status: 404,
      error_code: "USER_POST_NOT_FOUND",
      message: "未找到对应贴文记录。",
      trace_id: traceId,
    });
  }
  const parsedBody = ParseUserPostRequestSchema.safeParse((await parseJsonOrNull(c)) ?? {});
  if (!parsedBody.success) {
    return respondBffError(c, {
      status: 400,
      error_code: "INVALID_PARSE_POST_PAYLOAD",
      message: parsedBody.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const parseRes = await parseUserPostSource({
    post: existingPost,
    ...(parsedBody.data.raw_content ? { rawContent: parsedBody.data.raw_content } : {}),
    fetchImpl,
    nowMs: Date.now(),
    traceId,
  });
  if (!parseRes.ok) {
    return respondBffError(c, parseRes.error);
  }
  const saved = deps.userWorkspaceStore.saveParsedPost(accountId, postId, parseRes.value);
  return saved
    ? c.json({ post: saved }, 200)
    : respondBffError(c, {
        status: 404,
        error_code: "USER_POST_NOT_FOUND",
        message: "未找到对应贴文记录。",
        trace_id: traceId,
      });
}

function registerUserWorkspaceRoutes(
  app: Hono,
  deps: OpsRoutesDeps,
  fetchImpl: typeof fetch,
): void {
  app.get("/v2/ops/users/workspace-policy", (c) =>
    c.json(deps.userWorkspaceStore.getPolicy(), 200),
  );

  app.put("/v2/ops/users/workspace-policy", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const parsed = UpdateUserWorkspacePolicyRequestSchema.safeParse(await parseJsonOrNull(c));
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_WORKSPACE_POLICY_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const updated = deps.userWorkspaceStore.updatePolicy(parsed.data.retention_hours);
    return c.json(updated, 200);
  });

  app.get("/v2/ops/users/:accountId/workspace", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const allUsers = await deps.userStore.listUsersWithSessions();
    const userView = allUsers.find((u) => u.account_id === accountId);
    if (!userView) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_NOT_FOUND",
        message: "未找到对应测试账号。",
        trace_id: traceId,
      });
    }
    const workspace = deps.userWorkspaceStore.getUserWorkspace(accountId);
    return c.json(
      {
        account_id: accountId,
        retention_hours: workspace.retention_hours,
        user: userView,
        posts: workspace.posts,
      },
      200,
    );
  });

  app.post("/v2/ops/users/:accountId/posts/ingest-extracted", (c) =>
    handleIngestExtractedPostRequest(c, deps, fetchImpl),
  );

  app.post("/v2/ops/users/:accountId/posts", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const userRec = deps.userStore.getUserRecord(accountId);
    if (!userRec) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_NOT_FOUND",
        message: "未找到对应测试账号。",
        trace_id: traceId,
      });
    }
    const parsed = AddUserPostLinkRequestSchema.safeParse(await parseJsonOrNull(c));
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_POST_LINK_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const added = deps.userWorkspaceStore.addPostLink(
      accountId,
      parsed.data,
      userRec.ios_prefs.default_cache_domain,
      traceId,
    );
    if (!added.ok) {
      return respondBffError(c, added.error);
    }
    return c.json({ post: added.value }, 201);
  });

  app.put("/v2/ops/users/:accountId/posts/:postId/script", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const postId = c.req.param("postId") ?? "";
    const userRec = deps.userStore.getUserRecord(accountId);
    if (!userRec) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_NOT_FOUND",
        message: "未找到对应测试账号。",
        trace_id: traceId,
      });
    }
    const parsed = UpsertUserPostScriptRequestSchema.safeParse(await parseJsonOrNull(c));
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_USER_SCRIPT_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const saved = deps.userWorkspaceStore.upsertPostScript(
      accountId,
      postId,
      parsed.data,
      userRec.ios_prefs.default_cache_domain,
    );
    return c.json({ post: saved }, 200);
  });

  app.post("/v2/ops/users/:accountId/posts/:postId/parse", (c) =>
    handleParseUserPostRequest(c, deps, fetchImpl),
  );

  app.delete("/v2/ops/users/:accountId/posts/:postId/parsed", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const postId = c.req.param("postId") ?? "";
    const cleared = deps.userWorkspaceStore.clearParsedPost(accountId, postId);
    if (!cleared) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_POST_NOT_FOUND",
        message: "未找到对应贴文记录。",
        trace_id: traceId,
      });
    }
    return c.json({ post: cleared }, 200);
  });

  app.delete("/v2/ops/users/:accountId/posts/:postId", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const postId = c.req.param("postId") ?? "";
    const deleted = deps.userWorkspaceStore.deletePost(accountId, postId);
    if (!deleted) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_POST_NOT_FOUND",
        message: "未找到对应贴文记录。",
        trace_id: traceId,
      });
    }
    return c.json({ deleted: true, post_id: postId }, 200);
  });

  app.get("/v2/ops/users/:accountId/audio/:audioFileKey", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId") ?? "";
    const audioFileKey = c.req.param("audioFileKey") ?? "";
    const slice = deps.userWorkspaceStore.readAudioSliceBytes(accountId, audioFileKey);
    if (!slice) {
      return respondBffError(c, {
        status: 404,
        error_code: "USER_AUDIO_SLICE_NOT_FOUND",
        message: "未找到对应合成语音文件。",
        trace_id: traceId,
      });
    }
    return buildRangeAudioResponse(slice.bytes, slice.mimeType, c.req.header("Range"));
  });
}

function shouldExposeDevVerificationCode(deps: OpsRoutesDeps): boolean {
  if (isProductionNodeEnv(process.env)) {
    return false;
  }
  if (deps.exposeDevVerificationCode !== undefined) {
    return deps.exposeDevVerificationCode;
  }
  const raw = process.env.PCR_DEV_EXPOSE_EMAIL_CODE?.trim().toLowerCase();
  return raw !== "0" && raw !== "false";
}

function resolveActiveDeliveryRouter(
  deps: OpsRoutesDeps,
  fallbackRouter: VerificationDeliveryRouterPort,
  fetchImpl: typeof fetch,
): VerificationDeliveryRouterPort {
  if (deps.verificationDeliveryRouter) {
    return deps.verificationDeliveryRouter;
  }
  if (deps.verificationConfigStore) {
    return deps.verificationConfigStore.buildRouter(fetchImpl, deps.securityDeps.nowEpochMs);
  }
  return fallbackRouter;
}

function resolveAllowGlobalSms(
  deps: OpsRoutesDeps,
  fallbackConfig: VerificationDeliveryRuntimeConfig,
): boolean {
  if (deps.verificationConfigStore) {
    return deps.verificationConfigStore.getEffectiveRuntimeConfig().allowGlobalSms;
  }
  return fallbackConfig.allowGlobalSms;
}

async function handleSendEmailCodeRequest(
  c: Context,
  deps: OpsRoutesDeps,
  emailStore: EmailCodeChallengeStore,
  fallbackRouter: VerificationDeliveryRouterPort,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = SendEmailCodeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return respondBffError(c, {
      status: 400,
      error_code: "INVALID_EMAIL",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const regionCode = parsed.data.home_region ?? deps.deployRegion ?? "Global-Region";
  const issued = emailStore.issueForDelivery({
    email: parsed.data.email,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!issued.ok) {
    return respondBffError(c, issued.error);
  }
  const activeRouter = resolveActiveDeliveryRouter(deps, fallbackRouter, fetchImpl);
  const dispatched = await activeRouter.dispatch({
    channel: "email",
    regionCode,
    destination: issued.value.destination,
    code: issued.value.code,
    ttlSec: EMAIL_CODE_TTL_SEC,
    ...(parsed.data.locale !== undefined ? { locale: parsed.data.locale } : {}),
    traceId,
  });
  if (!dispatched.ok) {
    emailStore.rollbackChallenge(issued.value.destination, issued.value.outcome.issued_at_epoch_ms);
    return respondBffError(c, dispatched.error);
  }
  const showCode = shouldExposeDevVerificationCode(deps) && dispatched.value.isDryRunMock;
  return c.json(
    {
      ...issued.value.outcome,
      ...(showCode ? { dev_preview_code: issued.value.code } : {}),
    },
    200,
  );
}

async function handleSendPhoneCodeRequest(
  c: Context,
  deps: OpsRoutesDeps,
  phoneStore: PhoneCodeChallengeStore,
  fallbackRouter: VerificationDeliveryRouterPort,
  deliveryConfig: VerificationDeliveryRuntimeConfig,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = SendPhoneCodeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return respondBffError(c, {
      status: 400,
      error_code: "INVALID_PHONE",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const regionCode = parsed.data.home_region ?? deps.deployRegion ?? "Global-Region";
  if (regionCode === "Global-Region" && !resolveAllowGlobalSms(deps, deliveryConfig)) {
    return respondBffError(c, {
      status: 403,
      error_code: "PROVIDER_UNAVAILABLE_IN_REGION",
      message: "Phone code sign-in is not enabled in Global-Region.",
      trace_id: traceId,
    });
  }
  const issued = phoneStore.issueForDelivery({
    phone: parsed.data.phone,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!issued.ok) {
    return respondBffError(c, issued.error);
  }
  const activeRouter = resolveActiveDeliveryRouter(deps, fallbackRouter, fetchImpl);
  const dispatched = await activeRouter.dispatch({
    channel: "sms",
    regionCode,
    destination: issued.value.destination,
    code: issued.value.code,
    ttlSec: PHONE_CODE_TTL_SEC,
    ...(parsed.data.locale !== undefined ? { locale: parsed.data.locale } : {}),
    traceId,
  });
  if (!dispatched.ok) {
    phoneStore.rollbackChallenge(issued.value.destination, issued.value.outcome.issued_at_epoch_ms);
    return respondBffError(c, dispatched.error);
  }
  const showCode = shouldExposeDevVerificationCode(deps) && dispatched.value.isDryRunMock;
  return c.json(
    {
      ...issued.value.outcome,
      ...(showCode ? { dev_preview_code: issued.value.code } : {}),
    },
    200,
  );
}

async function handleVerifyPhoneCodeRequest(
  c: Context,
  deps: OpsRoutesDeps,
  phoneStore: PhoneCodeChallengeStore,
  deliveryConfig: VerificationDeliveryRuntimeConfig,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = VerifyPhoneCodeRequestSchema.safeParse(body);
  if (!parsed.success) {
    const phoneFailed = parsed.error.issues.some((issue) => issue.path[0] === "phone");
    return respondBffError(c, {
      status: 400,
      error_code: phoneFailed ? "INVALID_PHONE" : "INVALID_PHONE_CODE",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const regionCode = parsed.data.home_region ?? deps.deployRegion ?? "Global-Region";
  if (regionCode === "Global-Region" && !resolveAllowGlobalSms(deps, deliveryConfig)) {
    return respondBffError(c, {
      status: 403,
      error_code: "PROVIDER_UNAVAILABLE_IN_REGION",
      message: "Phone code sign-in is not enabled in Global-Region.",
      trace_id: traceId,
    });
  }
  const verified = phoneStore.verifyAndConsume({
    phone: parsed.data.phone,
    code: parsed.data.code,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!verified.ok) {
    return respondBffError(c, verified.error);
  }
  const phoneSubHash = sha256HexSync(`phone:${verified.value.phone}`);
  const outcome = await deps.userStore.loginOrRegisterByExternalIdentity(
    {
      provider: "phone",
      providerSubHash: phoneSubHash,
      emailVerified: false,
      homeRegion: regionCode,
    },
    traceId,
  );
  if (!outcome.ok) {
    return respondBffError(c, outcome.error);
  }
  return c.json(outcome.value, 200);
}

async function handleVerifyEmailCodeRequest(
  c: Context,
  deps: OpsRoutesDeps,
  emailStore: EmailCodeChallengeStore,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = VerifyEmailCodeRequestSchema.safeParse(body);
  if (!parsed.success) {
    const emailFailed = parsed.error.issues.some((issue) => issue.path[0] === "email");
    return respondBffError(c, {
      status: 400,
      error_code: emailFailed ? "INVALID_EMAIL" : "INVALID_EMAIL_CODE",
      message: parsed.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }
  const verified = emailStore.verifyAndConsume({
    email: parsed.data.email,
    code: parsed.data.code,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!verified.ok) {
    return respondBffError(c, verified.error);
  }
  const authOutcome = await deps.userStore.loginOrRegisterByVerifiedEmail({
    email: verified.value.email,
    ...(parsed.data.home_region !== undefined ? { homeRegion: parsed.data.home_region } : {}),
  });
  return c.json(authOutcome, 200);
}

async function handleAppleSignInRequest(
  c: Context,
  deps: OpsRoutesDeps,
  oidcVerifier: OidcJwksVerifier,
  oidcConfig: OidcAuthRuntimeConfig,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = AppleSignInRequestSchema.safeParse(body);
  if (!parsed.success) {
    return respondBffError(c, {
      status: 401,
      error_code: "AUTH_REJECTED",
      message: "Invalid Apple sign-in credential payload.",
      trace_id: traceId,
    });
  }
  const identityRes = await oidcVerifier.verifyIdToken({
    provider: "apple",
    rawToken: parsed.data.identity_token,
    expectedIssuers: ["https://appleid.apple.com"],
    expectedAudiences: oidcConfig.appleAudiences,
    ...(parsed.data.nonce !== undefined ? { expectedNonce: parsed.data.nonce } : {}),
    jwksUrl: oidcConfig.appleJwksUrl,
    enforceSignature: oidcConfig.enforceOidcSignature,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!identityRes.ok) {
    return respondBffError(c, identityRes.error);
  }
  const displayName = parsed.data.display_name ?? identityRes.value.displayName;
  const authOutcome = await deps.userStore.loginOrRegisterByExternalIdentity(
    {
      provider: "apple",
      providerSubHash: identityRes.value.providerSubHash,
      ...(identityRes.value.email !== undefined ? { email: identityRes.value.email } : {}),
      emailVerified: identityRes.value.emailVerified,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(parsed.data.home_region !== undefined ? { homeRegion: parsed.data.home_region } : {}),
    },
    traceId,
  );
  if (!authOutcome.ok) {
    return respondBffError(c, authOutcome.error);
  }
  return c.json(authOutcome.value, 200);
}

async function handleGoogleSignInRequest(
  c: Context,
  deps: OpsRoutesDeps,
  oidcVerifier: OidcJwksVerifier,
  oidcConfig: OidcAuthRuntimeConfig,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = GoogleSignInRequestSchema.safeParse(body);
  if (!parsed.success) {
    return respondBffError(c, {
      status: 401,
      error_code: "AUTH_REJECTED",
      message: "Invalid Google sign-in credential payload.",
      trace_id: traceId,
    });
  }
  if (parsed.data.home_region === "CN-Region") {
    return respondBffError(c, {
      status: 403,
      error_code: "PROVIDER_UNAVAILABLE_IN_REGION",
      message: "Google sign-in is only supported in Global-Region.",
      trace_id: traceId,
    });
  }
  const identityRes = await oidcVerifier.verifyIdToken({
    provider: "google",
    rawToken: parsed.data.id_token,
    expectedIssuers: ["https://accounts.google.com", "accounts.google.com"],
    expectedAudiences: oidcConfig.googleAudiences,
    ...(parsed.data.nonce !== undefined ? { expectedNonce: parsed.data.nonce } : {}),
    jwksUrl: oidcConfig.googleJwksUrl,
    enforceSignature: oidcConfig.enforceOidcSignature,
    nowEpochMs: deps.securityDeps.nowEpochMs(),
    traceId,
  });
  if (!identityRes.ok) {
    return respondBffError(c, identityRes.error);
  }
  const displayName = parsed.data.display_name ?? identityRes.value.displayName;
  const authOutcome = await deps.userStore.loginOrRegisterByExternalIdentity(
    {
      provider: "google",
      providerSubHash: identityRes.value.providerSubHash,
      ...(identityRes.value.email !== undefined ? { email: identityRes.value.email } : {}),
      emailVerified: identityRes.value.emailVerified,
      ...(displayName !== undefined ? { displayName } : {}),
      homeRegion: "Global-Region",
    },
    traceId,
  );
  if (!authOutcome.ok) {
    return respondBffError(c, authOutcome.error);
  }
  return c.json(authOutcome.value, 200);
}

async function handleXSignInRequest(
  c: Context,
  deps: OpsRoutesDeps,
  oidcConfig: OidcAuthRuntimeConfig,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const traceId = resolveTraceIdOrFallback(c);
  const body = await parseJsonOrNull(c);
  const parsed = XSignInRequestSchema.safeParse(body);
  if (!parsed.success) {
    return respondBffError(c, {
      status: 401,
      error_code: "AUTH_REJECTED",
      message: "Invalid X OAuth sign-in payload.",
      trace_id: traceId,
    });
  }
  if (parsed.data.home_region === "CN-Region") {
    return respondBffError(c, {
      status: 403,
      error_code: "PROVIDER_UNAVAILABLE_IN_REGION",
      message: "X sign-in is only supported in Global-Region.",
      trace_id: traceId,
    });
  }
  const identityRes = await exchangeXAuthorizationCode({
    authorizationCode: parsed.data.authorization_code,
    codeVerifier: parsed.data.code_verifier,
    redirectUri: parsed.data.redirect_uri,
    clientId: oidcConfig.xClientId,
    ...(oidcConfig.xClientSecret !== undefined ? { clientSecret: oidcConfig.xClientSecret } : {}),
    tokenUrl: oidcConfig.xTokenUrl,
    userInfoUrl: oidcConfig.xUserInfoUrl,
    fetchImpl,
    traceId,
  });
  if (!identityRes.ok) {
    return respondBffError(c, identityRes.error);
  }
  const displayName = parsed.data.display_name ?? identityRes.value.displayName;
  const authOutcome = await deps.userStore.loginOrRegisterByExternalIdentity(
    {
      provider: "x",
      providerSubHash: identityRes.value.providerSubHash,
      emailVerified: false,
      ...(displayName !== undefined ? { displayName } : {}),
      homeRegion: "Global-Region",
    },
    traceId,
  );
  if (!authOutcome.ok) {
    return respondBffError(c, authOutcome.error);
  }
  return c.json(authOutcome.value, 200);
}

function registerAuthAndUserRoutes(
  app: Hono,
  deps: OpsRoutesDeps,
  authCtx: {
    readonly emailStore: EmailCodeChallengeStore;
    readonly phoneStore: PhoneCodeChallengeStore;
    readonly deliveryRouter: VerificationDeliveryRouterPort;
    readonly deliveryConfig: VerificationDeliveryRuntimeConfig;
    readonly oidcVerifier: OidcJwksVerifier;
    readonly oidcConfig: OidcAuthRuntimeConfig;
    readonly fetchImpl: typeof fetch;
  },
): void {
  app.post("/v2/auth/register", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = await parseJsonOrNull(c);
    const parsed = RegisterUserRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_REGISTER_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const res = await deps.userStore.registerUser(parsed.data, traceId);
    if (!res.ok) {
      return respondBffError(c, res.error);
    }
    return c.json(res.value, 201);
  });

  app.post("/v2/auth/login", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = await parseJsonOrNull(c);
    const parsed = LoginUserRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_LOGIN_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const res = await deps.userStore.loginUser(parsed.data, traceId);
    if (!res.ok) {
      return respondBffError(c, res.error);
    }
    return c.json(res.value, 200);
  });

  app.post("/v2/auth/email-code/send", (c) =>
    handleSendEmailCodeRequest(
      c,
      deps,
      authCtx.emailStore,
      authCtx.deliveryRouter,
      authCtx.fetchImpl,
    ),
  );
  app.post("/v2/auth/email-code/verify", (c) =>
    handleVerifyEmailCodeRequest(c, deps, authCtx.emailStore),
  );
  app.post("/v2/auth/phone-code/send", (c) =>
    handleSendPhoneCodeRequest(
      c,
      deps,
      authCtx.phoneStore,
      authCtx.deliveryRouter,
      authCtx.deliveryConfig,
      authCtx.fetchImpl,
    ),
  );
  app.post("/v2/auth/phone-code/verify", (c) =>
    handleVerifyPhoneCodeRequest(c, deps, authCtx.phoneStore, authCtx.deliveryConfig),
  );
  app.post("/v2/auth/apple", (c) =>
    handleAppleSignInRequest(c, deps, authCtx.oidcVerifier, authCtx.oidcConfig),
  );
  app.post("/v2/auth/google", (c) =>
    handleGoogleSignInRequest(c, deps, authCtx.oidcVerifier, authCtx.oidcConfig),
  );
  app.post("/v2/auth/x", (c) =>
    handleXSignInRequest(c, deps, authCtx.oidcConfig, authCtx.fetchImpl),
  );

  app.post("/v2/auth/logout", (c) => handleLogoutRequest(c));
}

function registerVerificationAndUserOpsRoutes(
  app: Hono,
  deps: OpsRoutesDeps,
  authCtx: {
    readonly deliveryRouter: VerificationDeliveryRouterPort;
    readonly fetchImpl: typeof fetch;
  },
): void {
  app.get("/v2/ops/verification/providers", (c) => {
    if (deps.verificationConfigStore) {
      return c.json(deps.verificationConfigStore.getOpsView(authCtx.fetchImpl), 200);
    }
    return c.json({ providers: authCtx.deliveryRouter.getActiveProvidersSnapshot() }, 200);
  });

  app.put("/v2/ops/verification/providers", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    if (!deps.verificationConfigStore) {
      return respondBffError(c, {
        status: 503,
        error_code: "VERIFICATION_CONFIG_STORE_UNAVAILABLE",
        message: "Persistent verification config store is not mounted.",
        trace_id: traceId,
      });
    }
    const body = await parseJsonOrNull(c);
    const parsed = UpdateVerificationProvidersRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_VERIFICATION_CONFIG_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const updated = deps.verificationConfigStore.applyUpdate(parsed.data);
    return c.json(updated, 200);
  });

  app.post("/v2/ops/verification/test-send", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = await parseJsonOrNull(c);
    const parsed = TestVerificationSendRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_TEST_SEND_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const startedMs = Date.now();
    const router =
      deps.verificationConfigStore && !deps.verificationDeliveryRouter
        ? deps.verificationConfigStore.buildRouter(
            authCtx.fetchImpl,
            deps.securityDeps.nowEpochMs,
            parsed.data.draft_resend,
          )
        : resolveActiveDeliveryRouter(deps, authCtx.deliveryRouter, authCtx.fetchImpl);
    const testCode = String(crypto.randomInt(100_000, 1_000_000));
    const dispatched = await router.dispatch({
      channel: parsed.data.channel,
      regionCode: parsed.data.region_code,
      destination: parsed.data.destination,
      code: testCode,
      ttlSec: EMAIL_CODE_TTL_SEC,
      ...(parsed.data.locale !== undefined ? { locale: parsed.data.locale } : {}),
      traceId,
    });
    if (!dispatched.ok) {
      return respondBffError(c, dispatched.error);
    }
    return c.json(
      {
        sent: true,
        provider_id: dispatched.value.providerId,
        channel: dispatched.value.channel,
        region_code: dispatched.value.regionCode,
        message_id: dispatched.value.messageId,
        is_dry_run_mock: dispatched.value.isDryRunMock,
        latency_ms: Math.max(0, Date.now() - startedMs),
      },
      200,
    );
  });

  app.post("/v2/ops/users/batch-seed", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = (await parseJsonOrNull(c)) ?? {};
    const parsed = BatchSeedUsersRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_BATCH_SEED_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const seeded = await deps.userStore.batchSeedUsers(parsed.data, traceId);
    return c.json(seeded, 201);
  });

  app.get("/v2/ops/users", async (c) => {
    const users = await deps.userStore.listUsersWithSessions();
    return c.json({ users }, 200);
  });

  app.patch("/v2/ops/users/:accountId", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const accountId = c.req.param("accountId");
    const body = await parseJsonOrNull(c);
    const parsed = PatchUserRequestSchema.safeParse(body);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_USER_PATCH_PAYLOAD",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const updated = await deps.userStore.updateUser(accountId, parsed.data, traceId);
    if (!updated.ok) {
      return respondBffError(c, updated.error);
    }
    return c.json(updated.value, 200);
  });

  app.delete("/v2/ops/users/:accountId", (c) => handleDeleteOpsUserRequest(c, deps));
}

function registerTtsVendorAndScriptRoutes(app: Hono, deps: OpsRoutesDeps): void {
  app.get("/v2/ops/catalog/tts-vendors", async (c) => {
    const macosNative = await inspectMacOsNativeTts();
    return c.json({ presets: TTS_VENDOR_CATALOG_PRESETS, macos_native: macosNative }, 200);
  });

  app.get("/v2/ops/vendors/tts", async (c) => {
    const macosNative = await inspectMacOsNativeTts();
    return c.json(
      {
        vendors: deps.ttsVendorStore.listPublicViews(),
        macos_native: macosNative,
        public_cache_stats: deps.diskAudioCache.getPublicCacheStats(),
      },
      200,
    );
  });

  app.post("/v2/ops/vendors/tts", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = await parseJsonOrNull(c);
    const upserted = await deps.ttsVendorStore.upsertVendor(body, traceId);
    if (!upserted.ok) {
      return respondBffError(c, upserted.error);
    }
    return c.json({ vendor: upserted.value }, 200);
  });

  app.delete("/v2/ops/vendors/tts/:vendorId", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const vendorId = c.req.param("vendorId");
    const deleted = deps.ttsVendorStore.deleteVendor(vendorId);
    if (!deleted) {
      return respondBffError(c, {
        status: 404,
        error_code: "TTS_VENDOR_NOT_FOUND",
        message: `TTS vendor ${vendorId} not found.`,
        trace_id: traceId,
      });
    }
    return c.json({ deleted: true, vendor_id: vendorId }, 200);
  });

  app.post("/v2/ops/vendors/tts/audition", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const body = (await parseJsonOrNull(c)) ?? {};
    const outcome = await deps.scriptSynthesis.handleAudition(body, traceId);
    if (!outcome.ok) {
      return respondBffError(c, outcome.error);
    }
    return c.json(outcome.value, 200);
  });

  app.post("/v2/ops/tts/synthesize-script", async (c) => {
    const rawBodyText = await c.req.text();
    const headers = normalizeHeadersMap(c.req.raw.headers);
    const verified = await verifySignedGatewayRequest(deps.securityDeps, {
      method: "POST",
      path: "/v2/ops/tts/synthesize-script",
      headers,
      rawBodyText,
    });
    if (!verified.ok) {
      return respondBffError(c, verified.error);
    }
    const outcome = await deps.scriptSynthesis.handleSynthesizeScript(verified.value, rawBodyText);
    if (!outcome.ok) {
      return respondBffError(c, outcome.error);
    }
    return c.json(outcome.value, 200);
  });
}

function unwrapRoutingPatchInput(rawBody: unknown): unknown {
  if (typeof rawBody !== "object" || rawBody === null) {
    return {};
  }
  const rec = rawBody as { config?: unknown; policy?: unknown };
  return rec.config ?? rec.policy ?? rawBody;
}

function registerRoutingAndCacheOpsRoutes(app: Hono, deps: OpsRoutesDeps): void {
  app.get("/v2/ops/routing/config", (c) => {
    const policy = deps.routingPolicyStore.getPolicy();
    return c.json(
      {
        ...policy,
        public_whitelist_domains: policy.public_domain_whitelist,
        config: policy,
        policy,
      },
      200,
    );
  });

  app.put("/v2/ops/routing/config", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const rawBody = await parseJsonOrNull(c);
    const parsed = UpdateRoutingPolicySchema.safeParse(unwrapRoutingPatchInput(rawBody));
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_ROUTING_CONFIG",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const updated = deps.routingPolicyStore.updatePolicy(parsed.data);
    return c.json(
      {
        ...updated,
        public_whitelist_domains: updated.public_domain_whitelist,
        config: updated,
        policy: updated,
      },
      200,
    );
  });

  app.post("/v2/ops/routing/simulate", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const rawBody = (await parseJsonOrNull(c)) ?? {};
    const parsed = RouteSimulationInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_ROUTING_SIMULATION",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const input = parsed.data;
    const macStatus = await inspectMacOsNativeTts();
    const charCount = input.char_count ?? input.total_chars ?? 1800;
    const sliceCount = input.slice_count ?? 12;
    const estDurationMs =
      input.estimated_duration_sec !== undefined
        ? Math.round(input.estimated_duration_sec * 1000)
        : undefined;

    const result = simulateTtsRoutingCosts({
      regionCode: input.region_code ?? "Global-Region",
      subscriptionTier: input.subscription_tier ?? "PRO",
      charCount,
      sliceCount,
      ...(estDurationMs !== undefined ? { estimatedDurationMs: estDurationMs } : {}),
      expectedCacheHitRatePct: input.expected_cache_hit_rate_pct ?? 50,
      policy: deps.routingPolicyStore.getPolicy(),
      macosAvailable: macStatus.available,
      vendors: deps.ttsVendorStore.listSimCandidates(),
    });
    return c.json(result, 200);
  });

  app.get("/v2/ops/cache/public", (c) =>
    c.json({ public_cache_stats: deps.diskAudioCache.getPublicCacheStats() }, 200),
  );

  app.delete("/v2/ops/cache/public", (c) => c.json(deps.diskAudioCache.clearPublicCache(), 200));
}

async function fetchConfiguredLlmVendorIds(
  orchestratorBaseUrl: string,
  fetchImpl: typeof fetch,
): Promise<ReadonlySet<string> | undefined> {
  const cleanBase = orchestratorBaseUrl.replace(/\/+$/, "");
  try {
    const resp = await fetchImpl(`${cleanBase}/internal/v2/vendors/llm`, {
      signal: AbortSignal.timeout(1_200),
    });
    if (!resp.ok) {
      return undefined;
    }
    const payload = (await resp.json()) as { vendors?: Array<{ id?: unknown }> };
    if (!Array.isArray(payload.vendors)) {
      return undefined;
    }
    const ids = new Set<string>();
    for (const item of payload.vendors) {
      if (typeof item?.id === "string" && item.id.trim().length > 0) {
        ids.add(item.id.trim());
      }
    }
    return ids;
  } catch {
    return undefined;
  }
}

function parseOptionalPositiveInt(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseOptionalNonEmptyText(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseReportListQuery(
  kindRaw: string | undefined,
  limitRaw: string | undefined,
  actorAccountIdRaw: string | undefined,
  traceId: string,
):
  | {
      readonly ok: true;
      readonly kind?: TestRunKind;
      readonly limit?: number;
      readonly actorAccountId?: string;
    }
  | { readonly ok: false; readonly error: BffError } {
  let kind: TestRunKind | undefined;
  const trimmedKind = parseOptionalNonEmptyText(kindRaw);
  if (trimmedKind && trimmedKind !== "ALL") {
    const parsedKind = TestRunKindSchema.safeParse(trimmedKind);
    if (!parsedKind.success) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_REPORT_KIND_FILTER",
          message: `Unsupported report run kind filter '${trimmedKind}'.`,
          trace_id: traceId,
        },
      };
    }
    kind = parsedKind.data;
  }

  const limit = parseOptionalPositiveInt(limitRaw);
  const actorAccountId = parseOptionalNonEmptyText(actorAccountIdRaw);
  return {
    ok: true,
    ...(kind !== undefined ? { kind } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(actorAccountId !== undefined ? { actorAccountId } : {}),
  };
}

function registerReportCrudRoutes(app: Hono, deps: OpsRoutesDeps, fetchImpl: typeof fetch): void {
  app.get("/v2/ops/reports/runs", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const query = parseReportListQuery(
      c.req.query("kind"),
      c.req.query("limit"),
      c.req.query("actor_account_id"),
      traceId,
    );
    if (!query.ok) {
      return respondBffError(c, query.error);
    }
    const runs = deps.reportStore.listRuns({
      ...(query.kind !== undefined ? { kind: query.kind } : {}),
      ...(query.actorAccountId !== undefined ? { actorAccountId: query.actorAccountId } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
    });
    return c.json({ runs }, 200);
  });

  app.post("/v2/ops/reports/runs", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const rawBody = await parseJsonOrNull(c);
    const created = deps.reportStore.createRun(rawBody, traceId);
    if (!created.ok) {
      return respondBffError(c, created.error);
    }
    return c.json({ run: created.value }, 201);
  });

  app.delete("/v2/ops/reports/runs/:runId", (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const runId = c.req.param("runId");
    const deleted = deps.reportStore.deleteRun(runId);
    if (!deleted) {
      return respondBffError(c, {
        status: 404,
        error_code: "REPORT_RUN_NOT_FOUND",
        message: `Test report run '${runId}' not found.`,
        trace_id: traceId,
      });
    }
    return c.json({ deleted: true, run_id: runId }, 200);
  });

  app.delete("/v2/ops/reports/runs", (c) => {
    const actorRaw = c.req.query("actor_account_id")?.trim() ?? "";
    const result =
      actorRaw.length > 0
        ? deps.reportStore.clearRuns({ actorAccountId: actorRaw })
        : deps.reportStore.clearRuns();
    return c.json(result, 200);
  });

  app.get("/v2/ops/reports/dashboard", async (c) => {
    const ttsVendorIds = new Set(deps.ttsVendorStore.listPublicViews().map((v) => v.id));
    const llmVendorIds = await fetchConfiguredLlmVendorIds(deps.orchestratorUrl, fetchImpl);
    const summary = deps.reportStore.buildDashboardSummary({
      publicCacheStats: deps.diskAudioCache.getPublicCacheStats(),
      registeredUsersCount: deps.userStore.countRegisteredUsers(),
      usdToCnyRate: deps.routingPolicyStore.getPolicy().usd_to_cny_rate,
      allowedVendors: {
        ttsVendorIds,
        ...(llmVendorIds ? { llmVendorIds } : {}),
      },
    });
    return c.json(summary, 200);
  });
}

function registerTestingSuiteRoutes(app: Hono, deps: OpsRoutesDeps): void {
  app.post("/v2/ops/testing/redlines-run", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const rawBody = (await parseJsonOrNull(c)) ?? {};
    const parsed = SuiteExecutionOptionsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_TESTING_OPTIONS",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const result = await deps.testingSuiteRunner.runSecurityRedlines(parsed.data);
    return c.json(result, 200);
  });

  app.post("/v2/ops/testing/baseline-suite", async (c) => {
    const traceId = resolveTraceIdOrFallback(c);
    const rawBody = (await parseJsonOrNull(c)) ?? {};
    const parsed = SuiteExecutionOptionsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return respondBffError(c, {
        status: 400,
        error_code: "INVALID_TESTING_OPTIONS",
        message: parsed.error.issues.map((i) => i.message).join("; "),
        trace_id: traceId,
      });
    }
    const result = await deps.testingSuiteRunner.runBaselineSuite(parsed.data);
    return c.json(result, 200);
  });
}

function registerBillingVerificationRoute(app: Hono, deps: OpsRoutesDeps): void {
  const billingConfig = resolveStoreKitBillingConfig(deps.storeKitBillingConfig);
  const runtimeParams = deps.runtimeParams ?? mergeRuntimeParams();
  app.post("/v2/billing/apple/verify", async (c) => {
    const billingTxStore = deps.billingTxStore;
    const rawBodyText = await c.req.text();
    const verified = await verifySignedGatewayRequest(deps.securityDeps, {
      method: "POST",
      path: "/v2/billing/apple/verify",
      headers: normalizeHeadersMap(c.req.raw.headers),
      rawBodyText,
    });
    if (!verified.ok) {
      return respondBffError(c, verified.error);
    }
    if (!billingTxStore) {
      return respondBffError(c, {
        status: 503,
        error_code: "BILLING_STORE_UNAVAILABLE",
        message: "Billing persistence store is not mounted.",
        trace_id: verified.value.traceId,
      });
    }
    let parsedBody: unknown = null;
    try {
      parsedBody = JSON.parse(rawBodyText) as unknown;
    } catch {
      parsedBody = null;
    }
    const result = await processAppleBillingVerification({
      userId: verified.value.principal.userId,
      accountScopeHash: verified.value.principal.accountScopeHash,
      body: parsedBody,
      billingConfig,
      billingTxStore,
      userStore: deps.userStore,
      quotaLedger: deps.quotaLedger,
      runtimeParams,
      nowEpochMs: deps.securityDeps.nowEpochMs,
      traceId: verified.value.traceId,
    });
    if (!result.ok) {
      return respondBffError(c, result.error);
    }
    return c.json(result.value, 200);
  });
}

function registerOptionalOpsSubModules(
  app: Hono,
  deps: OpsRoutesDeps,
  fetchImpl: typeof fetch,
): void {
  if (deps.recommendedFeedStore) {
    registerRecommendedFeedOpsRoutes(app, {
      feedStore: deps.recommendedFeedStore,
      diskAudioCache: deps.diskAudioCache,
      runtimeParams: deps.runtimeParams ?? mergeRuntimeParams(),
      fetchImpl,
      llmGateway: deps.llmGateway ?? new HttpStandardLlmGateway(deps.orchestratorUrl, fetchImpl),
      orchestratorUrl: deps.orchestratorUrl,
      ttsVendorStore: deps.ttsVendorStore,
      routingPolicyStore: deps.routingPolicyStore,
      ...(deps.warmupTtsProvider ? { warmupTtsProvider: deps.warmupTtsProvider } : {}),
      nowEpochMs: deps.securityDeps.nowEpochMs,
    });
  }
  if (deps.providerHubStore) {
    registerProviderHubOpsRoutes(app, {
      providerHubStore: deps.providerHubStore,
      ttsVendorStore: deps.ttsVendorStore,
      scriptSynthesis: deps.scriptSynthesis,
      orchestratorUrl: deps.orchestratorUrl,
      fetchImpl,
    });
  }
}

export function registerWorkbenchV3OpsRoutes(app: Hono, deps: OpsRoutesDeps): void {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const emailStore = deps.emailChallengeStore ?? new EmailCodeChallengeStore();
  const phoneStore = deps.phoneChallengeStore ?? new PhoneCodeChallengeStore();
  const deliveryConfig = resolveVerificationDeliveryConfig(deps.verificationDeliveryConfig);
  const deliveryRouter =
    deps.verificationDeliveryRouter ??
    new RegionalVerificationDeliveryRouter(deliveryConfig, fetchImpl, deps.securityDeps.nowEpochMs);
  const oidcConfig = resolveOidcAuthRuntimeConfig(deps.oidcConfig);
  const oidcVerifier = new OidcJwksVerifier(fetchImpl, oidcConfig.jwksCacheTtlMs);
  const authCtx = {
    emailStore,
    phoneStore,
    deliveryRouter,
    deliveryConfig,
    oidcVerifier,
    oidcConfig,
    fetchImpl,
  };
  registerAuthAndUserRoutes(app, deps, authCtx);
  registerBillingVerificationRoute(app, deps);

  const opsEnabled = isProductionNodeEnv(process.env)
    ? false
    : (deps.enableOpsRoutes ?? resolveOpsRoutesEnabledFromEnv());
  if (!opsEnabled) {
    return;
  }

  registerVerificationAndUserOpsRoutes(app, deps, authCtx);
  registerUserWorkspaceRoutes(app, deps, fetchImpl);
  registerTtsVendorAndScriptRoutes(app, deps);
  registerRoutingAndCacheOpsRoutes(app, deps);
  registerReportCrudRoutes(app, deps, fetchImpl);
  registerTestingSuiteRoutes(app, deps);
  registerOptionalOpsSubModules(app, deps, fetchImpl);

  app.all("/v2/ops/orchestrator/*", (c) =>
    forwardOrchestratorProxyRequest(c, deps.orchestratorUrl, fetchImpl),
  );
}
