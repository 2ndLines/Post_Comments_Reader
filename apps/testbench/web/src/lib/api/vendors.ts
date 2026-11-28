import type { RegionCode } from "@/lib/testbench-types.ts";
import { buildTestbenchHeaders } from "./run.ts";

export type VendorCapabilityDto = "llm" | "tts" | "asr";
export type LlmProtocolDto = "openai_compatible" | "anthropic" | "gemini";
export type TtsProtocolDto = "openai_compatible" | "tts_http" | "tts_ws";
export type AsrProtocolDto = "openai_compatible" | "asr_http";
export type TtsBillingModeDto = "PER_10K_CHARS" | "PER_1M_TOKENS" | "PER_MINUTE_AUDIO";
export type CurrencyCodeDto = "CNY" | "USD";

export interface LlmVendorItemDto {
  readonly provider_id: string;
  readonly model_id: string;
  readonly currency: CurrencyCodeDto;
  readonly input_micros_per_1m_tokens: number;
  readonly cached_input_micros_per_1m_tokens: number;
  readonly output_micros_per_1m_tokens: number;
  readonly protocol?: LlmProtocolDto;
  readonly endpoint?: string;
  readonly api_key_env_var?: string;
  readonly enabled?: boolean;
}

export interface UnitVendorItemDto {
  readonly provider_id: string;
  readonly model_id: string;
  readonly currency: CurrencyCodeDto;
  readonly billing_mode: TtsBillingModeDto;
  readonly unit_price_micros: number;
  readonly protocol?: TtsProtocolDto | AsrProtocolDto;
  readonly endpoint?: string;
  readonly api_key_env_var?: string;
  readonly enabled?: boolean;
}

export interface VendorPricingConfigDto {
  readonly schema_version: "1";
  readonly region_code: RegionCode;
  readonly usd_to_cny_rate: number;
  readonly llm_vendors: readonly LlmVendorItemDto[];
  readonly tts_vendors: readonly UnitVendorItemDto[];
  readonly asr_vendors?: readonly UnitVendorItemDto[];
}

export interface LocalSecretStatusDto {
  readonly env_var: string;
  readonly configured: boolean;
  readonly source: "local_file" | "process_env" | "missing";
  readonly masked_tail: string | null;
}

export interface LocalVendorsResponseDto {
  readonly region_code: RegionCode;
  readonly relative_path: string;
  readonly secrets_file_name?: string;
  readonly can_edit_local?: boolean;
  readonly config: VendorPricingConfigDto;
  readonly secrets: readonly LocalSecretStatusDto[];
}

export interface VendorProbeResultDto {
  readonly ok: boolean;
  readonly mode: "mock" | "live";
  readonly capability: VendorCapabilityDto;
  readonly provider_id: string;
  readonly model_id: string;
  readonly protocol: string;
  readonly endpoint_host: string;
  readonly secret_source: "inline" | "local_file" | "process_env" | "missing";
  readonly http_status: number | null;
  readonly latency_ms: number;
  readonly error_code: string | null;
  readonly detail: string;
  readonly checked_at_epoch_ms: number;
}

async function parseVendorJson<T>(res: Response): Promise<T> {
  const payload = (await res.json()) as T & { error_code?: string; message?: string };
  if (!res.ok) {
    throw new Error(
      `${payload.error_code ?? `HTTP_${res.status}`}: ${payload.message ?? "请求失败"}`,
    );
  }
  return payload;
}

export async function fetchRegionVendors(
  regionCode: RegionCode,
  isLocal: boolean,
): Promise<LocalVendorsResponseDto> {
  const encodedRegion = encodeURIComponent(regionCode);
  if (isLocal) {
    const res = await fetch(`/local/vendors?region=${encodedRegion}`, {
      headers: buildTestbenchHeaders(),
    });
    return parseVendorJson<LocalVendorsResponseDto>(res);
  }
  const res = await fetch(`/api/v1/vendors/catalog?region=${encodedRegion}`, {
    headers: buildTestbenchHeaders(),
  });
  const catalog = await parseVendorJson<{
    readonly region_code: RegionCode;
    readonly relative_path: string;
    readonly can_edit_local: boolean;
    readonly config: VendorPricingConfigDto;
  }>(res);
  return { ...catalog, secrets: [] };
}

