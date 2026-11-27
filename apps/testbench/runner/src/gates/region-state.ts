import { type RegionCode, RegionCodeSchema } from "@pcr/contracts";

const ALL_REGIONS: readonly RegionCode[] = ["CN-Region", "Global-Region"];

function parseRegionAliasToken(raw: string): RegionCode | null {
  const trimmed = raw.trim();
  if (trimmed === "cn" || trimmed === "CN-Region") {
    return "CN-Region";
  }
  if (trimmed === "intl" || trimmed === "Global-Region") {
    return "Global-Region";
  }
  const parsed = RegionCodeSchema.safeParse(trimmed);
  return parsed.success ? parsed.data : null;
}

export function resolveEnabledRegions(explicit?: readonly RegionCode[]): readonly RegionCode[] {
  if (explicit !== undefined) {
    return [...new Set(explicit)];
  }
  const envVal = process.env.PCR_TESTBENCH_ENABLED_REGIONS?.trim();
  if (!envVal) {
    return ALL_REGIONS;
  }
  const parsed: RegionCode[] = [];
  for (const part of envVal.split(",")) {
    const code = parseRegionAliasToken(part);
    if (code !== null && !parsed.includes(code)) {
      parsed.push(code);
    }
  }
  return parsed;
}

export function isRegionEnabled(
  regionCode: RegionCode,
  enabledRegions: readonly RegionCode[],
): boolean {
  return enabledRegions.includes(regionCode);
}
