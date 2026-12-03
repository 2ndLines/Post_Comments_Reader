import crypto from "node:crypto";
import {
  AppleSignInRequestSchema,
  CLIENT_ROUTE_BY_ID,
  ClientCanonicalPostSchema,
  ClientLogoutResponseSchema,
  DebugPasswordLoginRequestSchema,
  type ErrorCode,
  FeedPostsListResponseSchema,
  type RegionCode,
  SendEmailCodeRequestSchema,
  VerifyEmailCodeRequestSchema,
} from "@pcr/contracts";
import type { Context, Hono } from "hono";
import { SessionAuthError } from "../../platform/db/uow.ts";
import type { DataExportService } from "../erasure/data-export-service.ts";
import { scrubSecrets } from "../llm-substrate/index.ts";
import type { CnComplianceComplaintsService } from "../ops-closure/complaints-service.ts";
import type { FeedbackService } from "../ops-closure/feedback-service.ts";
import type { ClientAccountService } from "./account-service.ts";
import type { ClientConfigBundleService } from "./client-config-service.ts";
import type { ClientContentPort } from "./content-ports.ts";
import type { DebugPasswordLoginService } from "./debug-password-login.ts";
import type { DiagnosticsIngestService } from "./diagnostics-ingest-service.ts";
import type { EmailCodeService } from "./email-code-service.ts";
import type { SessionAuthService } from "./session-auth.ts";
import { assertStorefrontMatchesRegion } from "./storefront-region-guard.ts";
import type { SubscriptionSyncService } from "./subscription-sync-service.ts";
import {
  type AuthenticatedClient,
  type AuthVerifier,
  ClientGatewayError,
  type ClientGatewayHttpStatus,
  isProductionEnv,
} from "./types.ts";
import { registerV14ClientRoutes } from "./v14-routes.ts";

const MAX_API_ERROR_MESSAGE_CHARS = 500;

export interface ClientGatewayRouteDeps {
  readonly regionCode: RegionCode;
  readonly authVerifier: AuthVerifier;
  readonly sessionAuth: SessionAuthService;
  readonly emailCodeService: EmailCodeService;
  readonly accountService: ClientAccountService;
  readonly contentPort: ClientContentPort;
  readonly debugPasswordLogin?: DebugPasswordLoginService;
  readonly enableDebugPasswordLogin?: boolean;
  readonly subscriptionSyncService?: SubscriptionSyncService;
  readonly feedbackService?: FeedbackService;
  readonly complaintsService?: CnComplianceComplaintsService;
  readonly dataExportService?: DataExportService;
  readonly clientConfigService?: ClientConfigBundleService;
  readonly diagnosticsIngestService?: DiagnosticsIngestService;
  readonly verifyHmac?: (
    c: Context,
    client: AuthenticatedClient,
    rawBody: string,
  ) => Promise<Response | null>;
}

