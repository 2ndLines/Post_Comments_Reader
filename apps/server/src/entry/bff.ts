import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import {
  CLIENT_ROUTE_BY_ID,
  type ErrorCode,
  type OnboardingSampleItem,
  OnboardingSamplesResponseSchema,
  type OrchestrateStreamRequest,
  OrchestrateStreamRequestSchema,
  PROBE_ROUTE_BY_ID,
  type RegionCode,
  RegionCodeSchema,
  type StreamEvent,
  WEBHOOK_ROUTE_BY_ID,
} from "@pcr/contracts";
import { type Context, Hono } from "hono";
import { z } from "zod";
import {
  type AuthVerifier,
  type AuthenticatedClient,
  type ClientGatewayRouteDeps,
  DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER,
  DEFAULT_DEV_EMAIL_HASH_PEPPER,
  type LocalDevAssemblyOverrides,
  authenticateSameRegion,
  createLocalDevGatewayAssembly,
  isProductionEnv,
  jsonGatewayError,
  registerClientGatewayRoutes,
} from "../modules/client-gateway/index.ts";
import { fromContractCanonicalUnit } from "../modules/editorial/index.ts";
import type { AccountErasureService, ErasureReceipt } from "../modules/erasure/index.ts";
import {
  QuotaExhaustedPrecheckError,
  RevisionConflictError,
  type SlidingWindowStreamSession,
} from "../modules/stream-coordinator/index.ts";
import {
  type ProductionOrchestrationPort,
  type ProductionStreamPlan,
  createProductionOrchestrationPort,
} from "../ops-ports.ts";
import {
  type DualDomainCacheRepository,
  InMemoryRedisAdapter,
  PrivateCacheForbiddenError,
  type RedisClientPort,
  ReplayNonceStore,
} from "../platform/index.ts";

export type { AuthVerifier, AuthenticatedClient };

const DEFAULT_HMAC_CLOCK_SKEW_SEC = 300;
const MIN_REPLAY_NONCE_TTL_PADDING_SEC = 60;
const MIN_HMAC_NONCE_LENGTH = 16;
const SSE_ENCODER = new TextEncoder();

export class ProductionStartupConfigError extends Error {
  readonly errorCode = "PRODUCTION_STARTUP_CONFIG_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "ProductionStartupConfigError";
  }
}

function isProductionRuntimeEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return isProductionEnv(env);
}

function collectMissingProductionDeps(
  options: ConvergedBffOptions,
  env: NodeJS.ProcessEnv,
): string[] {
  const missing: string[] = [];
  if (options.authVerifier === undefined) {
    missing.push("missing:authVerifier");
  }
  if (options.appleIapWebhook === undefined) {
    missing.push("missing:appleIapWebhook");
  }
  if (options.streamSession === undefined) {
    missing.push("missing:streamSession");
  }
  if (options.erasureService === undefined) {
    missing.push("missing:erasureService");
  }
  if (options.redis === undefined) {
    missing.push("missing:redis");
  }
  const emailPepper = env.PCR_EMAIL_HASH_PEPPER?.trim() ?? "";
  if (!emailPepper || emailPepper === DEFAULT_DEV_EMAIL_HASH_PEPPER) {
    missing.push("missing_or_weak:PCR_EMAIL_HASH_PEPPER");
  }
  const scopePepper = env.PCR_ACCOUNT_SCOPE_PEPPER?.trim() ?? "";
  if (!scopePepper || scopePepper === DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER) {
    missing.push("missing_or_weak:PCR_ACCOUNT_SCOPE_PEPPER");
  }
  return missing;
}

const FORBIDDEN_PRODUCTION_FLAGS: readonly (readonly [string, string])[] = [
  ["PCR_OIDC_JWKS_VERIFY", "0"],
  ["PCR_STOREKIT_JWS_VERIFY", "0"],
  ["PCR_DEV_EXPOSE_EMAIL_CODE", "1"],
  ["PCR_ENABLE_OPS_ROUTES", "1"],
  ["PCR_ENABLE_DEBUG_PASSWORD_LOGIN", "1"],
  ["PCR_DEV_SEED_ACCOUNTS", "1"],
];

function collectForbiddenProductionFlags(env: NodeJS.ProcessEnv): string[] {
  const forbidden: string[] = [];
  for (const [key, badVal] of FORBIDDEN_PRODUCTION_FLAGS) {
    if (env[key]?.trim() === badVal) {
      forbidden.push(`forbidden_flag:${key}=${badVal}`);
    }
  }
  return forbidden;
}

function collectProductionConfigViolations(
  options: ConvergedBffOptions,
  env: NodeJS.ProcessEnv,
): string[] {
  return [...collectMissingProductionDeps(options, env), ...collectForbiddenProductionFlags(env)];
}

export function validateProductionStartupConfig(
  options: ConvergedBffOptions,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isProductionRuntimeEnv(env)) {
    return;
  }
  const violations = collectProductionConfigViolations(options, env);
  if (violations.length > 0) {
    throw new ProductionStartupConfigError(
      `PRODUCTION_STARTUP_CONFIG_INVALID: ${violations.join(", ")}`,
    );
  }
}