export async function updateLocalVendorSecrets(
  updates: Readonly<Record<string, string | null>>,
): Promise<{ readonly updated: boolean; readonly secrets: readonly LocalSecretStatusDto[] }> {
  const res = await fetch("/local/vendors/secrets", {
    method: "PUT",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ updates }),
  });
  return parseVendorJson<{
    readonly updated: boolean;
    readonly secrets: readonly LocalSecretStatusDto[];
  }>(res);
}

export async function runLocalVendorProbe(input: {
  readonly region_code: RegionCode;
  readonly capability: VendorCapabilityDto;
  readonly provider_id: string;
  readonly model_id: string;
  readonly protocol: string;
  readonly endpoint: string;
  readonly api_key_env_var?: string;
  readonly mode: "mock" | "live";
}): Promise<VendorProbeResultDto> {
  const res = await fetch("/local/vendor-probe", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(input),
  });
  return parseVendorJson<VendorProbeResultDto>(res);
}

export async function exportVendorPricingYaml(input: {
  readonly relative_path: string;
  readonly yaml_content: string;
}): Promise<{
  readonly written_path: string;
  readonly sha256: string;
  readonly written_bytes: number;
}> {
  const res = await fetch("/local/export-to-config", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      domain: "vendor_pricing",
      relative_path: input.relative_path,
      yaml_content: input.yaml_content,
    }),
  });
  return parseVendorJson<{
    readonly written_path: string;
    readonly sha256: string;
    readonly written_bytes: number;
  }>(res);
}

function formatOptionalMetaLines(item: {
  readonly protocol?: string;
  readonly endpoint?: string;
  readonly api_key_env_var?: string;
  readonly enabled?: boolean;
}): string[] {
  const lines: string[] = [];
  if (item.protocol) lines.push(`    protocol: ${item.protocol}`);
  if (item.endpoint) lines.push(`    endpoint: ${item.endpoint}`);
  if (item.api_key_env_var) lines.push(`    api_key_env_var: ${item.api_key_env_var}`);
  if (item.enabled !== undefined) lines.push(`    enabled: ${item.enabled ? "true" : "false"}`);
  return lines;
}

export function serializeVendorPricingToYaml(config: VendorPricingConfigDto): string {
  const lines: string[] = [
    `schema_version: "${config.schema_version}"`,
    `region_code: ${config.region_code}`,
    `usd_to_cny_rate: ${config.usd_to_cny_rate}`,
    "llm_vendors:",
  ];
  for (const item of config.llm_vendors) {
    lines.push(
      `  - provider_id: ${item.provider_id}`,
      `    model_id: ${item.model_id}`,
      `    currency: ${item.currency}`,
      `    input_micros_per_1m_tokens: ${item.input_micros_per_1m_tokens}`,
      `    cached_input_micros_per_1m_tokens: ${item.cached_input_micros_per_1m_tokens}`,
      `    output_micros_per_1m_tokens: ${item.output_micros_per_1m_tokens}`,
      ...formatOptionalMetaLines(item),
    );
  }
  lines.push("tts_vendors:");
  for (const item of config.tts_vendors) {
    lines.push(
      `  - provider_id: ${item.provider_id}`,
      `    model_id: ${item.model_id}`,
      `    currency: ${item.currency}`,
      `    billing_mode: ${item.billing_mode}`,
      `    unit_price_micros: ${item.unit_price_micros}`,
      ...formatOptionalMetaLines(item),
    );
  }
  if (config.asr_vendors && config.asr_vendors.length > 0) {
    lines.push("asr_vendors:");
    for (const item of config.asr_vendors) {
      lines.push(
        `  - provider_id: ${item.provider_id}`,
        `    model_id: ${item.model_id}`,
        `    currency: ${item.currency}`,
        `    billing_mode: ${item.billing_mode}`,
        `    unit_price_micros: ${item.unit_price_micros}`,
        ...formatOptionalMetaLines(item),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
