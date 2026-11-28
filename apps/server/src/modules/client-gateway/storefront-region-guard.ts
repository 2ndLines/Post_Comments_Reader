import type { RegionCode } from "@pcr/contracts";
import { ClientGatewayError } from "./types.ts";

const MAINLAND_CHINA_STOREFRONT_CODES = new Set(["CN", "CHN"]);
const STOREFRONT_CODE_RE = /^[A-Z]{2,3}$/;

export function normalizeStorefrontCountryCode(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized.length === 0) {
    return null;
  }
  return normalized;
}

export function isMainlandChinaStorefront(raw: string | undefined): boolean {
  const normalized = normalizeStorefrontCountryCode(raw);
  return normalized !== null && MAINLAND_CHINA_STOREFRONT_CODES.has(normalized);
}

/**
 * Enforces App Store storefront region alignment per PRD IOS-AUTH-04 / U14.
 * When storefrontCountryCode is absent or empty, allow the request without blocking.
 * Mainland China ("CN" / "CHN") is allowed only in "CN-Region"; all other storefronts
 * are allowed only in "Global-Region".
 */
export function assertStorefrontMatchesRegion(
  storefrontCountryCode: string | undefined,
  deployedRegion: RegionCode,
): void {
  const normalized = normalizeStorefrontCountryCode(storefrontCountryCode);
  if (normalized === null) {
    return;
  }
  if (!STOREFRONT_CODE_RE.test(normalized)) {
    throw new ClientGatewayError(
      400,
      "INVALID_PAYLOAD",
      "Invalid App Store storefront country code format",
    );
  }
  const isChinaStorefront = MAINLAND_CHINA_STOREFRONT_CODES.has(normalized);
  if (deployedRegion === "CN-Region" && !isChinaStorefront) {
    throw new ClientGatewayError(
      403,
      "REGION_MISMATCH",
      `Storefront ${normalized} does not match deployed region ${deployedRegion}`,
    );
  }
  if (deployedRegion === "Global-Region" && isChinaStorefront) {
    throw new ClientGatewayError(
      403,
      "REGION_MISMATCH",
      `Storefront ${normalized} does not match deployed region ${deployedRegion}`,
    );
  }
}