export interface ClientRequestHmacV3Input {
  readonly signingKey: string;
  readonly method: string;
  readonly path: string;
  readonly regionCode: RegionCode;
  readonly timestampSec: string;
  readonly nonce: string;
  readonly rawBody: string | Uint8Array;
}

export interface VerifiedAppleIapTransaction {
  readonly notificationUuid: string;
  readonly originalTransactionId: string;
  readonly transactionId: string;
  readonly productId: string;
  readonly notificationType: string;
  readonly environment: "Sandbox" | "Production";
  readonly accountScopeHash?: string;
}

export interface AppleIapGrantResult {
  readonly accepted: true;
  readonly idempotentReplay: boolean;
  readonly transactionId: string;
  readonly grantedMc: number;
}

export interface AppleIapWebhookHandler {
  verifySignature(rawBody: string, headers: Headers): Promise<VerifiedAppleIapTransaction | null>;
  grantIdempotent(tx: VerifiedAppleIapTransaction): Promise<AppleIapGrantResult>;
}

export interface HmacAppleIapHandlerOptions {
  readonly sharedSecret: string;
  readonly onGrant?: (tx: VerifiedAppleIapTransaction) => Promise<number>;
}

export interface ConvergedBffOptions {
  readonly regionCode?: RegionCode;
  readonly serviceVersion?: string;
  readonly authVerifier?: AuthVerifier;
  readonly productionPort?: ProductionOrchestrationPort;
  readonly streamSession?: SlidingWindowStreamSession;
  readonly cacheRepo?: DualDomainCacheRepository;
  readonly erasureService?: AccountErasureService;
  readonly appleIapWebhook?: AppleIapWebhookHandler;
  readonly onboardingSamples?: readonly OnboardingSampleItem[];
  readonly clientGateway?: ClientGatewayRouteDeps;
  readonly readyPromise?: Promise<void>;
  readonly hmacClockSkewSec?: number;
  readonly redis?: RedisClientPort;
  readonly nowMs?: () => number;
}

export interface StartServerOptions extends ConvergedBffOptions {
  readonly host?: string;
  readonly port?: number;
  readonly onServerListening?: (info: { readonly host: string; readonly port: number }) => void;
}

const AppleIapPayloadSchema = z
  .object({
    notification_uuid: z.string().min(1).max(128),
    original_transaction_id: z.string().min(1).max(128),
    transaction_id: z.string().min(1).max(128),
    product_id: z.string().min(1).max(128),
    notification_type: z.string().min(1).max(64),
    environment: z.enum(["Sandbox", "Production"]),
    account_scope_hash: z.string().min(1).max(128).optional(),
  })
  .strict();

export function computeClientRequestHmacV3(input: ClientRequestHmacV3Input): string {
  const prefix = `${input.method.toUpperCase()}\n${input.path}\n${input.regionCode}\n${input.timestampSec}\n${input.nonce}\n`;
  const bodyBuf =
    typeof input.rawBody === "string"
      ? Buffer.from(input.rawBody, "utf8")
      : Buffer.from(input.rawBody);
  const canonical = Buffer.concat([Buffer.from(prefix, "utf8"), bodyBuf]);
  return crypto
    .createHmac("sha256", Buffer.from(input.signingKey, "utf8"))
    .update(canonical)
    .digest("hex");
}

