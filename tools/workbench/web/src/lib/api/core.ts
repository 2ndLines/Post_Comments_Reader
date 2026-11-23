import { asRecord, asString } from "@/lib/api-normalizers";
import { buildSignedBffHeaders, signFallbackBearerToken } from "@/lib/crypto-signer";
import type { RegionCode, WorkbenchUserAccount } from "@/types/workbench";

export class WorkbenchApiError extends Error {
  public readonly httpStatus: number;
  public readonly errorCode: string;
  public readonly traceId: string;

  constructor(httpStatus: number, errorCode: string, message: string, traceId = "") {
    super(message);
    this.name = "WorkbenchApiError";
    this.httpStatus = httpStatus;
    this.errorCode = errorCode;
    this.traceId = traceId;
  }
}

function extractDetailString(detail: unknown): string {
  if (typeof detail === "string") {
    return detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        const rec = asRecord(item);
        const loc = Array.isArray(rec.loc) ? rec.loc.join(".") : "";
        const msg = asString(rec.msg, JSON.stringify(item));
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join("; ");
  }
  return "";
}

export async function parseErrorFromResponse(resp: Response): Promise<WorkbenchApiError> {
  let errorCode = `HTTP_${resp.status}`;
  let message = `HTTP ${resp.status} ${resp.statusText}`;
  let traceId = "";
  try {
    const body = asRecord(await resp.json());
    errorCode = asString(body.error_code || body.code, errorCode);
    const detail = extractDetailString(body.detail);
    message = asString(body.message || body.error_detail || detail, message);
    traceId = asString(body.trace_id, "");
  } catch {
    // non-json error response
  }
  return new WorkbenchApiError(resp.status, errorCode, message, traceId);
}

export async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const resp = await fetch(path, { ...init, headers });
  if (!resp.ok) {
    throw await parseErrorFromResponse(resp);
  }
  return (await resp.json()) as T;
}

export async function resolveAccountSessionHeaders(params: {
  account: WorkbenchUserAccount;
  method: string;
  pathWithQuery: string;
  rawBodyText: string;
  regionOverride?: RegionCode;
}): Promise<Record<string, string>> {
  const effectiveRegion = params.regionOverride ?? params.account.homeRegion;
  const accessToken =
    params.account.session?.accessToken ||
    (await signFallbackBearerToken({
      accountId: params.account.accountId,
      homeRegion: params.account.homeRegion,
      subscriptionTier: params.account.subscriptionTier,
    }));

  return buildSignedBffHeaders({
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    regionCode: effectiveRegion,
    rawBodyText: params.rawBodyText,
    accessToken,
    hmacSigningKey: params.account.session?.hmacSigningKey,
  });
}

export async function requestSignedJson<T>(params: {
  account: WorkbenchUserAccount;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  payload?: unknown;
  regionOverride?: RegionCode;
}): Promise<{ status: number; data: T; latencyMs: number }> {
  const rawBodyText = params.payload !== undefined ? JSON.stringify(params.payload) : "";
  const signedHeaders = await resolveAccountSessionHeaders({
    account: params.account,
    method: params.method,
    pathWithQuery: params.path,
    rawBodyText,
    regionOverride: params.regionOverride,
  });
  const startedMs = performance.now();
  const resp = await fetch(params.path, {
    method: params.method,
    headers: signedHeaders,
    ...(rawBodyText.length > 0 ? { body: rawBodyText } : {}),
  });
  const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
  if (!resp.ok) {
    throw await parseErrorFromResponse(resp);
  }
  const data = (await resp.json()) as T;
  return { status: resp.status, data, latencyMs };
}

export interface ServiceHealthStatus {
  bffOk: boolean;
  orchestratorOk: boolean;
  checkedAtMs: number;
  detailMessage: string;
}

export async function probeServicesHealth(): Promise<ServiceHealthStatus> {
  let bffOk = false;
  let orchestratorOk = false;
  const notes: string[] = [];
  try {
    const bffResp = await fetch("/healthz");
    bffOk = bffResp.ok;
    if (!bffOk) {
      notes.push(`BFF HTTP ${bffResp.status}`);
    }
  } catch {
    notes.push("BFF(8787) 未启动");
  }
  if (bffOk) {
    try {
      const orchResp = await fetch("/v2/ops/orchestrator/healthz");
      orchestratorOk = orchResp.ok;
      if (!orchestratorOk) {
        notes.push(`Orchestrator HTTP ${orchResp.status}`);
      }
    } catch {
      notes.push("Orchestrator(8788) 未连通");
    }
  }
  return {
    bffOk,
    orchestratorOk,
    checkedAtMs: Date.now(),
    detailMessage: notes.join(" · "),
  };
}
