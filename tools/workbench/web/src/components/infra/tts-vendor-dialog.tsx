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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { WorkbenchApiError, apiAuditionTtsVoice, apiSaveTtsVendor } from "@/lib/api-client";
import {
  CACHE_DOMAIN_LABELS,
  REGION_LABELS,
  TTS_BILLING_MODE_LABELS,
  TTS_CATEGORY_LABELS,
  TTS_PROTOCOL_LABELS,
  VOICE_SLOT_LABELS,
} from "@/lib/ui-labels";
import {
  CACHE_DOMAINS,
  CURRENCY_CODES,
  type CacheDomain,
  type CurrencyCode,
  type LlmVendorInstance,
  REGION_CODES,
  type RegionCode,
  TTS_BILLING_MODES,
  TTS_PROTOCOLS_BY_REGION,
  TTS_VENDOR_CATEGORIES,
  type TtsAuditionResponse,
  type TtsBillingMode,
  type TtsCatalogPreset,
  type TtsProtocolKind,
  type TtsVendorCategory,
  type TtsVendorInstance,
  VOICE_SLOTS,
} from "@/types/workbench";
import { AudioLines, Link2, Volume2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

function buildInitialVoiceMap(defaultVoice: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const slot of VOICE_SLOTS) {
    map[slot] = defaultVoice;
  }
  return map;
}

function formatTtsDialogError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "语音服务请求失败";
}

function validateTtsDraftInputs(params: {
  displayName: string;
  baseUrl: string;
  modelId: string;
  priceRateText: string;
}): string | null {
  if (!params.displayName.trim() || !params.baseUrl.trim() || !params.modelId.trim()) {
    return "请完整填写显示名称、服务接口地址与语音模型名称。";
  }
  const rate = Number(params.priceRateText);
  if (params.priceRateText.trim() === "" || !Number.isFinite(rate) || rate < 0) {
    return "请填写合法的非负语音计费单价。";
  }
  return null;
}

function buildTtsSaveRequestPayload(params: {
  editingId?: string;
  presetKey: string;
  category: TtsVendorCategory;
  displayName: string;
  region: RegionCode;
  protocol: TtsProtocolKind;
  baseUrl: string;
  apiKey: string;
  appId: string;
  groupId: string;
  modelId: string;
  enabled: boolean;
  priority: number;
  timeoutMs: number;
  currency: CurrencyCode;
  billingMode: TtsBillingMode;
  priceRate: number;
  linkedLlmId: string;
  voiceMap: Record<string, string>;
}): Parameters<typeof apiSaveTtsVendor>[0] {
  const payload: Parameters<typeof apiSaveTtsVendor>[0] = {
    preset_vendor_key: params.presetKey,
    vendor_category: params.category,
    display_name: params.displayName.trim(),
    region: params.region,
    protocol: params.protocol,
    base_url: params.baseUrl.trim(),
    model_id: params.modelId.trim(),
    enabled: params.enabled,
    priority: params.priority,
    timeout_ms: params.timeoutMs,
    billing: {
      currency: params.currency,
      billing_mode: params.billingMode,
      price_rate: params.priceRate,
    },
    linked_llm_vendor_id: params.linkedLlmId === "NONE" ? null : params.linkedLlmId,
    voice_map: params.voiceMap,
  };
  if (params.editingId) {
    payload.id = params.editingId;
  }
  if (params.apiKey.trim().length > 0) {
    payload.api_key = params.apiKey.trim();
  }
  if (params.appId.trim().length > 0) {
    payload.app_id = params.appId.trim();
  }
  if (params.groupId.trim().length > 0) {
    payload.group_id = params.groupId.trim();
  }
  return payload;
}

export interface TtsVendorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultCategory: TtsVendorCategory;
  catalog: readonly TtsCatalogPreset[];
  llmVendors: readonly LlmVendorInstance[];
  editingVendor: TtsVendorInstance | null;
  onSaved: (vendor: TtsVendorInstance) => void;
}