function timingSafeHexEqual(expectedHex: string, actualHex: string): boolean {
  const normalizedExpected = expectedHex.trim().toLowerCase();
  const normalizedActual = actualHex.trim().toLowerCase();
  if (
    normalizedExpected.length === 0 ||
    normalizedExpected.length !== normalizedActual.length ||
    normalizedExpected.length % 2 !== 0
  ) {
    return false;
  }
  const expectedBuf = Buffer.from(normalizedExpected, "hex");
  const actualBuf = Buffer.from(normalizedActual, "hex");
  if (expectedBuf.byteLength !== actualBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function createHmacAppleIapWebhookHandler(
  options: HmacAppleIapHandlerOptions,
): AppleIapWebhookHandler {
  const processedTransactions = new Set<string>();
  const secret = options.sharedSecret;

  return {
    async verifySignature(
      rawBody: string,
      headers: Headers,
    ): Promise<VerifiedAppleIapTransaction | null> {
      const providedSig =
        headers.get("x-apple-jws-signature") ?? headers.get("x-pcr-apple-signature");
      if (!providedSig || !secret) {
        return null;
      }
      const expectedSig = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
      if (!timingSafeHexEqual(expectedSig, providedSig)) {
        return null;
      }
      const parsedJson = parseJsonSafely(rawBody);
      if (parsedJson === null) {
        return null;
      }
      const validated = AppleIapPayloadSchema.safeParse(parsedJson);
      if (!validated.success) {
        return null;
      }
      const data = validated.data;
      return {
        notificationUuid: data.notification_uuid,
        originalTransactionId: data.original_transaction_id,
        transactionId: data.transaction_id,
        productId: data.product_id,
        notificationType: data.notification_type,
        environment: data.environment,
        ...(data.account_scope_hash !== undefined
          ? { accountScopeHash: data.account_scope_hash }
          : {}),
      };
    },

    async grantIdempotent(tx: VerifiedAppleIapTransaction): Promise<AppleIapGrantResult> {
      if (processedTransactions.has(tx.transactionId)) {
        return {
          accepted: true,
          idempotentReplay: true,
          transactionId: tx.transactionId,
          grantedMc: 0,
        };
      }
      processedTransactions.add(tx.transactionId);
      try {
        const grantedMc = options.onGrant !== undefined ? await options.onGrant(tx) : 100_000;
        return {
          accepted: true,
          idempotentReplay: false,
          transactionId: tx.transactionId,
          grantedMc,
        };
      } catch (err) {
        processedTransactions.delete(tx.transactionId);
        throw err;
      }
    },
  };
}

function resolveRegionCode(explicitRegion: RegionCode | undefined): RegionCode {
  if (explicitRegion !== undefined) {
    return explicitRegion;
  }
  const envRegion = process.env.PCR_DEPLOY_REGION?.trim();
  if (!envRegion) {
    return "Global-Region";
  }
  return RegionCodeSchema.parse(envRegion);
}

function defaultOnboardingSamplesForRegion(regionCode: RegionCode): OnboardingSampleItem[] {
  if (regionCode === "CN-Region") {
    return [
      {
        post_id: "sample_cn_water_filter_01",
        title: "户外滤水器半年高原实测与保养要点",
        manifest_url: "https://samples.cn.pcr.local/manifests/sample_cn_water_filter_01.json",
        estimated_duration_sec: 95,
      },
      {
        post_id: "sample_cn_commute_bike_02",
        title: "城市通勤折叠车长期使用体验整理",
        manifest_url: "https://samples.cn.pcr.local/manifests/sample_cn_commute_bike_02.json",
        estimated_duration_sec: 110,
      },
    ];
  }
  return [
    {
      post_id: "sample_global_water_filter_01",
      title: "Six-Month Alpine Water Filter Field Notes",
      manifest_url: "https://samples.global.pcr.local/manifests/sample_global_water_filter_01.json",
      estimated_duration_sec: 90,
    },
    {
      post_id: "sample_global_espresso_02",
      title: "Portable Camp Espresso Durability Discussion",
      manifest_url: "https://samples.global.pcr.local/manifests/sample_global_espresso_02.json",
      estimated_duration_sec: 105,
    },
  ];
}

function jsonError(
  c: Context,
  status: 400 | 401 | 402 | 403 | 404 | 409 | 429 | 503,
  errorCode: ErrorCode,
  message: string,
): Response {
  return jsonGatewayError(c, status, errorCode, message);
}

function parseJsonSafely(raw: string): unknown | null {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function createFailClosedAuthVerifier(): AuthVerifier {
  return {
    async verifyBearerToken(): Promise<AuthenticatedClient> {
      throw new Error("Authentication verifier not configured");
    },
  };
}

function isValidHmacTimestamp(tsSec: string, maxSkewSec: number, nowMs: number): boolean {
  if (!/^\d+$/.test(tsSec)) {
    return false;
  }
  const parsedTsSec = Number.parseInt(tsSec, 10);
  if (!Number.isSafeInteger(parsedTsSec)) {
    return false;
  }
  return Math.abs(nowMs - parsedTsSec * 1000) <= maxSkewSec * 1000;
}

function readHmacV3Headers(headers: Headers): {
  readonly region: string;
  readonly tsSec: string;
  readonly nonce: string;
  readonly sig: string;
} | null {
  const region = headers.get("x-region-code")?.trim() ?? "";
  const tsSec = headers.get("x-timestamp")?.trim() ?? "";
  const nonce = headers.get("x-nonce")?.trim() ?? "";
  const sig = headers.get("x-payload-hmac")?.trim() ?? "";
  if (!region || !tsSec || !nonce || !sig) {
    return null;
  }
  return { region, tsSec, nonce, sig };
}

async function verifyRequestHmacV3(params: {
  readonly c: Context;
  readonly deployedRegion: RegionCode;
  readonly client: AuthenticatedClient;
  readonly rawBody: string;
  readonly nonceStore: ReplayNonceStore;
  readonly maxSkewSec: number;
  readonly nowMs: () => number;
}): Promise<Response | null> {
  const signingKey = params.client.requestSigningKey?.trim();
  if (!signingKey) {
    if (isProductionRuntimeEnv()) {
      return jsonError(
        params.c,
        401,
        "AUTH_UNAUTHENTICATED",
        "Session request signing key is unavailable",
      );
    }
    return null;
  }
  const hdr = readHmacV3Headers(params.c.req.raw.headers);
  if (hdr === null) {
    return jsonError(params.c, 401, "AUTH_UNAUTHENTICATED", "Missing HMAC v3 request headers");
  }
  if (hdr.region !== params.deployedRegion) {
    return jsonError(
      params.c,
      403,
      "REGION_MISMATCH",
      `Header X-Region-Code ${hdr.region} does not match deployed region ${params.deployedRegion}`,
    );
  }
  if (hdr.nonce.length < MIN_HMAC_NONCE_LENGTH) {
    return jsonError(params.c, 401, "AUTH_UNAUTHENTICATED", "Request HMAC nonce is too short");
  }
  if (!isValidHmacTimestamp(hdr.tsSec, params.maxSkewSec, params.nowMs())) {
    return jsonError(params.c, 401, "AUTH_UNAUTHENTICATED", "Request HMAC timestamp out of window");
  }
  const pathname = new URL(params.c.req.url).pathname;
  const expected = computeClientRequestHmacV3({
    signingKey,
    method: params.c.req.method,
    path: pathname,
    regionCode: params.deployedRegion,
    timestampSec: hdr.tsSec,
    nonce: hdr.nonce,
    rawBody: params.rawBody,
  });
  if (!timingSafeHexEqual(expected, hdr.sig)) {
    return jsonError(params.c, 401, "AUTH_UNAUTHENTICATED", "Invalid request HMAC signature");
  }
  const nonceTtlMs = (2 * params.maxSkewSec + MIN_REPLAY_NONCE_TTL_PADDING_SEC) * 1000;
  const fresh = await params.nonceStore.consumeOnce("bff_client_hmac", hdr.nonce, nonceTtlMs);
  if (!fresh) {
    return jsonError(params.c, 401, "AUTH_UNAUTHENTICATED", "Replay nonce already consumed");
  }
  return null;
}

function formatSseFrame(eventName: string, payload: Record<string, unknown>): Uint8Array {
  return SSE_ENCODER.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function serializeErasureReceipt(receipt: ErasureReceipt): Record<string, unknown> {
  return {
    receipt_id: receipt.receiptId,
    account_scope_hash: receipt.accountScopeHash,
    region_code: receipt.regionCode,
    status: receipt.status,
    destroyed_dek: receipt.destroyedDek,
    deleted_private_objects: receipt.deletedPrivateObjects,
    revoked_sessions: receipt.revokedSessions,
    completed_at: receipt.completedAt.toISOString(),
  };
}

function mapStreamPrecheckError(c: Context, err: unknown): Response {
  if (err instanceof RevisionConflictError) {
    return jsonError(c, 409, "REVISION_CONFLICT", "Stream controller revision conflict");
  }
  if (err instanceof QuotaExhaustedPrecheckError) {
    return jsonError(c, 402, "QUOTA_EXHAUSTED", "Account quota exhausted");
  }
  if (err instanceof PrivateCacheForbiddenError) {
    return jsonError(c, 403, "PRIVATE_CACHE_FORBIDDEN", "Stream session access forbidden");
  }
  return jsonError(c, 503, "SERVER_TTS_UNAVAILABLE_FALLBACK", "Stream orchestration unavailable");
}

function linkRequestAbortSignal(requestSignal: AbortSignal): {
  readonly controller: AbortController;
  readonly dispose: () => void;
} {
  const controller = new AbortController();
  if (requestSignal.aborted) {
    controller.abort(requestSignal.reason);
    return { controller, dispose: () => undefined };
  }
  const onAbort = (): void => controller.abort(requestSignal.reason);
  requestSignal.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    dispose: () => requestSignal.removeEventListener("abort", onAbort),
  };
}

function buildSessionOpenedPayload(params: {
  readonly ephemeralTaskId: string;
  readonly reqBody: OrchestrateStreamRequest;
  readonly client: AuthenticatedClient;
  readonly regionCode: RegionCode;
  readonly plan: ProductionStreamPlan;
}): Record<string, unknown> {
  return {
    event: "session_opened",
    ephemeral_task_id: params.ephemeralTaskId,
    controller_epoch: params.reqBody.controller_epoch,
    demand_revision: params.reqBody.demand_revision,
    support_code: params.client.supportCode,
    region_code: params.regionCode,
    detected_source_lang: params.plan.detectedSourceLang,
    effective_target_lang: params.plan.effectiveTargetLang,
    need_translation: params.plan.needTranslation,
    effective_cache_domain: params.reqBody.client_cache_domain,
  };
}

function buildBlockedSseResponse(params: {
  readonly ephemeralTaskId: string;
  readonly reqBody: OrchestrateStreamRequest;
  readonly client: AuthenticatedClient;
  readonly regionCode: RegionCode;
  readonly plan: ProductionStreamPlan;
}): Response {
  const opened = buildSessionOpenedPayload(params);
  const errorCode: ErrorCode =
    params.plan.blockedReason === "INTEGRITY_HASH_MISMATCH"
      ? "INTEGRITY_HASH_MISMATCH"
      : "INVALID_PAYLOAD";
  const errorPayload = {
    event: "stream_error",
    error_code: errorCode,
    message: params.plan.blockedReason ?? "COMPLIANCE_BLOCKED",
    support_code: params.client.supportCode,
    controller_epoch: params.reqBody.controller_epoch,
    demand_revision: params.reqBody.demand_revision,
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(formatSseFrame("session_opened", opened));
      controller.enqueue(formatSseFrame("stream_error", errorPayload));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

interface OrchestrateStreamPumpParams {
  readonly firstStep: IteratorResult<StreamEvent, void>;
  readonly generator: AsyncGenerator<StreamEvent, void, void>;
  readonly linkedAbort: { readonly controller: AbortController; readonly dispose: () => void };
  readonly ephemeralTaskId: string;
  readonly reqBody: OrchestrateStreamRequest;
  readonly client: AuthenticatedClient;
  readonly regionCode: RegionCode;
  readonly plan: ProductionStreamPlan;
}

interface PumpLoopMetrics {
  emittedUtterances: number;
  lastSeq: number;
  sawTerminalStop: boolean;
}

function enqueueFrameSafely(
  controller: ReadableStreamDefaultController<Uint8Array>,
  frame: Uint8Array,
): boolean {
  try {
    controller.enqueue(frame);
    return true;
  } catch {
    return false;
  }
}

function enqueueTrackedStreamEvent(
  ctrl: ReadableStreamDefaultController<Uint8Array>,
  ev: StreamEvent,
  metrics: PumpLoopMetrics,
): boolean {
  if (ev.event === "utterance_ready") {
    metrics.emittedUtterances += 1;
    metrics.lastSeq = Math.max(metrics.lastSeq, ev.utterance_seq);
  } else if (ev.event === "window_paused" || ev.event === "quota_exhausted_handover") {
    metrics.sawTerminalStop = true;
  }
  return enqueueFrameSafely(
    ctrl,
    formatSseFrame(ev.event, ev as unknown as Record<string, unknown>),
  );
}

function buildStreamCompletePayload(
  params: OrchestrateStreamPumpParams,
  metrics: PumpLoopMetrics,
): Record<string, unknown> {
  return {
    event: "stream_complete",
    ephemeral_task_id: params.ephemeralTaskId,
    controller_epoch: params.reqBody.controller_epoch,
    demand_revision: params.reqBody.demand_revision,
    resume_cursor: {
      ephemeral_task_id: params.ephemeralTaskId,
      last_ack_utterance_seq: metrics.lastSeq,
      controller_epoch: params.reqBody.controller_epoch,
      demand_revision: params.reqBody.demand_revision,
    },
    support_code: params.client.supportCode,
    emitted_utterance_count: metrics.emittedUtterances,
  };
}

function buildStreamErrorPayload(params: OrchestrateStreamPumpParams): Record<string, unknown> {
  return {
    event: "stream_error",
    error_code: "SERVER_TTS_UNAVAILABLE_FALLBACK",
    message: "Stream orchestration failed; please fall back to local playback",
    support_code: params.client.supportCode,
    controller_epoch: params.reqBody.controller_epoch,
    demand_revision: params.reqBody.demand_revision,
  };
}

function closeStreamSafely(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close();
  } catch {
    // Stream may already be cancelled by client disconnect.
  }
}

async function drainOrchestrateGenerator(
  controller: ReadableStreamDefaultController<Uint8Array>,
  params: OrchestrateStreamPumpParams,
  metrics: PumpLoopMetrics,
): Promise<boolean> {
  const signal = params.linkedAbort.controller.signal;
  if (!params.firstStep.done && !signal.aborted) {
    if (!enqueueTrackedStreamEvent(controller, params.firstStep.value, metrics)) {
      return false;
    }
  }
  while (!signal.aborted) {
    const step = await params.generator.next();
    if (step.done || signal.aborted) {
      break;
    }
    if (!enqueueTrackedStreamEvent(controller, step.value, metrics)) {
      return false;
    }
  }
  return true;
}

async function pumpOrchestrateStream(
  controller: ReadableStreamDefaultController<Uint8Array>,
  params: OrchestrateStreamPumpParams,
): Promise<void> {
  const signal = params.linkedAbort.controller.signal;
  const metrics: PumpLoopMetrics = {
    emittedUtterances: 0,
    lastSeq: params.reqBody.resume_cursor?.last_ack_utterance_seq ?? 0,
    sawTerminalStop: false,
  };

  try {
    if (
      !enqueueFrameSafely(
        controller,
        formatSseFrame("session_opened", buildSessionOpenedPayload(params)),
      )
    ) {
      return;
    }
    const stillOpen = await drainOrchestrateGenerator(controller, params, metrics);
    if (stillOpen && !metrics.sawTerminalStop && !signal.aborted) {
      enqueueFrameSafely(
        controller,
        formatSseFrame("stream_complete", buildStreamCompletePayload(params, metrics)),
      );
    }
  } catch {
    if (!signal.aborted) {
      enqueueFrameSafely(
        controller,
        formatSseFrame("stream_error", buildStreamErrorPayload(params)),
      );
    }
  } finally {
    params.linkedAbort.dispose();
    await params.generator.return().catch(() => undefined);
    closeStreamSafely(controller);
  }
}

function createOrchestrateSseResponse(params: OrchestrateStreamPumpParams): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      void pumpOrchestrateStream(controller, params);
    },
    async cancel() {
      params.linkedAbort.controller.abort(new Error("CLIENT_DISCONNECTED"));
      params.linkedAbort.dispose();
      await params.generator.return().catch(() => undefined);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

function buildTerminalReplayPlan(reqBody: OrchestrateStreamRequest): ProductionStreamPlan {
  return {
    status: "READY",
    blockedReason: null,
    detectedSourceLang: reqBody.language_prefs.target_lang,
    effectiveTargetLang: reqBody.language_prefs.target_lang,
    needTranslation: false,
    overrideRejectedReason: null,
    plannedUtterances: [],
  };
}

async function resolveStreamPlanOrReplay(params: {
  readonly c: Context;
  readonly regionCode: RegionCode;
  readonly client: AuthenticatedClient;
  readonly reqBody: OrchestrateStreamRequest;
  readonly ephemeralTaskId: string;
  readonly productionPort: ProductionOrchestrationPort;
  readonly streamSession: SlidingWindowStreamSession;
  readonly signal: AbortSignal;
}): Promise<{ readonly plan: ProductionStreamPlan } | { readonly errorResponse: Response }> {
  try {
    const preflight = await params.streamSession.preflightStreamWindow({
      ephemeralTaskId: params.ephemeralTaskId,
      userId: params.client.userId,
      accountScopeHash: params.client.accountScopeHash,
      billingPeriodKey: params.client.billingPeriodKey,
      controllerEpoch: params.reqBody.controller_epoch,
      demandRevision: params.reqBody.demand_revision,
      resumeCursor: params.reqBody.resume_cursor,
    });
    if (preflight.mode === "TERMINAL_REPLAY") {
      return { plan: buildTerminalReplayPlan(params.reqBody) };
    }
  } catch (err) {
    return { errorResponse: mapStreamPrecheckError(params.c, err) };
  }

  try {
    const plan = await params.productionPort.planForStream({
      ephemeralTaskId: params.ephemeralTaskId,
      regionCode: params.regionCode,
      postId: params.reqBody.post_id,
      cacheDomain: params.reqBody.client_cache_domain,
      accountScopeHash: params.client.accountScopeHash,
      languagePrefs: {
        targetLang: params.reqBody.language_prefs.target_lang,
        passthroughLangs: params.reqBody.language_prefs.passthrough_langs,
        perPostOverride: params.reqBody.language_prefs.per_post_override,
      },
      directorPrefs: {
        playbackStyle: params.reqBody.director_prefs.playback_style,
        densityTier: params.reqBody.director_prefs.density_tier,
        opMustRead: params.reqBody.director_prefs.op_must_read,
        pitfallBoost: params.reqBody.director_prefs.pitfall_boost,
        filterLowInfo: params.reqBody.director_prefs.filter_low_info,
      },
      units: params.reqBody.units.map(fromContractCanonicalUnit),
      signal: params.signal,
    });
    return { plan };
  } catch (err) {
    return { errorResponse: mapStreamPrecheckError(params.c, err) };
  }
}

async function handleStreamOrchestrate(params: {
  readonly c: Context;
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly productionPort: ProductionOrchestrationPort;
  readonly streamSession: SlidingWindowStreamSession | undefined;
  readonly nonceStore: ReplayNonceStore;
  readonly maxSkewSec: number;
  readonly nowMs: () => number;
}): Promise<Response> {
  const authOutcome = await authenticateSameRegion(
    params.c,
    params.authVerifier,
    params.regionCode,
  );
  if ("errorResponse" in authOutcome) {
    return authOutcome.errorResponse;
  }

  const rawBody = await params.c.req.text();
  const hmacError = await verifyRequestHmacV3({
    c: params.c,
    deployedRegion: params.regionCode,
    client: authOutcome.client,
    rawBody,
    nonceStore: params.nonceStore,
    maxSkewSec: params.maxSkewSec,
    nowMs: params.nowMs,
  });
  if (hmacError !== null) {
    return hmacError;
  }

  const parsedJson = parseJsonSafely(rawBody);
  const validated = OrchestrateStreamRequestSchema.safeParse(parsedJson);
  if (!validated.success) {
    const issue = validated.error.issues[0]?.message ?? "Invalid stream orchestration payload";
    return jsonError(params.c, 400, "INVALID_PAYLOAD", issue);
  }
  if (params.streamSession === undefined) {
    return jsonError(
      params.c,
      503,
      "SERVER_TTS_UNAVAILABLE_FALLBACK",
      "Stream coordinator is not configured",
    );
  }

  const reqBody = validated.data;
  const ephemeralTaskId =
    reqBody.resume_cursor?.ephemeral_task_id ??
    `tsk_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
  const linkedAbort = linkRequestAbortSignal(params.c.req.raw.signal);

  const planOutcome = await resolveStreamPlanOrReplay({
    c: params.c,
    regionCode: params.regionCode,
    client: authOutcome.client,
    reqBody,
    ephemeralTaskId,
    productionPort: params.productionPort,
    streamSession: params.streamSession,
    signal: linkedAbort.controller.signal,
  });
  if ("errorResponse" in planOutcome) {
    linkedAbort.dispose();
    return planOutcome.errorResponse;
  }
  const plan = planOutcome.plan;

  if (plan.status !== "READY") {
    linkedAbort.dispose();
    return buildBlockedSseResponse({
      ephemeralTaskId,
      reqBody,
      client: authOutcome.client,
      regionCode: params.regionCode,
      plan,
    });
  }

  const generator = params.streamSession.streamWindow({
    ephemeralTaskId,
    userId: authOutcome.client.userId,
    accountScopeHash: authOutcome.client.accountScopeHash,
    billingPeriodKey: authOutcome.client.billingPeriodKey,
    postId: reqBody.post_id,
    effectiveCacheDomain: reqBody.client_cache_domain,
    detectedSourceLang: plan.detectedSourceLang,
    effectiveTargetLang: plan.effectiveTargetLang,
    needTranslation: plan.needTranslation,
    overrideRejectedReason: plan.overrideRejectedReason,
    controllerEpoch: reqBody.controller_epoch,
    demandRevision: reqBody.demand_revision,
    resumeCursor: reqBody.resume_cursor,
    startUnitId: reqBody.start_unit_id,
    utterances: plan.plannedUtterances,
    signal: linkedAbort.controller.signal,
  });

  let firstStep: IteratorResult<StreamEvent, void>;
  try {
    firstStep = await generator.next();
  } catch (err) {
    linkedAbort.dispose();
    return mapStreamPrecheckError(params.c, err);
  }

  return createOrchestrateSseResponse({
    firstStep,
    generator,
    linkedAbort,
    ephemeralTaskId,
    reqBody,
    client: authOutcome.client,
    regionCode: params.regionCode,
    plan,
  });
}

async function handleAppleIapWebhook(
  c: Context,
  handler: AppleIapWebhookHandler | undefined,
): Promise<Response> {
  if (handler === undefined) {
    const hasSig =
      c.req.raw.headers.has("x-apple-jws-signature") ||
      c.req.raw.headers.has("x-pcr-apple-signature");
    return jsonError(
      c,
      hasSig ? 503 : 401,
      "AUTH_UNAUTHENTICATED",
      "Apple IAP webhook verification is not configured",
    );
  }
  const rawBody = await c.req.text();
  let verified: VerifiedAppleIapTransaction | null = null;
  try {
    verified = await handler.verifySignature(rawBody, c.req.raw.headers);
  } catch {
    verified = null;
  }
  if (verified === null) {
    return jsonError(
      c,
      401,
      "AUTH_UNAUTHENTICATED",
      "Apple IAP webhook signature verification failed",
    );
  }
  const grant = await handler.grantIdempotent(verified);
  return c.json({
    accepted: grant.accepted,
    idempotent_replay: grant.idempotentReplay,
    transaction_id: grant.transactionId,
    granted_mc: grant.grantedMc,
  });
}

function detectAudioContentType(payload: Uint8Array): "audio/wav" | "audio/mp4" {
  const isRiffWave =
    payload.byteLength >= 12 &&
    payload[0] === 0x52 &&
    payload[1] === 0x49 &&
    payload[2] === 0x46 &&
    payload[3] === 0x46 &&
    payload[8] === 0x57 &&
    payload[9] === 0x41 &&
    payload[10] === 0x56 &&
    payload[11] === 0x45;
  return isRiffWave ? "audio/wav" : "audio/mp4";
}

async function handleStreamAudioFetch(params: {
  readonly c: Context;
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly cacheRepo: DualDomainCacheRepository | undefined;
}): Promise<Response> {
  const authOutcome = await authenticateSameRegion(
    params.c,
    params.authVerifier,
    params.regionCode,
  );
  if ("errorResponse" in authOutcome) {
    return authOutcome.errorResponse;
  }
  if (params.cacheRepo === undefined) {
    return jsonError(
      params.c,
      503,
      "SERVER_TTS_UNAVAILABLE_FALLBACK",
      "Audio cache repository not configured",
    );
  }
  const cacheKey = params.c.req.param("cacheKey") ?? "";
  if (!cacheKey) {
    return jsonError(params.c, 404, "RESOURCE_NOT_FOUND", "Audio slice key missing");
  }
  try {
    const cached = await params.cacheRepo.get({
      cacheKey,
      requesterAccountScopeHash: authOutcome.client.accountScopeHash,
    });
    if (cached === null) {
      return jsonError(params.c, 404, "RESOURCE_NOT_FOUND", "Audio slice not found");
    }
    const contentType = detectAudioContentType(cached.payload);
    const cacheControl =
      cached.record.cacheDomain === "PUBLIC" ? "public, max-age=300" : "private, no-store";
    return new Response(Buffer.from(cached.payload), {
      status: 200,
      headers: {
        "content-type": contentType,
        "cache-control": cacheControl,
      },
    });
  } catch (err) {
    if (err instanceof PrivateCacheForbiddenError) {
      return jsonError(
        params.c,
        403,
        "PRIVATE_CACHE_FORBIDDEN",
        "Private audio cache access forbidden",
      );
    }
    throw err;
  }
}

export function createLocalDevBffOptions(
  overrides: LocalDevAssemblyOverrides = {},
): StartServerOptions {
  const assembly = createLocalDevGatewayAssembly(overrides);
  return {
    regionCode: assembly.regionCode,
    authVerifier: assembly.clientGatewayDeps.authVerifier,
    productionPort: assembly.productionPort,
    streamSession: assembly.streamSession,
    cacheRepo: assembly.cacheRepo,
    erasureService: assembly.erasureService,
    appleIapWebhook: createHmacAppleIapWebhookHandler({
      sharedSecret: assembly.appleIapSecret,
    }),
    clientGateway: assembly.clientGatewayDeps,
    readyPromise: assembly.seedPromise,
    redis: assembly.redis,
    onServerListening: ({ host, port }) => {
      assembly.setBaseOrigin(`http://${host}:${port}`);
    },
    ...(overrides.nowMs !== undefined ? { nowMs: overrides.nowMs } : {}),
  };
}

/**
 * Pure production BFF Hono application factory.
 * Physically registers ZERO /v2/ops/* debug routes regardless of NODE_ENV or env flags.
 */
export function createConvergedBffApp(options: ConvergedBffOptions = {}): Hono {
  const regionCode = resolveRegionCode(options.regionCode);
  const version = options.serviceVersion ?? "1.0.0";
  const authVerifier = options.authVerifier ?? createFailClosedAuthVerifier();
  const productionPort =
    options.productionPort ?? createProductionOrchestrationPort({ callerSource: "prod_client" });
  const samples = options.onboardingSamples ?? defaultOnboardingSamplesForRegion(regionCode);
  const nowMs = options.nowMs ?? (() => Date.now());
  const nonceStore = new ReplayNonceStore(options.redis ?? new InMemoryRedisAdapter({ nowMs }));
  const maxSkewSec = options.hmacClockSkewSec ?? DEFAULT_HMAC_CLOCK_SKEW_SEC;

  const app = new Hono();

  app.onError((_err, c) =>
    jsonError(c, 503, "SERVER_TTS_UNAVAILABLE_FALLBACK", "Service temporarily unavailable"),
  );

  if (options.readyPromise !== undefined) {
    const readyPromise = options.readyPromise;
    app.use("*", async (_c, next) => {
      await readyPromise;
      await next();
    });
  }

  app.get(PROBE_ROUTE_BY_ID.healthz.path, (c) =>
    c.json({
      status: "ok",
      service: "pcr-server-bff",
      region_code: regionCode,
      version,
    }),
  );

  app.get(PROBE_ROUTE_BY_ID.readyz.path, (c) => {
    if (
      isProductionRuntimeEnv(process.env) &&
      collectProductionConfigViolations(options, process.env).length > 0
    ) {
      return c.json(
        {
          status: "not_ready",
          service: "pcr-server-bff",
          region_code: regionCode,
          version,
          reason: "PRODUCTION_DEPS_UNCONFIGURED",
        },
        503,
      );
    }
    return c.json({
      status: "ready",
      service: "pcr-server-bff",
      region_code: regionCode,
      version,
    });
  });

  if (options.clientGateway !== undefined) {
    registerClientGatewayRoutes(app, {
      ...options.clientGateway,
      verifyHmac: (c, client, rawBody) =>
        verifyRequestHmacV3({
          c,
          deployedRegion: regionCode,
          client,
          rawBody,
          nonceStore,
          maxSkewSec,
          nowMs,
        }),
    });
  }

  app.get(CLIENT_ROUTE_BY_ID.onboarding_samples.path, async (c) => {
    const authOutcome = await authenticateSameRegion(c, authVerifier, regionCode);
    if ("errorResponse" in authOutcome) {
      return authOutcome.errorResponse;
    }
    const payload = OnboardingSamplesResponseSchema.parse({ samples: [...samples] });
    return c.json(payload);
  });

  app.delete(CLIENT_ROUTE_BY_ID.account_erasure.path, async (c) => {
    const authOutcome = await authenticateSameRegion(c, authVerifier, regionCode);
    if ("errorResponse" in authOutcome) {
      return authOutcome.errorResponse;
    }
    const rawBody = await c.req.text();
    const hmacError = await verifyRequestHmacV3({
      c,
      deployedRegion: regionCode,
      client: authOutcome.client,
      rawBody,
      nonceStore,
      maxSkewSec,
      nowMs,
    });
    if (hmacError !== null) {
      return hmacError;
    }
    if (options.erasureService === undefined) {
      return jsonError(c, 503, "RESOURCE_NOT_FOUND", "Account erasure service not configured");
    }
    const receipt = await options.erasureService.eraseAccount({
      userId: authOutcome.client.userId,
      regionCode,
      fallbackAccountScopeHash: authOutcome.client.accountScopeHash,
    });
    return c.json(serializeErasureReceipt(receipt));
  });

  app.post(CLIENT_ROUTE_BY_ID.streams_orchestrate.path, (c) =>
    handleStreamOrchestrate({
      c,
      regionCode,
      authVerifier,
      productionPort,
      streamSession: options.streamSession,
      nonceStore,
      maxSkewSec,
      nowMs,
    }),
  );

  app.get(CLIENT_ROUTE_BY_ID.stream_audio_fetch.path, (c) =>
    handleStreamAudioFetch({
      c,
      regionCode,
      authVerifier,
      cacheRepo: options.cacheRepo,
    }),
  );

  app.post(WEBHOOK_ROUTE_BY_ID.apple_iap_webhook.path, (c) =>
    handleAppleIapWebhook(c, options.appleIapWebhook),
  );

  return app;
}

export function startConvergedBffServer(
  options: StartServerOptions = {},
): ReturnType<typeof serve> {
  validateProductionStartupConfig(options);
  const app = createConvergedBffApp(options);
  const hostname = options.host ?? process.env.PCR_BFF_HOST ?? "127.0.0.1";
  const port = options.port ?? Number.parseInt(process.env.PCR_BFF_PORT ?? "8787", 10);
  return serve({ fetch: app.fetch, hostname, port }, (info) => {
    options.onServerListening?.({ host: hostname, port: info.port });
  });
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return path.resolve(entryArg) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  const appEnv = process.env.APP_ENV?.trim().toLowerCase();
  if (!isProductionRuntimeEnv(process.env) && appEnv === "local") {
    const localOptions = createLocalDevBffOptions();
    if (localOptions.readyPromise !== undefined) {
      await localOptions.readyPromise;
    }
    startConvergedBffServer(localOptions);
  } else {
    startConvergedBffServer();
  }
}
