import type { RegionCode, SubscriptionTier } from "@/types/workbench";

const utf8Encoder = new TextEncoder();

export const DEFAULT_REGION_HMAC_SECRETS: Readonly<Record<RegionCode, string>> = {
  "CN-Region": "pcr_cn_payload_hmac_secret_v26",
  "Global-Region": "pcr_global_payload_hmac_secret_v26",
};

export const DEFAULT_REGION_AUTH_SECRETS: Readonly<Record<RegionCode, string>> = {
  "CN-Region": "pcr_cn_region_issuer_secret_v26_isolated",
  "Global-Region": "pcr_global_region_issuer_secret_v26_isolated",
};

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) {
    out += b.toString(16).padStart(2, "0");
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomHex(byteCount: number): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Hex(rawText: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8Encoder.encode(rawText));
  return bytesToHex(new Uint8Array(digest));
}

export async function computeUnitSha256Hex(
  unitId: string,
  authorId: string,
  cleanText: string,
): Promise<string> {
  return sha256Hex(`${unitId}||${authorId}||${cleanText}`);
}

export async function signHmacSha256Hex(secret: string, message: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    utf8Encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, utf8Encoder.encode(message));
  return bytesToHex(new Uint8Array(signature));
}

export function buildSixLineCanonicalPayload(params: {
  method: string;
  path: string;
  regionCode: RegionCode;
  timestampSec: number;
  nonce: string;
  rawBodyText: string;
}): string {
  return [
    params.method.toUpperCase(),
    params.path,
    params.regionCode,
    String(params.timestampSec),
    params.nonce,
    params.rawBodyText,
  ].join("\n");
}

export async function signFallbackBearerToken(params: {
  accountId: string;
  homeRegion: RegionCode;
  subscriptionTier: SubscriptionTier;
  ttlSec?: number;
}): Promise<string> {
  const expSec = Math.floor(Date.now() / 1000) + (params.ttlSec ?? 86_400 * 30);
  const claimsJson = JSON.stringify({
    sub: params.accountId,
    home_region: params.homeRegion,
    tier: params.subscriptionTier,
    exp_sec: expSec,
  });
  const payloadB64 = toBase64Url(utf8Encoder.encode(claimsJson));
  const sigHex = await signHmacSha256Hex(
    DEFAULT_REGION_AUTH_SECRETS[params.homeRegion],
    payloadB64,
  );
  return `${payloadB64}.${sigHex}`;
}

export interface SignedBffHeadersInput {
  method: string;
  pathWithQuery: string;
  regionCode: RegionCode;
  rawBodyText: string;
  accessToken: string;
  hmacSigningKey?: string;
}

export async function buildSignedBffHeaders(
  input: SignedBffHeadersInput,
): Promise<Record<string, string>> {
  const qIdx = input.pathWithQuery.indexOf("?");
  const canonicalPath = qIdx >= 0 ? input.pathWithQuery.slice(0, qIdx) : input.pathWithQuery;
  const timestampSec = Math.floor(Date.now() / 1000);
  const nonce = `nonce_${randomHex(12)}`;
  const traceId = `trc_${randomHex(8)}`;
  const hmacSecret =
    input.hmacSigningKey && input.hmacSigningKey.trim().length > 0
      ? input.hmacSigningKey
      : DEFAULT_REGION_HMAC_SECRETS[input.regionCode];

  const canonical = buildSixLineCanonicalPayload({
    method: input.method,
    path: canonicalPath,
    regionCode: input.regionCode,
    timestampSec,
    nonce,
    rawBodyText: input.rawBodyText,
  });
  const hmacHex = await signHmacSha256Hex(hmacSecret, canonical);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.accessToken}`,
    "X-Trace-ID": traceId,
    "X-Region-Code": input.regionCode,
    "X-Timestamp": String(timestampSec),
    "X-Nonce": nonce,
    "X-Device-Attest": "attest_workbench_web_v30",
    "X-Payload-HMAC": hmacHex,
  };
  if (input.rawBodyText.length > 0) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}