export function TtsVendorDialog({
  open,
  onOpenChange,
  defaultCategory,
  catalog,
  llmVendors,
  editingVendor,
  onSaved,
}: TtsVendorDialogProps) {
  const [category, setCategory] = useState<TtsVendorCategory>(defaultCategory);
  const [presetKey, setPresetKey] = useState("volcengine");
  const [displayName, setDisplayName] = useState("");
  const [region, setRegion] = useState<RegionCode>("CN-Region");
  const [protocol, setProtocol] = useState<TtsProtocolKind>("volcengine_http");
  const [baseUrl, setBaseUrl] = useState("");
  const [modelId, setModelId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [appId, setAppId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [linkedLlmId, setLinkedLlmId] = useState<string>("NONE");
  const [currency, setCurrency] = useState<CurrencyCode>("CNY");
  const [billingMode, setBillingMode] = useState<TtsBillingMode>("PER_10K_CHARS");
  const [priceRateText, setPriceRateText] = useState("2.5");
  const [voiceMap, setVoiceMap] = useState<Record<string, string>>(() =>
    buildInitialVoiceMap("stella"),
  );
  const [enabled, setEnabled] = useState(true);
  const [priority, setPriority] = useState(1);
  const [timeoutMs, setTimeoutMs] = useState(12_000);

  const [auditionText, setAuditionText] = useState("欢迎收听本期精选深度讨论，我们马上开始。");
  const [auditionVoice, setAuditionVoice] = useState("stella");
  const [auditionDomain, setAuditionDomain] = useState<CacheDomain>("PUBLIC");
  const [auditionResult, setAuditionResult] = useState<TtsAuditionResponse | null>(null);
  const [busyMode, setBusyMode] = useState<"audition" | "save" | null>(null);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);

  const filteredCatalog = catalog.filter(
    (c) => c.vendor_category === category || c.vendor_category === "custom",
  );
  const activePreset = catalog.find((c) => c.vendor_key === presetKey) ?? null;
  const availableProtocols = TTS_PROTOCOLS_BY_REGION[region];

  const handleRegionChange = (nextRegion: RegionCode) => {
    setRegion(nextRegion);
    const nextProtocols = TTS_PROTOCOLS_BY_REGION[nextRegion];
    if (!nextProtocols.includes(protocol) && nextProtocols[0]) {
      setProtocol(nextProtocols[0]);
    }
    if (linkedLlmId !== "NONE") {
      const linked = llmVendors.find((v) => v.id === linkedLlmId);
      if (linked && linked.region !== nextRegion) {
        setLinkedLlmId("NONE");
      }
    }
  };

  const applyPreset = useCallback(
    (key: string, targetCategory: TtsVendorCategory) => {
      setPresetKey(key);
      setErrorAlert(null);
      setAuditionResult(null);
      const preset = catalog.find((c) => c.vendor_key === key);
      if (!preset) {
        return;
      }
      setCategory(preset.vendor_category !== "custom" ? preset.vendor_category : targetCategory);
      setDisplayName(
        key === "custom" ? `自定义${TTS_CATEGORY_LABELS[targetCategory]}` : preset.display_name,
      );
      setRegion(preset.default_region);
      setProtocol(preset.protocol);
      setBaseUrl(preset.default_base_url);
      setModelId(preset.default_model_id);
      setCurrency(preset.default_billing.currency);
      setBillingMode(preset.default_billing.billing_mode);
      setPriceRateText(String(preset.default_billing.price_rate));
      const firstVoice = preset.voices[0]?.voice_id ?? "alloy";
      setAuditionVoice(firstVoice);
      setVoiceMap(buildInitialVoiceMap(firstVoice));
    },
    [catalog],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setErrorAlert(null);
    setAuditionResult(null);
    setApiKey("");
    if (editingVendor) {
      setCategory(editingVendor.vendor_category);
      setPresetKey(editingVendor.preset_vendor_key || "custom");
      setDisplayName(editingVendor.display_name);
      setRegion(editingVendor.region);
      setProtocol(editingVendor.protocol);
      setBaseUrl(editingVendor.base_url);
      setModelId(editingVendor.model_id);
      setAppId(editingVendor.app_id ?? "");
      setGroupId(editingVendor.group_id ?? "");
      setLinkedLlmId(editingVendor.linked_llm_vendor_id ?? "NONE");
      setCurrency(editingVendor.billing.currency);
      setBillingMode(editingVendor.billing.billing_mode);
      setPriceRateText(String(editingVendor.billing.price_rate));
      setVoiceMap(editingVendor.voice_map);
      setAuditionVoice(editingVendor.voice_map.HOST_PRIMARY ?? "stella");
      setEnabled(editingVendor.enabled);
      setPriority(editingVendor.priority);
      setTimeoutMs(editingVendor.timeout_ms);
      return;
    }
    setCategory(defaultCategory);
    setLinkedLlmId("NONE");
    const firstMatch = catalog.find((c) => c.vendor_category === defaultCategory) ?? catalog[0];
    if (firstMatch) {
      applyPreset(firstMatch.vendor_key, defaultCategory);
    }
  }, [open, editingVendor, defaultCategory, catalog, applyPreset]);

  const buildAuditionPayload = (): Parameters<typeof apiAuditionTtsVoice>[0] => {
    const canUseSavedId = Boolean(
      editingVendor &&
        apiKey.trim() === "" &&
        linkedLlmId === (editingVendor.linked_llm_vendor_id ?? "NONE"),
    );
    if (canUseSavedId && editingVendor) {
      return {
        vendor_id: editingVendor.id,
        mode: "vendor",
        voice_id: auditionVoice.trim(),
        text: auditionText.trim(),
        cache_domain: auditionDomain,
      };
    }
    const draftVendor: Record<string, unknown> = {
      region,
      protocol,
      base_url: baseUrl.trim(),
      api_key: apiKey.trim(),
      model_id: modelId.trim(),
      linked_llm_vendor_id: linkedLlmId === "NONE" ? null : linkedLlmId,
      voice_map: voiceMap,
    };
    if (appId.trim()) {
      draftVendor.app_id = appId.trim();
    }
    if (groupId.trim()) {
      draftVendor.group_id = groupId.trim();
    }
    return {
      mode: "draft",
      voice_id: auditionVoice.trim(),
      text: auditionText.trim(),
      cache_domain: auditionDomain,
      draft_vendor: draftVendor,
    };
  };

  const handleAudition = async () => {
    setErrorAlert(null);
    setAuditionResult(null);
    setBusyMode("audition");
    try {
      const res = await apiAuditionTtsVoice(buildAuditionPayload());
      setAuditionResult(res);
      if (!res.ok) {
        setErrorAlert(
          res.error_detail || "试听合成失败，请检查接口地址、访问密钥或同区域密钥共享设置。",
        );
      }
    } catch (err) {
      setErrorAlert(formatTtsDialogError(err));
    } finally {
      setBusyMode(null);
    }
  };

  const handleSave = async () => {
    setErrorAlert(null);
    const validationErr = validateTtsDraftInputs({
      displayName,
      baseUrl,
      modelId,
      priceRateText,
    });
    if (validationErr) {
      setErrorAlert(validationErr);
      return;
    }
    setBusyMode("save");
    try {
      const saved = await apiSaveTtsVendor(
        buildTtsSaveRequestPayload({
          editingId: editingVendor?.id,
          presetKey,
          category,
          displayName,
          region,
          protocol,
          baseUrl,
          apiKey,
          appId,
          groupId,
          modelId,
          enabled,
          priority,
          timeoutMs,
          currency,
          billingMode,
          priceRate: Number(priceRateText),
          linkedLlmId,
          voiceMap,
        }),
      );
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setErrorAlert(formatTtsDialogError(err));
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AudioLines className="size-4 text-primary" />
            {editingVendor
              ? `编辑语音供应商 · ${editingVendor.display_name}`
              : `新增${TTS_CATEGORY_LABELS[category]}供应商`}
          </DialogTitle>
          <DialogDescription>
            配置专用神经语音合成或大模型原生语音服务，支持共享同区域大模型访问密钥并在线试听音色。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {errorAlert && (
            <Alert variant="destructive">
              <AlertTitle>语音供应商配置或试听异常</AlertTitle>
              <AlertDescription className="break-all">{errorAlert}</AlertDescription>
            </Alert>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label>语音服务类型</Label>
              <Select
                value={category}
                onValueChange={(v) => {
                  const nextCat = v as TtsVendorCategory;
                  setCategory(nextCat);
                  const candidate = catalog.find((c) => c.vendor_category === nextCat);
                  if (candidate) {
                    applyPreset(candidate.vendor_key, nextCat);
                  }
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {TTS_VENDOR_CATEGORIES.map((cat) => (
                    <SelectItem key={cat} value={cat}>
                      {TTS_CATEGORY_LABELS[cat]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label>预设厂商模板</Label>
              <Select value={presetKey} onValueChange={(k) => applyPreset(k, category)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {filteredCatalog.map((c) => (
                    <SelectItem key={c.vendor_key} value={c.vendor_key}>
                      {c.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="tts-disp-name">显示名称</Label>
              <Input
                id="tts-disp-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>所属区域</Label>
              <Select value={region} onValueChange={(v) => handleRegionChange(v as RegionCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {REGION_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {REGION_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>语音接口类型</Label>
              <Select value={protocol} onValueChange={(v) => setProtocol(v as TtsProtocolKind)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {availableProtocols.map((p) => (
                    <SelectItem key={p} value={p}>
                      {TTS_PROTOCOL_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tts-base-url">服务接口地址</Label>
              <Input
                id="tts-base-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tts-model-id">语音模型名称（可手动输入）</Label>
              <Input
                id="tts-model-id"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <TtsCredentialsBox
            region={region}
            protocol={protocol}
            llmVendors={llmVendors}
            linkedLlmId={linkedLlmId}
            onLinkedLlmChange={setLinkedLlmId}
            apiKey={apiKey}
            onApiKeyChange={setApiKey}
            maskedPreview={editingVendor?.has_api_key ? editingVendor.masked_key_preview : ""}
            appId={appId}
            onAppIdChange={setAppId}
            groupId={groupId}
            onGroupIdChange={setGroupId}
          />

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1.5">
              <Label>结算币种</Label>
              <Select value={currency} onValueChange={(v) => setCurrency(v as CurrencyCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {CURRENCY_CODES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c === "CNY" ? "人民币 (CNY)" : "美元 (USD)"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>计费方式</Label>
              <Select
                value={billingMode}
                onValueChange={(v) => setBillingMode(v as TtsBillingMode)}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {TTS_BILLING_MODES.map((m) => (
                    <SelectItem key={m} value={m}>
                      {TTS_BILLING_MODE_LABELS[m]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tts-rate">计费单价</Label>
              <Input
                id="tts-rate"
                type="number"
                step="0.01"
                value={priceRateText}
                onChange={(e) => setPriceRateText(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">播讲角色默认音色分配</Label>
            <div className="grid gap-2 sm:grid-cols-3">
              {VOICE_SLOTS.map((slot) => (
                <div key={slot} className="space-y-1">
                  <Label htmlFor={`slot-${slot}`} className="text-[11px] text-ink-muted">
                    {VOICE_SLOT_LABELS[slot]}
                  </Label>
                  <Input
                    id={`slot-${slot}`}
                    value={voiceMap[slot] ?? ""}
                    onChange={(e) => setVoiceMap((prev) => ({ ...prev, [slot]: e.target.value }))}
                    className="h-7 font-mono text-xs"
                  />
                </div>
              ))}
            </div>
          </div>

          <Separator />

          <TtsInlineAuditionBox
            activePreset={activePreset}
            auditionVoice={auditionVoice}
            onAuditionVoiceChange={setAuditionVoice}
            auditionDomain={auditionDomain}
            onAuditionDomainChange={setAuditionDomain}
            auditionText={auditionText}
            onAuditionTextChange={setAuditionText}
            timeoutMs={timeoutMs}
            onTimeoutMsChange={setTimeoutMs}
            priority={priority}
            onPriorityChange={setPriority}
            enabled={enabled}
            onEnabledChange={setEnabled}
            busy={busyMode !== null}
            auditioning={busyMode === "audition"}
            onAudition={() => {
              void handleAudition();
            }}
            auditionResult={auditionResult}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            disabled={busyMode !== null}
            onClick={() => {
              void handleSave();
            }}
          >
            {busyMode === "save" ? "正在保存…" : "保存语音供应商"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TtsCredentialsBox(props: {
  region: RegionCode;
  protocol: TtsProtocolKind;
  llmVendors: readonly LlmVendorInstance[];
  linkedLlmId: string;
  onLinkedLlmChange: (id: string) => void;
  apiKey: string;
  onApiKeyChange: (v: string) => void;
  maskedPreview: string;
  appId: string;
  onAppIdChange: (v: string) => void;
  groupId: string;
  onGroupIdChange: (v: string) => void;
}) {
  return (
    <div className="space-y-2.5 rounded-md bg-paper-2 p-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold">
        <Link2 aria-hidden="true" className="size-3.5 text-cool" />
        <span>访问密钥与同区域大模型密钥共享</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>共享已配置的大模型密钥</Label>
          <Select value={props.linkedLlmId} onValueChange={props.onLinkedLlmChange}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="NONE">单独填写访问密钥（不共享）</SelectItem>
              {props.llmVendors.map((llm) => (
                <SelectItem key={llm.id} value={llm.id}>
                  {llm.display_name}（{REGION_LABELS[llm.region]}）
                  {llm.region === props.region ? " · 同区域可共享" : " · 跨区域不可共享"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="tts-api-key">
            独立访问密钥 {props.maskedPreview ? `（已存 ${props.maskedPreview}）` : ""}
          </Label>
          <Input
            id="tts-api-key"
            type="password"
            disabled={props.linkedLlmId !== "NONE"}
            value={props.apiKey}
            onChange={(e) => props.onApiKeyChange(e.target.value)}
            placeholder={
              props.linkedLlmId !== "NONE" ? "已选择共享大模型密钥" : "输入语音服务访问密钥"
            }
            className="font-mono text-xs"
          />
        </div>
      </div>

      {(props.protocol === "volcengine_http" || props.protocol === "minimax_t2a") && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="tts-appid">应用标识 App ID（火山引擎选填）</Label>
            <Input
              id="tts-appid"
              value={props.appId}
              onChange={(e) => props.onAppIdChange(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tts-groupid">分组标识 Group ID（MiniMax 选填）</Label>
            <Input
              id="tts-groupid"
              value={props.groupId}
              onChange={(e) => props.onGroupIdChange(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function TtsInlineAuditionBox(props: {
  activePreset: TtsCatalogPreset | null;
  auditionVoice: string;
  onAuditionVoiceChange: (v: string) => void;
  auditionDomain: CacheDomain;
  onAuditionDomainChange: (d: CacheDomain) => void;
  auditionText: string;
  onAuditionTextChange: (t: string) => void;
  timeoutMs: number;
  onTimeoutMsChange: (ms: number) => void;
  priority: number;
  onPriorityChange: (p: number) => void;
  enabled: boolean;
  onEnabledChange: (b: boolean) => void;
  busy: boolean;
  auditioning: boolean;
  onAudition: () => void;
  auditionResult: TtsAuditionResponse | null;
}) {
  return (
    <div className="space-y-2.5 rounded-md bg-paper-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold">在线试听音色</span>
        <div className="flex items-center gap-2">
          <Label htmlFor="tts-timeout" className="text-xs">
            超时上限（毫秒）
          </Label>
          <Input
            id="tts-timeout"
            type="number"
            className="h-7 w-20 font-mono text-xs"
            value={props.timeoutMs}
            onChange={(e) =>
              props.onTimeoutMsChange(Math.max(1000, Number(e.target.value) || 12_000))
            }
          />
          <Label htmlFor="tts-prio" className="text-xs">
            优先级
          </Label>
          <Input
            id="tts-prio"
            type="number"
            className="h-7 w-14 font-mono text-xs"
            value={props.priority}
            onChange={(e) => props.onPriorityChange(Math.max(1, Number(e.target.value) || 1))}
          />
          <Switch checked={props.enabled} onCheckedChange={props.onEnabledChange} />
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {props.activePreset && props.activePreset.voices.length > 0 ? (
          <Select value={props.auditionVoice} onValueChange={props.onAuditionVoiceChange}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder="选择预设音色" />
            </SelectTrigger>
            <SelectContent position="popper">
              {props.activePreset.voices.map((v) => (
                <SelectItem key={v.voice_id} value={v.voice_id}>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            value={props.auditionVoice}
            onChange={(e) => props.onAuditionVoiceChange(e.target.value)}
            placeholder="输入试听音色名称"
            className="font-mono text-xs"
          />
        )}

        <Select
          value={props.auditionDomain}
          onValueChange={(v) => props.onAuditionDomainChange(v as CacheDomain)}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {CACHE_DOMAINS.map((d) => (
              <SelectItem key={d} value={d}>
                {CACHE_DOMAIN_LABELS[d]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="secondary"
          disabled={props.busy || !props.auditionText.trim()}
          onClick={props.onAudition}
        >
          <Volume2 className="mr-1.5 size-3.5" />
          {props.auditioning ? "正在合成试听…" : "立即试听音色"}
        </Button>
      </div>

      <Input
        value={props.auditionText}
        onChange={(e) => props.onAuditionTextChange(e.target.value)}
        placeholder="输入试听文本"
        className="text-xs"
      />

      {props.auditionResult?.ok && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-paper-3 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
            <span>
              音色 <span className="font-medium text-ink">{props.auditionResult.voice_used}</span>
            </span>
            <span>
              时长 <span className="measured text-ink">{props.auditionResult.duration_ms} ms</span>
            </span>
            <span>
              耗时{" "}
              <span className="measured text-ink">{props.auditionResult.tts_latency_ms} ms</span>
            </span>
            {props.auditionResult.cache_hit === true && <Badge variant="default">缓存命中</Badge>}
          </div>
          {(props.auditionResult.audio_base64 || props.auditionResult.audio_url) && (
            <audio
              controls
              src={
                props.auditionResult.audio_base64
                  ? `data:${props.auditionResult.mime_type || "audio/wav"};base64,${props.auditionResult.audio_base64}`
                  : props.auditionResult.audio_url
              }
              className="h-8 max-w-[260px]"
            >
              <track kind="captions" />
            </audio>
          )}
        </div>
      )}
    </div>
  );
}
