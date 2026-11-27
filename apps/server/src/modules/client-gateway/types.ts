import type { ErrorCode, RegionCode, TierCode } from "@pcr/contracts";

export interface AuthenticatedClient {
  readonly userId: string;
  readonly sessionId: string;
  readonly regionCode: RegionCode;
  readonly supportCode: string;
  readonly accountScopeHash: string;
  readonly billingPeriodKey: string;
  readonly tier: TierCode;
  readonly requestSigningKey?: string;
}

export interface AuthVerifier {
  verifyBearerToken(
    token: string,
    reqMeta: { readonly method: string; readonly path: string; readonly headers: Headers },
  ): Promise<AuthenticatedClient>;
}

export type ClientGatewayHttpStatus = 400 | 401 | 402 | 403 | 404 | 409 | 429 | 503;

export class ClientGatewayError extends Error {
  readonly statusCode: ClientGatewayHttpStatus;
  readonly errorCode: ErrorCode;

  constructor(statusCode: ClientGatewayHttpStatus, errorCode: ErrorCode, message: string) {
    super(message);
    this.name = "ClientGatewayError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const appEnv = env.APP_ENV?.trim().toLowerCase();
  return nodeEnv === "production" || appEnv === "production";
}
