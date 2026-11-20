import {
  type BffError,
  type OrchestrateRequest,
  OrchestrateRequestSchema,
  type RegionCode,
  RegionCodeSchema,
  type Result,
  checkDensityTierEntitlement,
} from "../domain/contracts";
import type {
  AuthTokenPort,
  AuthenticatedPrincipal,
  DeviceAttestPort,
  PayloadHmacPort,
  ReplayNoncePort,
} from "../ports";

export interface SecurityGateDeps {
  readonly deployRegion: RegionCode;
  readonly authTokenPort: AuthTokenPort;
  readonly deviceAttestPort: DeviceAttestPort;
  readonly payloadHmacPort: PayloadHmacPort;
  readonly replayNoncePort: ReplayNoncePort;
  readonly nonceWindowSec: number;
  readonly nowEpochMs: () => number;
}

export interface VerifiedGatewayContext {
  readonly traceId: string;
  readonly regionCode: RegionCode;
  readonly principal: AuthenticatedPrincipal;
}

export interface VerifiedOrchestrateInput {
  readonly context: VerifiedGatewayContext;
  readonly request: OrchestrateRequest;
}

function makeError(
  status: BffError["status"],
  errorCode: string,
  message: string,
  traceId: string,
): Result<never, BffError> {
  return {
    ok: false,
    error: {
      status,
      error_code: errorCode,
      message,
      trace_id: traceId,
    },
  };
}

export function extractSanitizedTraceId(headerVal: string | undefined): string {
  const trimmed = (headerVal ?? "").trim();
  if (trimmed.length >= 8 && trimmed.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return trimmed;
  }
  return "invalid_trace_id";
}

export async function verifySignedGatewayRequest(
  deps: SecurityGateDeps,
  params: {
    readonly method: string;
    readonly path: string;
    readonly headers: ReadonlyMap<string, string | undefined>;
    readonly rawBodyText: string;
  },
): Promise<Result<VerifiedGatewayContext, BffError>> {
  const rawTrace = params.headers.get("x-trace-id");
  const traceId = extractSanitizedTraceId(rawTrace);
  if (traceId === "invalid_trace_id") {
    return makeError(
      400,
      "INVALID_TRACE_ID",
      "X-Trace-ID header is missing or malformed.",
      traceId,
    );
  }

  // Note: Client IP headers (e.g. X-Forwarded-For / CF-Connecting-IP) are intentionally ignored.
  const regionHeader = params.headers.get("x-region-code");
  const parsedRegion = RegionCodeSchema.safeParse(regionHeader);
  if (!parsedRegion.success) {
    return makeError(
      400,
      "INVALID_REGION_HEADER",
      "X-Region-Code header is missing or invalid.",
      traceId,
    );
  }
  if (parsedRegion.data !== deps.deployRegion) {
    return makeError(
      403,
      "HOME_REGION_MISMATCH",
      "Account home_region must route to its bound regional gateway.",
      traceId,
    );
  }

  const nowMs = deps.nowEpochMs();
  const authResult = await deps.authTokenPort.verifyBearerToken(
    params.headers.get("authorization"),
    deps.deployRegion,
    traceId,
    nowMs,
  );
  if (!authResult.ok) {
    return authResult;
  }

  const attestResult = await deps.deviceAttestPort.verifyAttestation(
    params.headers.get("x-device-attest"),
    traceId,
  );
  if (!attestResult.ok) {
    return attestResult;
  }

  const hmacResult = await deps.payloadHmacPort.verifyPayloadHmac({
    method: params.method,
    path: params.path,
    regionCode: parsedRegion.data,
    timestampSecHeader: params.headers.get("x-timestamp"),
    nonceHeader: params.headers.get("x-nonce"),
    hmacHeader: params.headers.get("x-payload-hmac"),
    rawBodyText: params.rawBodyText,
    traceId,
  });
  if (!hmacResult.ok) {
    return hmacResult;
  }

  const nonceResult = await deps.replayNoncePort.consumeNonceOnce({
    regionCode: parsedRegion.data,
    nonce: hmacResult.value.nonce,
    timestampSec: hmacResult.value.timestampSec,
    nowEpochMs: nowMs,
    windowSec: deps.nonceWindowSec,
    traceId,
  });
  if (!nonceResult.ok) {
    return nonceResult;
  }

  return {
    ok: true,
    value: {
      traceId,
      regionCode: parsedRegion.data,
      principal: authResult.value,
    },
  };
}

export async function verifyOrchestrateGatewayRequest(
  deps: SecurityGateDeps,
  params: {
    readonly headers: ReadonlyMap<string, string | undefined>;
    readonly rawBodyText: string;
  },
): Promise<Result<VerifiedOrchestrateInput, BffError>> {
  const secResult = await verifySignedGatewayRequest(deps, {
    method: "POST",
    path: "/v2/streams/orchestrate",
    headers: params.headers,
    rawBodyText: params.rawBodyText,
  });
  if (!secResult.ok) {
    return secResult;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(params.rawBodyText);
  } catch {
    return makeError(
      400,
      "INVALID_CONTRACT_PAYLOAD",
      "Request body is not valid JSON.",
      secResult.value.traceId,
    );
  }

  const parsedPayload = OrchestrateRequestSchema.safeParse(parsedJson);
  if (!parsedPayload.success) {
    return makeError(
      400,
      "INVALID_CONTRACT_PAYLOAD",
      "Request payload failed strict contract validation.",
      secResult.value.traceId,
    );
  }

  const tierCheck = checkDensityTierEntitlement(
    secResult.value.principal.subscriptionTier,
    parsedPayload.data.director_prefs.density_tier,
  );
  if (!tierCheck.ok) {
    return makeError(
      403,
      tierCheck.error,
      "DEEP density requires PRO subscription.",
      secResult.value.traceId,
    );
  }

  return {
    ok: true,
    value: {
      context: secResult.value,
      request: parsedPayload.data,
    },
  };
}
