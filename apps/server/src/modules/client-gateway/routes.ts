import crypto from "node:crypto";
import { CLIENT_ROUTE_BY_ID, type ErrorCode, type RegionCode } from "@pcr/contracts";
import type { Context, MiddlewareHandler } from "hono";
import { SessionAuthError } from "../../platform/db/uow.ts";
import {
  createContractRoute,
  jsonContractOk,
  type ServerOpenApiApp,
} from "../../platform/http/openapi-router.ts";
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

declare module "hono" {
  interface ContextVariableMap {
    authenticatedClient: AuthenticatedClient;
  }
}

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

export function createHeaderRegionGuardMiddleware(deployedRegion: RegionCode): MiddlewareHandler {
  return async (c, next) => {
    const headerRegion = c.req.raw.headers.get("x-region-code")?.trim();
    if (headerRegion && headerRegion !== deployedRegion) {
      return jsonGatewayError(
        c,
        403,
        "REGION_MISMATCH",
        `Header X-Region-Code ${headerRegion} does not match deployed region ${deployedRegion}`,
      );
    }
    await next();
    return undefined;
  };
}

export function createBearerAuthMiddleware(
  authVerifier: AuthVerifier,
  deployedRegion: RegionCode,
): MiddlewareHandler {
  return async (c, next) => {
    const auth = await authenticateSameRegion(c, authVerifier, deployedRegion);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    c.set("authenticatedClient", auth.client);
    await next();
    return undefined;
  };
}

export function createBearerAndHmacMiddleware(params: {
  readonly authVerifier: AuthVerifier;
  readonly deployedRegion: RegionCode;
  readonly verifyHmac?: (
    c: Context,
    client: AuthenticatedClient,
    rawBody: string,
  ) => Promise<Response | null>;
}): MiddlewareHandler {
  return async (c, next) => {
    const auth = await authenticateSameRegion(c, params.authVerifier, params.deployedRegion);
    if ("errorResponse" in auth) {
      return auth.errorResponse;
    }
    if (params.verifyHmac !== undefined) {
      // Read from a cloned Request so raw bytes are verified BEFORE Zod parses c.req.json().
      const rawBody = await c.req.raw.clone().text();
      const hmacErr = await params.verifyHmac(c, auth.client, rawBody);
      if (hmacErr !== null) {
        return hmacErr;
      }
    }
    c.set("authenticatedClient", auth.client);
    await next();
    return undefined;
  };
}

function handleGatewayError(c: Context, err: unknown): Response {
  if (err instanceof ClientGatewayError) {
    return jsonGatewayError(c, err.statusCode, err.errorCode, err.message);
  }
  return jsonGatewayError(c, 503, "SERVICE_UNAVAILABLE", "Gateway request failed");
}

function registerUnauthenticatedAuthRoutes(
  app: ServerOpenApiApp,
  deps: ClientGatewayRouteDeps,
): void {
  const regionGuard = createHeaderRegionGuardMiddleware(deps.regionCode);

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.auth_email_code_send, { middleware: [regionGuard] }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        assertStorefrontMatchesRegion(body.storefront_country_code, deps.regionCode);
        const result = await deps.emailCodeService.sendCode(body.email, body.home_region);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_email_code_send, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.auth_email_code_verify, { middleware: [regionGuard] }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        assertStorefrontMatchesRegion(body.storefront_country_code, deps.regionCode);
        const result = await deps.emailCodeService.verifyCode(
          body.email,
          body.code,
          body.home_region,
        );
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_email_code_verify, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.auth_apple, { middleware: [regionGuard] }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        assertStorefrontMatchesRegion(body.storefront_country_code, deps.regionCode);
        const result = await deps.sessionAuth.signInWithApple({
          identityToken: body.identity_token,
          authorizationCode: body.authorization_code,
          homeRegion: body.home_region,
        });
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_apple, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    },
  );

  if (
    !isProductionEnv() &&
    deps.enableDebugPasswordLogin === true &&
    deps.debugPasswordLogin !== undefined
  ) {
    const debugLogin = deps.debugPasswordLogin;
    app.openapi(createContractRoute(CLIENT_ROUTE_BY_ID.auth_login), async (c) => {
      if (isProductionEnv()) {
        return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Route not found");
      }
      const body = c.req.valid("json");
      try {
        const result = await debugLogin.login(body.email, body.password);
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_login, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    });
  }
}

