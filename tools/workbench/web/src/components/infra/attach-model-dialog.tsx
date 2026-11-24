import {
  LanguageChipsEditor,
  LlmBillingFields,
  LlmRoleSelector,
  TtsBillingFields,
  TtsVoiceLibraryEditor,
} from "@/components/infra/attach-model-sections";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  WorkbenchApiError,
  apiAttachProviderModel,
  apiAuditionProviderModel,
  apiDiscoverProviderModels,
  apiDiscoverProviderVoices,
  apiProbeProviderModel,
} from "@/lib/api-client";
import { resolveAuditionPlayableUrl } from "@/lib/formatters";
import {
  LLM_PROTOCOL_LABELS,
  REGION_LABELS,
  TTS_CATEGORY_LABELS,
  TTS_PROTOCOL_LABELS,
} from "@/lib/ui-labels";
import {
  LLM_PROTOCOLS_BY_REGION,
  type LlmBillingConfig,
  type LlmInferenceParams,
  type LlmProtocolKind,
  type LlmRoleSlot,
  type LlmVendorInstance,
  type ModelCapabilityKind,
  type ProviderAccountView,
  type RegionCode,
  type StoredModelMetadata,
  TTS_PROTOCOLS_BY_REGION,
  TTS_VENDOR_CATEGORIES,
  type TtsBillingConfig,
  type TtsPresetVoiceOption,
  type TtsProtocolKind,
  type TtsVendorCategory,
  type TtsVendorInstance,
  VOICE_SLOTS,
} from "@/types/workbench";
import { Activity, AudioLines, Cpu, RefreshCw, Sparkles, Volume2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const DEFAULT_LLM_BILLING: LlmBillingConfig = {
  currency: "CNY",
  billing_mode: "PER_1M_TOKENS",
  input_price_per_1m_tokens: 1.0,
  cached_input_price_per_1m_tokens: 0.2,
  output_price_per_1m_tokens: 2.0,
  price_per_call: 0,
};

const DEFAULT_LLM_INFERENCE: LlmInferenceParams = {
  temperature: 0.2,
  top_p: 0.95,
  max_tokens: 4096,
  thinking_mode: "disabled",
  thinking_budget_tokens: 0,
  seed: null,
};

const DEFAULT_TTS_BILLING: TtsBillingConfig = {
  currency: "CNY",
  billing_mode: "PER_10K_CHARS",
  price_rate: 1.0,
};

interface AttachDraftState {
  capability: ModelCapabilityKind;
  modelId: string;
  displayName: string;
  llmProtocol: LlmProtocolKind;
  ttsProtocol: TtsProtocolKind;
  ttsCategory: TtsVendorCategory;
  baseUrl: string;
  enabled: boolean;
  priority: number;
  timeoutMs: number;
  roles: LlmRoleSlot[];
  supportedLanguages: string[];
  llmBilling: LlmBillingConfig;
  inferenceParams: LlmInferenceParams;
  ttsBilling: TtsBillingConfig;
  voices: TtsPresetVoiceOption[];
  voiceMap: Record<string, string>;
}

function buildDefaultVoiceMap(
  voices: readonly TtsPresetVoiceOption[],
  seed?: Readonly<Record<string, string>>,
): Record<string, string> {
  const fallback = voices[0]?.voice_id ?? "";
  const out: Record<string, string> = {};
  for (let i = 0; i < VOICE_SLOTS.length; i += 1) {
    const slot = VOICE_SLOTS[i];
    if (!slot) {
      continue;
    }
    const existing = seed?.[slot]?.trim();
    out[slot] = existing || voices[i]?.voice_id || fallback;
  }
  return out;
}

function pickLlmProtocolForRegion(region: RegionCode, candidate?: string): LlmProtocolKind {
  const allowed = LLM_PROTOCOLS_BY_REGION[region];
  if (candidate && (allowed as readonly string[]).includes(candidate)) {
    return candidate as LlmProtocolKind;
  }
  return allowed[0] ?? "openai_compatible";
}

function pickTtsProtocolForRegion(region: RegionCode, candidate?: string): TtsProtocolKind {
  const allowed = TTS_PROTOCOLS_BY_REGION[region];
  if (candidate && (allowed as readonly string[]).includes(candidate)) {
    return candidate as TtsProtocolKind;
  }
  return allowed[0] ?? "openai_speech";
}

function formatErr(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "模型挂载操作失败";
}

function resolveDefaultBaseUrl(
  provider: ProviderAccountView,
  capability: ModelCapabilityKind,
  meta?: StoredModelMetadata,
): string {
  if (meta?.base_url) {
    return meta.base_url;
  }
  return capability === "llm" ? provider.default_llm_base_url : provider.default_tts_base_url;
}

function resolveInitialLanguages(
  explicit?: readonly string[],
  fallback?: readonly string[],
): string[] {
  if (explicit && explicit.length > 0) {
    return [...explicit];
  }
  if (fallback && fallback.length > 0) {
    return [...fallback];
  }
  return ["zh-CN", "en-US"];
}

function buildBlankDraft(
  provider: ProviderAccountView,
  cap: ModelCapabilityKind,
): AttachDraftState {
  return {
    capability: cap,
    modelId: "",
    displayName: provider.display_name,
    llmProtocol: pickLlmProtocolForRegion(provider.region),
    ttsProtocol: pickTtsProtocolForRegion(provider.region),
    ttsCategory: "LLM_TTS",
    baseUrl: resolveDefaultBaseUrl(provider, cap),
    enabled: true,
    priority: 10,
    timeoutMs: cap === "llm" ? 20000 : 12000,
    roles: ["selector", "translator"],
    supportedLanguages: ["zh-CN", "en-US"],
    llmBilling: { ...DEFAULT_LLM_BILLING },
    inferenceParams: { ...DEFAULT_LLM_INFERENCE },
    ttsBilling: { ...DEFAULT_TTS_BILLING },
    voices: [],
    voiceMap: buildDefaultVoiceMap([]),
  };
}

function applyMetadataToDraft(
  prev: AttachDraftState,
  meta: StoredModelMetadata,
  provider: ProviderAccountView,
  keepName: boolean,
): AttachDraftState {
  const next: AttachDraftState = {
    ...prev,
    capability: meta.capability,
    modelId: meta.model_id,
    displayName: keepName ? prev.displayName : `${provider.display_name} · ${meta.model_id}`,
    baseUrl: resolveDefaultBaseUrl(provider, meta.capability, meta),
    supportedLanguages: resolveInitialLanguages(meta.supported_languages),
  };
  if (meta.capability === "llm") {
    next.llmProtocol = pickLlmProtocolForRegion(provider.region, meta.protocol);
    if (meta.llm_billing) {
      next.llmBilling = { ...meta.llm_billing };
    }
    return next;
  }
  next.ttsProtocol = pickTtsProtocolForRegion(provider.region, meta.protocol);
  next.ttsCategory = meta.tts_category ?? "LLM_TTS";
  if (meta.tts_billing) {
    next.ttsBilling = { ...meta.tts_billing };
  }
  next.voices = [...meta.voices];
  next.voiceMap = buildDefaultVoiceMap(meta.voices, meta.default_voice_map);
  return next;
}

function buildCreateDraft(
  provider: ProviderAccountView,
  cap: ModelCapabilityKind,
  storedModels: readonly StoredModelMetadata[],
): AttachDraftState {
  const blank = buildBlankDraft(provider, cap);
  const firstMeta = storedModels.find(
    (m) => m.vendor_key === provider.vendor_key && m.capability === cap,
  );
  return firstMeta ? applyMetadataToDraft(blank, firstMeta, provider, false) : blank;
}

function buildEditLlmDraft(
  provider: ProviderAccountView,
  editingLlm: LlmVendorInstance,
  storedModels: readonly StoredModelMetadata[],
): AttachDraftState {
  const meta = storedModels.find(
    (m) =>
      m.vendor_key === provider.vendor_key &&
      m.capability === "llm" &&
      m.model_id === editingLlm.model_id,
  );
  return {
    ...buildBlankDraft(provider, "llm"),
    modelId: editingLlm.model_id,
    displayName: editingLlm.display_name,
    llmProtocol: editingLlm.protocol,
    baseUrl: editingLlm.base_url,
    enabled: editingLlm.enabled,
    priority: editingLlm.priority,
    timeoutMs: editingLlm.timeout_ms,
    roles: [...editingLlm.roles],
    llmBilling: { ...editingLlm.billing },
    inferenceParams: { ...editingLlm.inference_params },
    supportedLanguages: resolveInitialLanguages(
      editingLlm.supported_languages,
      meta?.supported_languages,
    ),
  };
}

function buildEditTtsDraft(
  provider: ProviderAccountView,
  editingTts: TtsVendorInstance,
  storedModels: readonly StoredModelMetadata[],
): AttachDraftState {
  const meta = storedModels.find(
    (m) =>
      m.vendor_key === provider.vendor_key &&
      m.capability === "tts" &&
      m.model_id === editingTts.model_id,
  );
  const voices = meta ? [...meta.voices] : [];
  return {
    ...buildBlankDraft(provider, "tts"),
    modelId: editingTts.model_id,
    displayName: editingTts.display_name,
    ttsProtocol: editingTts.protocol,
    ttsCategory: editingTts.vendor_category,
    baseUrl: editingTts.base_url,
    enabled: editingTts.enabled,
    priority: editingTts.priority,
    timeoutMs: editingTts.timeout_ms,
    ttsBilling: { ...editingTts.billing },
    voices,
    voiceMap: buildDefaultVoiceMap(voices, editingTts.voice_map),
    supportedLanguages: resolveInitialLanguages(
      editingTts.supported_languages,
      meta?.supported_languages,
    ),
  };
}

function computeAllowedProtocols<T extends string>(base: readonly T[], current: T): T[] {
  return base.includes(current) ? [...base] : [...base, current];
}

async function runDraftVerification(
  providerId: string,
  draft: AttachDraftState,
  auditionVoiceId?: string,
): Promise<{ notice: { kind: "ok" | "err"; text: string }; auditionUrl: string | null }> {
  if (draft.capability === "llm") {
    const res = await apiProbeProviderModel(providerId, {
      protocol: draft.llmProtocol,
      base_url: draft.baseUrl.trim(),
      model_id: draft.modelId.trim(),
      timeout_ms: draft.timeoutMs,
      billing: draft.llmBilling,
      inference_params: draft.inferenceParams,
    });
    return {
      auditionUrl: null,
      notice: {
        kind: res.ok ? "ok" : "err",
        text: res.ok
          ? `连通正常 · 耗时 ${res.latency_ms} ms · 示例回复：${res.sample_reply.slice(0, 60)}`
          : `连通失败：${res.error_detail || "上游返回异常"}`,
      },
    };
  }
  const voiceId =
    auditionVoiceId?.trim() || draft.voices[0]?.voice_id || draft.voiceMap.HOST_PRIMARY || "Cherry";
  const res = await apiAuditionProviderModel(providerId, {
    protocol: draft.ttsProtocol,
    base_url: draft.baseUrl.trim(),
    model_id: draft.modelId.trim(),
    voice_id: voiceId,
    text: "你好，这是当前已挂载语音模型的实时试听校验。",
    cache_domain: "PUBLIC",
    billing: draft.ttsBilling,
  });
  if (!res.ok) {
    return {
      auditionUrl: null,
      notice: { kind: "err", text: `试听失败：${res.error_detail || "语音合成失败"}` },
    };
  }
  return {
    auditionUrl: resolveAuditionPlayableUrl(res),
    notice: {
      kind: "ok",
      text: `试听合成成功 · 音色 ${res.voice_used} · 时长 ${res.duration_ms} ms · 耗时 ${res.tts_latency_ms} ms`,
    },
  };
}

function ModelProtocolField(props: {
  region: RegionCode;
  capability: ModelCapabilityKind;
  llmProtocol: LlmProtocolKind;
  ttsProtocol: TtsProtocolKind;
  onLlmProtocolChange: (v: LlmProtocolKind) => void;
  onTtsProtocolChange: (v: TtsProtocolKind) => void;
}) {
  const llmOptions = computeAllowedProtocols(
    LLM_PROTOCOLS_BY_REGION[props.region],
    props.llmProtocol,
  );
  const ttsOptions = computeAllowedProtocols(
    TTS_PROTOCOLS_BY_REGION[props.region],
    props.ttsProtocol,
  );
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs">
          {props.capability === "llm" ? "大模型接口协议" : "语音接口协议"}
        </Label>
        <Badge variant="outline" className="text-[10px]">
          按 {REGION_LABELS[props.region]} 过滤
        </Badge>
      </div>
      {props.capability === "llm" ? (
        <Select
          value={props.llmProtocol}
          onValueChange={(v) => props.onLlmProtocolChange(v as LlmProtocolKind)}
        >
          <SelectTrigger className="h-9 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {llmOptions.map((p) => (
              <SelectItem key={p} value={p}>
                {LLM_PROTOCOL_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Select
          value={props.ttsProtocol}
          onValueChange={(v) => props.onTtsProtocolChange(v as TtsProtocolKind)}
        >
          <SelectTrigger className="h-9 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ttsOptions.map((p) => (
              <SelectItem key={p} value={p}>
                {TTS_PROTOCOL_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}

function RoutingAndStatusFields(props: {
  draft: AttachDraftState;
  onPatch: (patch: Partial<AttachDraftState>) => void;
}) {
  const { draft, onPatch } = props;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label className="text-xs">路由优先级（越小越优先）</Label>
          <Input
            type="number"
            className="h-8 text-xs"
            value={draft.priority}
            onChange={(e) => onPatch({ priority: Number(e.target.value) || 10 })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">超时阈值（毫秒）</Label>
          <Input
            type="number"
            className="h-8 text-xs"
            value={draft.timeoutMs}
            onChange={(e) => onPatch({ timeoutMs: Number(e.target.value) || 15000 })}
          />
        </div>
        {draft.capability === "tts" ? (
          <div className="space-y-1">
            <Label className="text-xs">语音模型分类</Label>
            <Select
              value={draft.ttsCategory}
              onValueChange={(v) => onPatch({ ttsCategory: v as TtsVendorCategory })}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TTS_VENDOR_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {TTS_CATEGORY_LABELS[c]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <div className="flex items-end gap-2 pb-1">
            <Switch
              id="attach-llm-enabled"
              checked={draft.enabled}
              onCheckedChange={(v) => onPatch({ enabled: v })}
            />
            <Label htmlFor="attach-llm-enabled" className="cursor-pointer text-xs">
              保存后立即启用
            </Label>
          </div>
        )}
      </div>

      {draft.capability === "tts" ? (
        <div className="flex items-center gap-2">
          <Switch
            id="attach-tts-enabled"
            checked={draft.enabled}
            onCheckedChange={(v) => onPatch({ enabled: v })}
          />
          <Label htmlFor="attach-tts-enabled" className="cursor-pointer text-xs">
            保存后立即启用该语音模型
          </Label>
        </div>
      ) : null}
    </>
  );
}

async function submitAttachDraft(params: {
  provider: ProviderAccountView;
  draft: AttachDraftState;
  editingLlm?: LlmVendorInstance | null;
  editingTts?: TtsVendorInstance | null;
}): Promise<void> {
  const { provider, draft, editingLlm, editingTts } = params;
  const cleanName =
    draft.displayName.trim() || `${provider.display_name} · ${draft.modelId.trim()}`;
  if (draft.capability === "llm") {
    await apiAttachProviderModel(provider.id, {
      capability: "llm",
      ...(editingLlm ? { id: editingLlm.id } : {}),
      display_name: cleanName,
      protocol: draft.llmProtocol,
      base_url: draft.baseUrl.trim(),
      model_id: draft.modelId.trim(),
      enabled: draft.enabled,
      priority: draft.priority,
      roles: draft.roles,
      timeout_ms: draft.timeoutMs,
      billing: draft.llmBilling,
      inference_params: draft.inferenceParams,
      supported_languages: draft.supportedLanguages,
    });
    return;
  }
  await apiAttachProviderModel(provider.id, {
    capability: "tts",
    ...(editingTts ? { id: editingTts.id } : {}),
    vendor_category: draft.ttsCategory,
    display_name: cleanName,
    protocol: draft.ttsProtocol,
    base_url: draft.baseUrl.trim(),
    model_id: draft.modelId.trim(),
    enabled: draft.enabled,
    priority: draft.priority,
    timeout_ms: draft.timeoutMs,
    billing: draft.ttsBilling,
    voice_map: buildDefaultVoiceMap(draft.voices),
    voices: draft.voices,
    supported_languages: draft.supportedLanguages,
  });
}

function AttachModelFormBody(props: {
  provider: ProviderAccountView;
  draft: AttachDraftState;
  isEditing: boolean;
  discovering: boolean;
  syncingVoices: boolean;
  candidateModels: readonly StoredModelMetadata[];
  notice: { kind: "ok" | "err"; text: string } | null;
  auditionUrl: string | null;
  onCapabilitySwitch: (cap: ModelCapabilityKind) => void;
  onDiscover: () => void;
  onSyncVoices: () => void;
  onSelectStoredModel: (modelId: string) => void;
  onPatch: (patch: Partial<AttachDraftState>) => void;
}) {
  const { provider, draft, isEditing, candidateModels } = props;
  const selectedInCatalog = candidateModels.some((m) => m.model_id === draft.modelId);
  const selectPlaceholder =
    candidateModels.length > 0
      ? `请选择模型（共 ${candidateModels.length} 个）`
      : "当前厂商暂无预存模型，请手动输入";

  return (
    <div className="space-y-4 py-1">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={draft.capability === "llm" ? "default" : "outline"}
            disabled={isEditing}
            className="h-7 gap-1.5 text-xs"
            onClick={() => props.onCapabilitySwitch("llm")}
          >
            <Cpu aria-hidden="true" className="size-3.5" />
            文本大模型
          </Button>
          <Button
            type="button"
            size="sm"
            variant={draft.capability === "tts" ? "default" : "outline"}
            disabled={isEditing}
            className="h-7 gap-1.5 text-xs"
            onClick={() => props.onCapabilitySwitch("tts")}
          >
            <AudioLines aria-hidden="true" className="size-3.5" />
            语音合成模型
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          disabled={props.discovering || !provider.has_api_key}
          onClick={props.onDiscover}
        >
          <RefreshCw
            aria-hidden="true"
            className={`size-3 ${props.discovering ? "animate-spin" : ""}`}
          />
          {props.discovering ? "同步中..." : "从接口同步可用模型"}
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs">从模型元数据库选择（自动关联参数）</Label>
          <Select
            value={selectedInCatalog ? draft.modelId : ""}
            onValueChange={props.onSelectStoredModel}
          >
            <SelectTrigger className="h-9 text-xs">
              <SelectValue placeholder={selectPlaceholder} />
            </SelectTrigger>
            <SelectContent>
              {candidateModels.map((m) => (
                <SelectItem key={m.model_id} value={m.model_id}>
                  <span className="font-mono">{m.model_id}</span>
                  {m.label && m.label !== m.model_id ? ` · ${m.label}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="attach-model-id">
            模型 ID（可手动输入或覆写）
          </Label>
          <Input
            id="attach-model-id"
            className="h-9 font-mono text-xs"
            placeholder={draft.capability === "llm" ? "例如 qwen-plus" : "例如 qwen3-tts-flash"}
            value={draft.modelId}
            onChange={(e) => props.onPatch({ modelId: e.target.value })}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-xs" htmlFor="attach-display-name">
            展示名称
          </Label>
          <Input
            id="attach-display-name"
            className="h-9 text-xs"
            value={draft.displayName}
            onChange={(e) => props.onPatch({ displayName: e.target.value })}
          />
        </div>

        <ModelProtocolField
          region={provider.region}
          capability={draft.capability}
          llmProtocol={draft.llmProtocol}
          ttsProtocol={draft.ttsProtocol}
          onLlmProtocolChange={(v) => props.onPatch({ llmProtocol: v })}
          onTtsProtocolChange={(v) => props.onPatch({ ttsProtocol: v })}
        />
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs" htmlFor="attach-base-url">
          模型专属 Base URL / Endpoint
        </Label>
        <Input
          id="attach-base-url"
          className="h-9 font-mono text-xs"
          placeholder="https://... 或 wss://..."
          value={draft.baseUrl}
          onChange={(e) => props.onPatch({ baseUrl: e.target.value })}
        />
      </div>

      <RoutingAndStatusFields draft={draft} onPatch={props.onPatch} />

      <LanguageChipsEditor
        selected={draft.supportedLanguages}
        onChange={(v) => props.onPatch({ supportedLanguages: v })}
      />

      {draft.capability === "llm" ? (
        <>
          <LlmRoleSelector roles={draft.roles} onChange={(v) => props.onPatch({ roles: v })} />
          <LlmBillingFields
            billing={draft.llmBilling}
            onChange={(v) => props.onPatch({ llmBilling: v })}
          />
        </>
      ) : (
        <>
          <TtsVoiceLibraryEditor
            protocol={draft.ttsProtocol}
            hasApiKey={provider.has_api_key}
            syncingVoices={props.syncingVoices}
            voices={draft.voices}
            onVoicesChange={(v) => props.onPatch({ voices: v, voiceMap: buildDefaultVoiceMap(v) })}
            onSyncVoices={props.onSyncVoices}
          />
          <TtsBillingFields
            billing={draft.ttsBilling}
            onChange={(v) => props.onPatch({ ttsBilling: v })}
          />
        </>
      )}

      {props.notice ? (
        <Alert variant={props.notice.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{props.notice.kind === "err" ? "操作提示" : "执行结果"}</AlertTitle>
          <AlertDescription className="break-all text-xs">{props.notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {props.auditionUrl ? (
        <div className="rounded-lg border border-ok/30 bg-ok-soft/40 px-3 py-2">
          <audio controls autoPlay src={props.auditionUrl} className="h-8 w-full">
            <track kind="captions" />
          </audio>
        </div>
      ) : null}
    </div>
  );
}

function VerifyActionControls(props: {
  capability: ModelCapabilityKind;
  voices: readonly TtsPresetVoiceOption[];
  auditionVoiceId: string;
  testing: boolean;
  saving: boolean;
  hasApiKey: boolean;
  onAuditionVoiceChange: (voiceId: string) => void;
  onVerify: () => void;
}) {
  const verifyLabel = props.capability === "llm" ? "连通测试" : "在线试听";
  const effectiveVoice = props.voices.some((v) => v.voice_id === props.auditionVoiceId)
    ? props.auditionVoiceId
    : (props.voices[0]?.voice_id ?? "");

  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.capability === "tts" && props.voices.length > 0 ? (
        <Select value={effectiveVoice} onValueChange={props.onAuditionVoiceChange}>
          <SelectTrigger className="h-9 w-48 font-mono text-xs" aria-label="选择试听音色">
            <SelectValue placeholder="选择试听音色" />
          </SelectTrigger>
          <SelectContent className="max-h-64">
            {props.voices.map((v) => (
              <SelectItem key={v.voice_id} value={v.voice_id}>
                {v.label || v.voice_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      <Button
        type="button"
        variant="outline"
        disabled={props.testing || props.saving || !props.hasApiKey}
        onClick={props.onVerify}
      >
        {props.capability === "llm" ? (
          <Activity aria-hidden="true" className="mr-1.5 size-3.5" />
        ) : (
          <Volume2 aria-hidden="true" className="mr-1.5 size-3.5" />
        )}
        {props.testing ? "校验中..." : verifyLabel}
      </Button>
    </div>
  );
}

export interface AttachModelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: ProviderAccountView | null;
  initialCapability: ModelCapabilityKind;
  storedModels: readonly StoredModelMetadata[];
  editingLlm?: LlmVendorInstance | null;
  editingTts?: TtsVendorInstance | null;
  onStoredModelsUpdated: (models: StoredModelMetadata[]) => void;
  onSaved: () => void;
}

export function AttachModelDialog(props: AttachModelDialogProps) {
  const { open, onOpenChange, provider, initialCapability, storedModels, editingLlm, editingTts } =
    props;
  const isEditing = Boolean(editingLlm || editingTts);

  const [draft, setDraft] = useState<AttachDraftState>(() => ({
    capability: initialCapability,
    modelId: "",
    displayName: "",
    llmProtocol: "openai_compatible",
    ttsProtocol: "dashscope_http_tts",
    ttsCategory: "LLM_TTS",
    baseUrl: "",
    enabled: true,
    priority: 10,
    timeoutMs: 15000,
    roles: ["selector", "translator"],
    supportedLanguages: ["zh-CN", "en-US"],
    llmBilling: { ...DEFAULT_LLM_BILLING },
    inferenceParams: { ...DEFAULT_LLM_INFERENCE },
    ttsBilling: { ...DEFAULT_TTS_BILLING },
    voices: [],
    voiceMap: buildDefaultVoiceMap([]),
  }));
  const [discovering, setDiscovering] = useState(false);
  const [syncingVoices, setSyncingVoices] = useState(false);
  const [auditionVoiceId, setAuditionVoiceId] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [auditionUrl, setAuditionUrl] = useState<string | null>(null);

  const patchDraft = (patch: Partial<AttachDraftState>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  useEffect(() => {
    if (!open || !provider) {
      return;
    }
    setNotice(null);
    setAuditionUrl(null);
    if (editingLlm) {
      setDraft(buildEditLlmDraft(provider, editingLlm, storedModels));
      return;
    }
    if (editingTts) {
      setDraft(buildEditTtsDraft(provider, editingTts, storedModels));
      return;
    }
    setDraft(buildCreateDraft(provider, initialCapability, storedModels));
  }, [open, provider, initialCapability, editingLlm, editingTts, storedModels]);

  const candidateModels = useMemo(() => {
    if (!provider) {
      return [];
    }
    return storedModels.filter(
      (m) => m.vendor_key === provider.vendor_key && m.capability === draft.capability,
    );
  }, [provider, storedModels, draft.capability]);

  if (!provider) {
    return null;
  }

  const handleCapabilitySwitch = (nextCap: ModelCapabilityKind) => {
    if (isEditing || nextCap === draft.capability) {
      return;
    }
    setNotice(null);
    setAuditionUrl(null);
    setDraft(buildCreateDraft(provider, nextCap, storedModels));
  };

  const handleSelectStoredModel = (selectedId: string) => {
    const meta = candidateModels.find((m) => m.model_id === selectedId);
    if (!meta) {
      patchDraft({ modelId: selectedId });
      return;
    }
    setDraft((prev) => applyMetadataToDraft(prev, meta, provider, isEditing));
    const voiceHint = meta.capability === "tts" ? `、${meta.voices.length} 个音色` : "";
    setNotice({
      kind: "ok",
      text: `已自动关联「${meta.model_id}」的协议、Base URL、${meta.supported_languages.length} 种支持语种${voiceHint}与计价配置。`,
    });
  };

  const handleDiscover = async () => {
    setDiscovering(true);
    setNotice(null);
    try {
      const res = await apiDiscoverProviderModels(provider.id);
      props.onStoredModelsUpdated(res.stored_models);
      setNotice({
        kind: res.ok ? "ok" : "err",
        text: res.ok
          ? res.notice || `已同步 ${res.discovered_count} 个模型并更新本地模型元数据库。`
          : res.error_detail || "模型列表拉取失败",
      });
    } catch (err) {
      setNotice({ kind: "err", text: formatErr(err) });
    } finally {
      setDiscovering(false);
    }
  };

  const handleSyncVoices = async () => {
    setSyncingVoices(true);
    setNotice(null);
    try {
      const res = await apiDiscoverProviderVoices(provider.id, {
        protocol: draft.ttsProtocol,
        base_url: draft.baseUrl.trim(),
        model_id: draft.modelId.trim(),
      });
      if (res.stored_models.length > 0) {
        props.onStoredModelsUpdated(res.stored_models);
      }
      if (res.ok && res.voices.length > 0) {
        patchDraft({ voices: res.voices, voiceMap: buildDefaultVoiceMap(res.voices) });
      }
      setNotice({
        kind: res.ok ? "ok" : "err",
        text: res.ok ? res.notice || "音色同步完成。" : res.error_detail || "音色列表拉取失败",
      });
    } catch (err) {
      setNotice({ kind: "err", text: formatErr(err) });
    } finally {
      setSyncingVoices(false);
    }
  };

  const handleVerifyDraft = async () => {
    if (!draft.modelId.trim() || !draft.baseUrl.trim()) {
      setNotice({ kind: "err", text: "请先填写模型 ID 与接口 Base URL。" });
      return;
    }
    setTesting(true);
    setNotice(null);
    setAuditionUrl(null);
    try {
      const effectiveVoice = draft.voices.some((v) => v.voice_id === auditionVoiceId)
        ? auditionVoiceId
        : (draft.voices[0]?.voice_id ?? "");
      const result = await runDraftVerification(provider.id, draft, effectiveVoice);
      setNotice(result.notice);
      setAuditionUrl(result.auditionUrl);
    } catch (err) {
      setNotice({ kind: "err", text: formatErr(err) });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async () => {
    if (!draft.modelId.trim() || !draft.baseUrl.trim()) {
      setNotice({ kind: "err", text: "请填写模型 ID 与接口 Base URL。" });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      await submitAttachDraft({
        provider,
        draft,
        ...(editingLlm ? { editingLlm } : {}),
        ...(editingTts ? { editingTts } : {}),
      });
      props.onSaved();
      onOpenChange(false);
    } catch (err) {
      setNotice({ kind: "err", text: formatErr(err) });
    } finally {
      setSaving(false);
    }
  };

  const saveLabel = isEditing ? "保存模型与元数据" : "挂载模型并保存元数据";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isEditing ? "编辑已挂载模型" : "挂载专项模型"} · {provider.display_name}
          </DialogTitle>
          <DialogDescription>
            复用当前厂商已存凭证（{REGION_LABELS[provider.region]} · {provider.masked_key_preview}
            ），选择模型后自动回填协议、Base URL、支持语种、音色与计价方式。
          </DialogDescription>
        </DialogHeader>

        <AttachModelFormBody
          provider={provider}
          draft={draft}
          isEditing={isEditing}
          discovering={discovering}
          syncingVoices={syncingVoices}
          candidateModels={candidateModels}
          notice={notice}
          auditionUrl={auditionUrl}
          onCapabilitySwitch={handleCapabilitySwitch}
          onDiscover={() => void handleDiscover()}
          onSyncVoices={() => void handleSyncVoices()}
          onSelectStoredModel={handleSelectStoredModel}
          onPatch={patchDraft}
        />

        <DialogFooter className="flex-wrap justify-between gap-2 sm:justify-between">
          <VerifyActionControls
            capability={draft.capability}
            voices={draft.voices}
            auditionVoiceId={auditionVoiceId}
            testing={testing}
            saving={saving}
            hasApiKey={provider.has_api_key}
            onAuditionVoiceChange={setAuditionVoiceId}
            onVerify={() => void handleVerifyDraft()}
          />

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSubmit()}>
              <Sparkles aria-hidden="true" className="mr-1.5 size-3.5" />
              {saving ? "保存中..." : saveLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