function makeTraceId(): string {
  return `trc_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
}

export function jsonGatewayError(
  c: Context,
  status: ClientGatewayHttpStatus,
  errorCode: ErrorCode,
  message: string,
): Response {
  const safeMessage = scrubSecrets(message).slice(0, MAX_API_ERROR_MESSAGE_CHARS);
  return c.json(
    {
      error_code: errorCode,
      message: safeMessage.length > 0 ? safeMessage : "Request rejected",
      trace_id: makeTraceId(),
    },
    status,
  );
}

export function extractBearerToken(headers: Headers): string | null {
  const raw = headers.get("authorization");
  if (!raw) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

export async function authenticateSameRegion(
  c: Context,
  authVerifier: AuthVerifier,
  deployedRegion: RegionCode,
): Promise<{ readonly client: AuthenticatedClient } | { readonly errorResponse: Response }> {
  const token = extractBearerToken(c.req.raw.headers);
  if (token === null) {
    return {
      errorResponse: jsonGatewayError(
        c,
        401,
        "AUTH_UNAUTHENTICATED",
        "Missing Bearer authorization",
      ),
    };
  }
  try {
    const client = await authVerifier.verifyBearerToken(token, {
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      headers: c.req.raw.headers,
    });
    if (client.regionCode !== deployedRegion) {
      return {
        errorResponse: jsonGatewayError(
          c,
          403,
          "REGION_MISMATCH",
          `Account region ${client.regionCode} does not match deployed region ${deployedRegion}`,
        ),
      };
    }
    return { client };
  } catch (err) {
    if (err instanceof SessionAuthError) {
      return { errorResponse: jsonGatewayError(c, 401, err.errorCode, err.message) };
    }
    return {
      errorResponse: jsonGatewayError(c, 401, "AUTH_UNAUTHENTICATED", "Bearer token rejected"),
    };
  }
}

async function readJsonBodySafely(c: Context): Promise<unknown | null> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

function handleGatewayError(c: Context, err: unknown): Response {
  if (err instanceof ClientGatewayError) {
    return jsonGatewayError(c, err.statusCode, err.errorCode, err.message);
  }
  return jsonGatewayError(c, 503, "SERVICE_UNAVAILABLE", "Gateway request failed");
}

function checkHeaderRegionMismatch(c: Context, deployedRegion: RegionCode): Response | null {
  const headerRegion = c.req.raw.headers.get("x-region-code")?.trim();
  if (headerRegion && headerRegion !== deployedRegion) {
    return jsonGatewayError(
      c,
      403,
      "REGION_MISMATCH",
      `Header X-Region-Code ${headerRegion} does not match deployed region ${deployedRegion}`,
    );
  }
  return null;
}

async function handleSendEmailCode(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const regionErr = checkHeaderRegionMismatch(c, deps.regionCode);
  if (regionErr !== null) {
    return regionErr;
  }
  const parsed = SendEmailCodeRequestSchema.safeParse(await readJsonBodySafely(c));
  if (!parsed.success) {
    return jsonGatewayError(c, 400, "INVALID_PAYLOAD", "Invalid send email code request");
  }
  try {
    assertStorefrontMatchesRegion(parsed.data.storefront_country_code, deps.regionCode);
    const result = await deps.emailCodeService.sendCode(parsed.data.email, parsed.data.home_region);
    return c.json(result);
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleVerifyEmailCode(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const regionErr = checkHeaderRegionMismatch(c, deps.regionCode);
  if (regionErr !== null) {
    return regionErr;
  }
  const parsed = VerifyEmailCodeRequestSchema.safeParse(await readJsonBodySafely(c));
  if (!parsed.success) {
    return jsonGatewayError(c, 400, "INVALID_PAYLOAD", "Invalid verify email code request");
  }
  try {
    assertStorefrontMatchesRegion(parsed.data.storefront_country_code, deps.regionCode);
    const result = await deps.emailCodeService.verifyCode(
      parsed.data.email,
      parsed.data.code,
      parsed.data.home_region,
    );
    return c.json(result);
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleAppleAuth(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const regionErr = checkHeaderRegionMismatch(c, deps.regionCode);
  if (regionErr !== null) {
    return regionErr;
  }
  const parsed = AppleSignInRequestSchema.safeParse(await readJsonBodySafely(c));
  if (!parsed.success) {
    return jsonGatewayError(c, 400, "INVALID_PAYLOAD", "Invalid Apple sign-in request");
  }
  try {
    assertStorefrontMatchesRegion(parsed.data.storefront_country_code, deps.regionCode);
    const result = await deps.sessionAuth.signInWithApple({
      identityToken: parsed.data.identity_token,
      authorizationCode: parsed.data.authorization_code,
      homeRegion: parsed.data.home_region,
    });
    return c.json(result);
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleDebugPasswordLogin(
  c: Context,
  deps: ClientGatewayRouteDeps,
): Promise<Response> {
  if (isProductionEnv() || deps.debugPasswordLogin === undefined) {
    return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Route not found");
  }
  const parsed = DebugPasswordLoginRequestSchema.safeParse(await readJsonBodySafely(c));
  if (!parsed.success) {
    return jsonGatewayError(c, 400, "INVALID_PAYLOAD", "Invalid login payload");
  }
  try {
    const result = await deps.debugPasswordLogin.login(parsed.data.email, parsed.data.password);
    return c.json(result);
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleLogout(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const token = extractBearerToken(c.req.raw.headers);
  if (token !== null) {
    await deps.sessionAuth.revokeBearerToken(token);
  }
  return c.json(ClientLogoutResponseSchema.parse({ logged_out: true }));
}

async function handleAccountMe(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  try {
    return c.json(await deps.accountService.getAccountMe(auth.client));
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleAccountPreferences(
  c: Context,
  deps: ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const rawBody = await readJsonBodySafely(c);
  try {
    return c.json(await deps.accountService.updatePreferences(auth.client, rawBody));
  } catch (err) {
    return handleGatewayError(c, err);
  }
}

async function handleAccountPosts(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const items = await deps.contentPort.listAccountPosts(auth.client.userId, deps.regionCode);
  return c.json(FeedPostsListResponseSchema.parse({ items: [...items] }));
}

async function handleAccountPostCanonical(
  c: Context,
  deps: ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const postId = c.req.param("postId")?.trim() ?? "";
  const canonical = await deps.contentPort.getAccountCanonicalPost(
    auth.client.userId,
    deps.regionCode,
    postId,
  );
  if (canonical === null) {
    return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Account post not found");
  }
  return c.json(ClientCanonicalPostSchema.parse(canonical));
}

async function handleFeedRecommended(c: Context, deps: ClientGatewayRouteDeps): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const items = await deps.contentPort.listRecommendedFeed(deps.regionCode);
  return c.json(FeedPostsListResponseSchema.parse({ items: [...items] }));
}

async function handleFeedPostCanonical(
  c: Context,
  deps: ClientGatewayRouteDeps,
): Promise<Response> {
  const auth = await authenticateSameRegion(c, deps.authVerifier, deps.regionCode);
  if ("errorResponse" in auth) {
    return auth.errorResponse;
  }
  const postId = c.req.param("postId")?.trim() ?? "";
  const canonical = await deps.contentPort.getRecommendedCanonicalPost(deps.regionCode, postId);
  if (canonical === null) {
    return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Feed post not found");
  }
  return c.json(ClientCanonicalPostSchema.parse(canonical));
}

export function registerClientGatewayRoutes(app: Hono, deps: ClientGatewayRouteDeps): void {
  app.post(CLIENT_ROUTE_BY_ID.auth_email_code_send.path, (c) => handleSendEmailCode(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.auth_email_code_verify.path, (c) => handleVerifyEmailCode(c, deps));
  app.post(CLIENT_ROUTE_BY_ID.auth_apple.path, (c) => handleAppleAuth(c, deps));

  if (
    !isProductionEnv() &&
    deps.enableDebugPasswordLogin === true &&
    deps.debugPasswordLogin !== undefined
  ) {
    app.post(CLIENT_ROUTE_BY_ID.auth_login.path, (c) => handleDebugPasswordLogin(c, deps));
  }

  app.post(CLIENT_ROUTE_BY_ID.auth_logout.path, (c) => handleLogout(c, deps));
  app.get(CLIENT_ROUTE_BY_ID.account_me.path, (c) => handleAccountMe(c, deps));
  app.patch(CLIENT_ROUTE_BY_ID.account_preferences.path, (c) => handleAccountPreferences(c, deps));
  app.get(CLIENT_ROUTE_BY_ID.account_posts.path, (c) => handleAccountPosts(c, deps));
  app.get(CLIENT_ROUTE_BY_ID.account_post_canonical.path, (c) =>
    handleAccountPostCanonical(c, deps),
  );
  app.get(CLIENT_ROUTE_BY_ID.feed_recommended.path, (c) => handleFeedRecommended(c, deps));
  app.get(CLIENT_ROUTE_BY_ID.feed_post_canonical.path, (c) => handleFeedPostCanonical(c, deps));
  registerV14ClientRoutes(app, {
    regionCode: deps.regionCode,
    authVerifier: deps.authVerifier,
    sessionAuth: deps.sessionAuth,
    authenticate: (c) => authenticateSameRegion(c, deps.authVerifier, deps.regionCode),
    extractBearerToken,
    errorJson: (c, status, code, message) => jsonGatewayError(c, status, code, message),
    ...(deps.verifyHmac !== undefined ? { verifyHmac: deps.verifyHmac } : {}),
    ...(deps.subscriptionSyncService !== undefined
      ? { subscriptionSyncService: deps.subscriptionSyncService }
      : {}),
    ...(deps.feedbackService !== undefined ? { feedbackService: deps.feedbackService } : {}),
    ...(deps.complaintsService !== undefined ? { complaintsService: deps.complaintsService } : {}),
    ...(deps.dataExportService !== undefined ? { dataExportService: deps.dataExportService } : {}),
    ...(deps.clientConfigService !== undefined
      ? { clientConfigService: deps.clientConfigService }
      : {}),
    ...(deps.diagnosticsIngestService !== undefined
      ? { diagnosticsIngestService: deps.diagnosticsIngestService }
      : {}),
  });
}