function registerAuthenticatedAccountAndFeedRoutes(
  app: ServerOpenApiApp,
  deps: ClientGatewayRouteDeps,
  bearerAuth: MiddlewareHandler,
): void {
  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.auth_logout, { middleware: [bearerAuth] }),
    async (c) => {
      const token = extractBearerToken(c.req.raw.headers);
      if (token !== null) {
        await deps.sessionAuth.revokeBearerToken(token);
      }
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.auth_logout, { logged_out: true });
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_me, { middleware: [bearerAuth] }),
    async (c) => {
      try {
        const result = await deps.accountService.getAccountMe(c.get("authenticatedClient"));
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_me, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_preferences, { middleware: [bearerAuth] }),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const result = await deps.accountService.updatePreferences(
          c.get("authenticatedClient"),
          body,
        );
        return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_preferences, result);
      } catch (err) {
        return handleGatewayError(c, err);
      }
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_posts, { middleware: [bearerAuth] }),
    async (c) => {
      const client = c.get("authenticatedClient");
      const items = await deps.contentPort.listAccountPosts(client.userId, deps.regionCode);
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_posts, { items: [...items] });
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.account_post_canonical, { middleware: [bearerAuth] }),
    async (c) => {
      const client = c.get("authenticatedClient");
      const { postId } = c.req.valid("param");
      const canonical = await deps.contentPort.getAccountCanonicalPost(
        client.userId,
        deps.regionCode,
        postId.trim(),
      );
      if (canonical === null) {
        return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Account post not found");
      }
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.account_post_canonical, canonical);
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.feed_recommended, { middleware: [bearerAuth] }),
    async (c) => {
      const items = await deps.contentPort.listRecommendedFeed(deps.regionCode);
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.feed_recommended, { items: [...items] });
    },
  );

  app.openapi(
    createContractRoute(CLIENT_ROUTE_BY_ID.feed_post_canonical, { middleware: [bearerAuth] }),
    async (c) => {
      const { postId } = c.req.valid("param");
      const canonical = await deps.contentPort.getRecommendedCanonicalPost(
        deps.regionCode,
        postId.trim(),
      );
      if (canonical === null) {
        return jsonGatewayError(c, 404, "RESOURCE_NOT_FOUND", "Feed post not found");
      }
      return jsonContractOk(c, CLIENT_ROUTE_BY_ID.feed_post_canonical, canonical);
    },
  );
}

export function registerClientGatewayRoutes(
  app: ServerOpenApiApp,
  deps: ClientGatewayRouteDeps,
): void {
  const bearerAuth = createBearerAuthMiddleware(deps.authVerifier, deps.regionCode);
  const bearerAndHmac = createBearerAndHmacMiddleware({
    authVerifier: deps.authVerifier,
    deployedRegion: deps.regionCode,
    ...(deps.verifyHmac !== undefined ? { verifyHmac: deps.verifyHmac } : {}),
  });

  registerUnauthenticatedAuthRoutes(app, deps);
  registerAuthenticatedAccountAndFeedRoutes(app, deps, bearerAuth);

  registerV14ClientRoutes(app, {
    regionCode: deps.regionCode,
    authVerifier: deps.authVerifier,
    sessionAuth: deps.sessionAuth,
    bearerAuth,
    bearerAndHmac,
    extractBearerToken,
    errorJson: (c, status, code, message) => jsonGatewayError(c, status, code, message),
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
