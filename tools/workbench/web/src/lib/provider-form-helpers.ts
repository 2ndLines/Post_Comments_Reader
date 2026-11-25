import {
  GLOBAL_ONLY_VENDOR_KEYS,
  type ProviderAccountView,
  type UnifiedVendorCatalogEntry,
  VENDOR_REGION_SCOPES,
  type VendorRegionScope,
} from "@/types/workbench";

export interface ProviderSavePayloadDraft {
  id?: string;
  vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  api_key?: string;
  app_id?: string;
  group_id?: string;
  default_llm_base_url?: string;
  default_tts_base_url?: string;
}

export function resolveAllowedRegionsForVendor(vendorKey: string): readonly VendorRegionScope[] {
  return GLOBAL_ONLY_VENDOR_KEYS.has(vendorKey.toLowerCase())
    ? ["Global-Region"]
    : VENDOR_REGION_SCOPES;
}

export function isOpenAiCompatibleVendor(tpl: UnifiedVendorCatalogEntry | null): boolean {
  if (!tpl) {
    return false;
  }
  return tpl.default_llm_protocol === "openai_compatible";
}

export function resolveInitialBaseUrl(
  tpl: UnifiedVendorCatalogEntry | null,
  editing: ProviderAccountView | null,
): string {
  if (editing) {
    return editing.default_llm_base_url || editing.default_tts_base_url || "";
  }
  return tpl?.default_llm_base_url || tpl?.default_tts_base_url || "";
}

export function buildProviderSavePayload(params: {
  editingId?: string;
  vendorKey: string;
  displayName: string;
  region: VendorRegionScope;
  apiKey: string;
  appId: string;
  groupId: string;
  baseUrl: string;
  preservedTtsBaseUrl: string;
  supportsLlm: boolean;
}): ProviderSavePayloadDraft {
  const trimmedUrl = params.baseUrl.trim();
  const payload: ProviderSavePayloadDraft = {
    vendor_key: params.vendorKey,
    display_name: params.displayName.trim(),
    region: params.region,
    ...(params.supportsLlm
      ? {
          default_llm_base_url: trimmedUrl,
          ...(params.preservedTtsBaseUrl
            ? { default_tts_base_url: params.preservedTtsBaseUrl }
            : {}),
        }
      : { default_tts_base_url: trimmedUrl }),
  };
  if (params.editingId) {
    payload.id = params.editingId;
  }
  if (params.apiKey.trim()) {
    payload.api_key = params.apiKey.trim();
  }
  if (params.appId.trim()) {
    payload.app_id = params.appId.trim();
  }
  if (params.groupId.trim()) {
    payload.group_id = params.groupId.trim();
  }
  return payload;
}

export function countReadyByRegion<
  T extends {
    enabled: boolean;
    region: string;
    has_api_key: boolean;
    linked_llm_vendor_id?: string | null;
  },
>(
  items: readonly T[],
): { enabled: number; cnReady: number; globalReady: number; missingKey: number } {
  let enabled = 0;
  let cnReady = 0;
  let globalReady = 0;
  let missingKey = 0;
  for (const item of items) {
    if (!item.enabled) {
      continue;
    }
    enabled += 1;
    const hasKey = item.has_api_key || Boolean(item.linked_llm_vendor_id);
    if (!hasKey) {
      missingKey += 1;
    }
    if (item.region === "ALL-Regions") {
      cnReady += 1;
      globalReady += 1;
    } else if (item.region === "CN-Region") {
      cnReady += 1;
    } else {
      globalReady += 1;
    }
  }
  return { enabled, cnReady, globalReady, missingKey };
}
