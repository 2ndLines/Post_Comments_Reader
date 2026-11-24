import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  WorkbenchApiError,
  apiDiscoverLlmModels,
  apiProbeLlmVendor,
  apiSaveLlmVendor,
} from "@/lib/api-client";
import {
  LLM_BILLING_MODE_LABELS,
  LLM_PROTOCOL_LABELS,
  LLM_ROLE_LABELS,
  REGION_LABELS,
  THINKING_MODE_LABELS,
} from "@/lib/ui-labels";
import {
  CURRENCY_CODES,
  type CurrencyCode,
  type DiscoveredLlmModel,
  LLM_BILLING_MODES,
  LLM_PROTOCOLS,
  LLM_ROLES,
  type LlmBillingConfig,
  type LlmBillingMode,
  type LlmCatalogPreset,
  type LlmInferenceParams,
  type LlmProbeResult,
  type LlmProtocolKind,
  type LlmRoleSlot,
  type LlmVendorInstance,
  REGION_CODES,
  type RegionCode,
} from "@/types/workbench";
import { Activity, CheckCircle2, Cpu, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

interface BillingDraftStrings {
  currency: CurrencyCode;
  billingMode: LlmBillingMode;
  inputPriceText: string;
  cachedInputPriceText: string;
  outputPriceText: string;
  pricePerCallText: string;
}

function validateBillingDraft(
  draft: BillingDraftStrings,
): { ok: true; billing: LlmBillingConfig } | { ok: false; reason: string } {
  if (draft.billingMode === "PER_1M_TOKENS") {
    if (draft.inputPriceText.trim() === "" || draft.outputPriceText.trim() === "") {
      return {
        ok: false,
        reason: "计费标准必填：按百万 Token 计费时须填写输入单价与输出单价（允许填 0，不可留空）。",
      };
    }
    const inPrice = Number(draft.inputPriceText);
    const cachedPrice =
      draft.cachedInputPriceText.trim() === "" ? 0 : Number(draft.cachedInputPriceText);
    const outPrice = Number(draft.outputPriceText);
    if (!Number.isFinite(inPrice) || inPrice < 0 || !Number.isFinite(outPrice) || outPrice < 0) {
      return { ok: false, reason: "计费单价必须为大于或等于 0 的有效数字。" };
    }
    return {
      ok: true,
      billing: {
        currency: draft.currency,
        billing_mode: "PER_1M_TOKENS",
        input_price_per_1m_tokens: inPrice,
        cached_input_price_per_1m_tokens: Math.max(
          0,
          Number.isFinite(cachedPrice) ? cachedPrice : 0,
        ),
        output_price_per_1m_tokens: outPrice,
        price_per_call: 0,
      },
    };
  }

  if (draft.pricePerCallText.trim() === "") {
    return { ok: false, reason: "计费标准必填：按调用次数计费时须填写单次价格。" };
  }
  const perCall = Number(draft.pricePerCallText);
  if (!Number.isFinite(perCall) || perCall < 0) {
    return { ok: false, reason: "单次调用价格必须为大于或等于 0 的有效数字。" };
  }
  return {
    ok: true,
    billing: {
      currency: draft.currency,
      billing_mode: "PER_CALL",
      input_price_per_1m_tokens: 0,
      cached_input_price_per_1m_tokens: 0,
      output_price_per_1m_tokens: 0,
      price_per_call: perCall,
    },
  };
}

function formatVendorError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "供应商请求失败";
}

function buildDiscoveryValidationError(
  trimmedUrl: string,
  trimmedKey: string,
  hasSavedKey: boolean,
): string | null {
  if (!trimmedUrl) {
    return "请先填写服务接口地址。";
  }
  if (!trimmedKey && !hasSavedKey) {
    return "请先输入访问密钥后再获取可用模型。";
  }
  return null;
}

function filterDiscoveredModels(models: DiscoveredLlmModel[], query: string): DiscoveredLlmModel[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return models;
  }
  return models.filter(
    (m) =>
      m.model_id.toLowerCase().includes(q) ||
      m.display_name.toLowerCase().includes(q) ||
      m.owned_by.toLowerCase().includes(q),
  );
}

function formatDiscoveredOptionLabel(m: DiscoveredLlmModel): string {
  return m.display_name && m.display_name !== m.model_id
    ? `${m.model_id} (${m.display_name})`
    : m.model_id;
}

function DiscoveredModelsSelect(props: {
  models: DiscoveredLlmModel[];
  selectedModelId: string;
  onPickModel: (modelId: string) => void;
}) {
  const [filterText, setFilterText] = useState("");
  const filteredModels = useMemo(
    () => filterDiscoveredModels(props.models, filterText),
    [props.models, filterText],
  );
  const currentInFiltered = filteredModels.some((m) => m.model_id === props.selectedModelId);
  const placeholder =
    filteredModels.length > 0
      ? `从接口返回的 ${filteredModels.length} 个模型中选择`
      : "无匹配模型，请调整筛选词";

  return (
    <div className="space-y-2">
      {props.models.length > 10 ? (
        <Input
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder={`筛选模型名称（共 ${props.models.length} 个）...`}
          className="h-8 text-xs"
        />
      ) : null}
      <Select
        value={currentInFiltered ? props.selectedModelId : ""}
        onValueChange={props.onPickModel}
      >
        <SelectTrigger className="w-full font-mono text-xs">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-72">
          {filteredModels.map((m) => (
            <SelectItem key={m.model_id} value={m.model_id} className="font-mono text-xs">
              {formatDiscoveredOptionLabel(m)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ModelDiscoverySection(props: {
  models: DiscoveredLlmModel[];
  selectedModelId: string;
  notice: string | null;
  error: string | null;
  discovering: boolean;
  canDiscover: boolean;
  onDiscover: () => void;
  onPickModel: (modelId: string) => void;
}) {
  const showPanel = props.models.length > 0 || Boolean(props.notice) || Boolean(props.error);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          可用模型列表（基于当前接口地址与访问密钥实时查询）
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          disabled={!props.canDiscover}
          onClick={props.onDiscover}
        >
          <RefreshCw className={props.discovering ? "size-3.5 animate-spin" : "size-3.5"} />
          {props.discovering ? "获取中..." : "获取可用模型"}
        </Button>
      </div>

      {showPanel ? (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          {props.error ? <p className="text-xs text-destructive">{props.error}</p> : null}
          {props.notice ? <p className="text-xs text-muted-foreground">{props.notice}</p> : null}
          {props.models.length > 0 ? (
            <DiscoveredModelsSelect
              models={props.models}
              selectedModelId={props.selectedModelId}
              onPickModel={props.onPickModel}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface LlmVendorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: readonly LlmCatalogPreset[];
  editingVendor: LlmVendorInstance | null;
  onSaved: (vendor: LlmVendorInstance) => void;
}

export function LlmVendorDialog({
  open,
  onOpenChange,
  catalog,
  editingVendor,
  onSaved,
}: LlmVendorDialogProps) {
  const [presetKey, setPresetKey] = useState("deepseek");
  const [displayName, setDisplayName] = useState("");
  const [region, setRegion] = useState<RegionCode>("CN-Region");
  const [protocol, setProtocol] = useState<LlmProtocolKind>("openai_compatible");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [modelId, setModelId] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [priority, setPriority] = useState(1);
  const [timeoutMs, setTimeoutMs] = useState(20_000);
  const [roles, setRoles] = useState<LlmRoleSlot[]>([
    "selector",
    "translator",
    "verifier",
    "moderator",
  ]);
  const [billingDraft, setBillingDraft] = useState<BillingDraftStrings>({
    currency: "CNY",
    billingMode: "PER_1M_TOKENS",
    inputPriceText: "1.0",
    cachedInputPriceText: "0.25",
    outputPriceText: "4.0",
    pricePerCallText: "0",
  });
  const [inferenceParams, setInferenceParams] = useState<LlmInferenceParams>({
    temperature: 0.2,
    top_p: 0.95,
    max_tokens: 2048,
    thinking_mode: "disabled",
    thinking_budget_tokens: 0,
    seed: null,
  });

  const [busyMode, setBusyMode] = useState<"probe" | "discover" | "save" | null>(null);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<LlmProbeResult | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredLlmModel[]>([]);
  const [discoveryNotice, setDiscoveryNotice] = useState<string | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);

  const selectedPreset = catalog.find((c) => c.vendor_key === presetKey) ?? null;

  const resetDiscovery = useCallback(() => {
    setDiscoveredModels([]);
    setDiscoveryNotice(null);
    setDiscoveryError(null);
  }, []);

  const applyPresetSelection = useCallback(
    (nextKey: string) => {
      setPresetKey(nextKey);
      setErrorAlert(null);
      setProbeResult(null);
      resetDiscovery();
      const preset = catalog.find((c) => c.vendor_key === nextKey);
      if (!preset) {
        return;
      }
      setDisplayName(nextKey === "custom" ? "自定义大模型供应商" : preset.display_name);
      setRegion(preset.default_region);
      setProtocol(preset.protocol);
      setBaseUrl(preset.default_base_url);
      const firstModel = preset.models[0];
      if (firstModel) {
        setModelId(firstModel.model_id);
        const b = firstModel.default_billing;
        setBillingDraft({
          currency: b.currency,
          billingMode: b.billing_mode,
          inputPriceText: String(b.input_price_per_1m_tokens),
          cachedInputPriceText: String(b.cached_input_price_per_1m_tokens),
          outputPriceText: String(b.output_price_per_1m_tokens),
          pricePerCallText: String(b.price_per_call),
        });
      } else {
        setModelId("");
        setBillingDraft({
          currency: "CNY",
          billingMode: "PER_1M_TOKENS",
          inputPriceText: "",
          cachedInputPriceText: "0",
          outputPriceText: "",
          pricePerCallText: "",
        });
      }
    },
    [catalog, resetDiscovery],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setErrorAlert(null);
    setProbeResult(null);
    resetDiscovery();
    setApiKey("");
    if (editingVendor) {
      setPresetKey(editingVendor.preset_vendor_key || "custom");
      setDisplayName(editingVendor.display_name);
      setRegion(editingVendor.region === "ALL-Regions" ? "CN-Region" : editingVendor.region);
      setProtocol(editingVendor.protocol);
      setBaseUrl(editingVendor.base_url);
      setModelId(editingVendor.model_id);
      setEnabled(editingVendor.enabled);
      setPriority(editingVendor.priority);
      setTimeoutMs(editingVendor.timeout_ms);
      setRoles(editingVendor.roles.length > 0 ? editingVendor.roles : ["selector", "translator"]);
      setBillingDraft({
        currency: editingVendor.billing.currency,
        billingMode: editingVendor.billing.billing_mode,
        inputPriceText: String(editingVendor.billing.input_price_per_1m_tokens),
        cachedInputPriceText: String(editingVendor.billing.cached_input_price_per_1m_tokens),
        outputPriceText: String(editingVendor.billing.output_price_per_1m_tokens),
        pricePerCallText: String(editingVendor.billing.price_per_call),
      });
      setInferenceParams(editingVendor.inference_params);
      return;
    }
    const initialKey = catalog[0]?.vendor_key ?? "deepseek";
    applyPresetSelection(initialKey);
  }, [open, editingVendor, catalog, applyPresetSelection, resetDiscovery]);

  const handleModelCandidatePick = (candidateId: string) => {
    setModelId(candidateId);
    const matched =
      selectedPreset?.models.find((m) => m.model_id === candidateId) ??
      catalog.flatMap((c) => c.models).find((m) => m.model_id === candidateId);
    if (matched) {
      const b = matched.default_billing;
      setBillingDraft({
        currency: b.currency,
        billingMode: b.billing_mode,
        inputPriceText: String(b.input_price_per_1m_tokens),
        cachedInputPriceText: String(b.cached_input_price_per_1m_tokens),
        outputPriceText: String(b.output_price_per_1m_tokens),
        pricePerCallText: String(b.price_per_call),
      });
    }
  };

  const handleDiscoverModels = async () => {
    setDiscoveryError(null);
    setDiscoveryNotice(null);
    const trimmedUrl = baseUrl.trim();
    const trimmedKey = apiKey.trim();
    const validationErr = buildDiscoveryValidationError(
      trimmedUrl,
      trimmedKey,
      Boolean(editingVendor?.has_api_key),
    );
    if (validationErr) {
      setDiscoveryError(validationErr);
      return;
    }
    setBusyMode("discover");
    try {
      const payload = {
        protocol,
        base_url: trimmedUrl,
        timeout_ms: Math.min(Math.max(timeoutMs, 1000), 30_000),
        ...(trimmedKey ? { api_key: trimmedKey } : { vendor_id: editingVendor?.id }),
      };
      const res = await apiDiscoverLlmModels(payload);
      if (!res.ok) {
        setDiscoveredModels([]);
        setDiscoveryError(res.error_detail || "未能获取可用模型列表，请改用预设候选或手动输入。");
        return;
      }
      setDiscoveredModels(res.models);
      setDiscoveryNotice(`已从接口获取 ${res.models.length} 个可用模型（${res.latency_ms} ms）。`);
      const firstDiscovered = res.models[0];
      if (!modelId.trim() && firstDiscovered) {
        handleModelCandidatePick(firstDiscovered.model_id);
      }
    } catch (err) {
      setDiscoveredModels([]);
      setDiscoveryError(formatVendorError(err));
    } finally {
      setBusyMode(null);
    }
  };

  const toggleRole = (role: LlmRoleSlot, checked: boolean) => {
    setRoles((prev) => {
      const set = new Set(prev);
      if (checked) {
        set.add(role);
      } else {
        set.delete(role);
      }
      return Array.from(set);
    });
  };

  const handleProbeDraft = async () => {
    setErrorAlert(null);
    setProbeResult(null);
    const billingCheck = validateBillingDraft(billingDraft);
    const effectiveBilling = billingCheck.ok ? billingCheck.billing : undefined;
    setBusyMode("probe");
    try {
      const useSavedId = Boolean(editingVendor && apiKey.trim() === "");
      const res = await apiProbeLlmVendor(
        useSavedId && editingVendor
          ? {
              vendor_id: editingVendor.id,
              model_id: modelId.trim(),
              inference_params: inferenceParams,
            }
          : {
              protocol,
              base_url: baseUrl.trim(),
              api_key: apiKey.trim(),
              model_id: modelId.trim(),
              billing: effectiveBilling,
              inference_params: inferenceParams,
            },
      );
      setProbeResult(res);
      if (!res.ok) {
        setErrorAlert(res.error_detail || "连通测试未通过，请核查接口地址、模型名称与访问密钥。");
      }
    } catch (err) {
      setErrorAlert(formatVendorError(err));
    } finally {
      setBusyMode(null);
    }
  };

  const handleSave = async () => {
    setErrorAlert(null);
    if (!displayName.trim() || !baseUrl.trim() || !modelId.trim()) {
      setErrorAlert("请完整填写显示名称、服务接口地址与模型名称。");
      return;
    }
    const billingCheck = validateBillingDraft(billingDraft);
    if (!billingCheck.ok) {
      setErrorAlert(billingCheck.reason);
      return;
    }
    setBusyMode("save");
    try {
      const saved = await apiSaveLlmVendor({
        ...(editingVendor ? { id: editingVendor.id } : {}),
        preset_vendor_key: presetKey,
        display_name: displayName.trim(),
        region,
        protocol,
        base_url: baseUrl.trim(),
        ...(apiKey.trim().length > 0 ? { api_key: apiKey.trim() } : {}),
        model_id: modelId.trim(),
        enabled,
        priority,
        roles: roles.length > 0 ? roles : ["selector", "translator"],
        timeout_ms: timeoutMs,
        billing: billingCheck.billing,
        inference_params: inferenceParams,
      });
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setErrorAlert(formatVendorError(err));
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cpu aria-hidden="true" className="size-4 text-primary" />
            {editingVendor
              ? `编辑大模型供应商 · ${editingVendor.display_name}`
              : "新增大模型供应商"}
          </DialogTitle>
          <DialogDescription>
            选择预设厂商可自动填入接口地址、候选模型与参考单价，也可手动填写自定义模型与计费标准。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {errorAlert && (
            <Alert variant="destructive">
              <AlertTitle>配置或连通异常</AlertTitle>
              <AlertDescription className="break-all">{errorAlert}</AlertDescription>
            </Alert>
          )}

          {probeResult?.ok && (
            <Alert>
              <CheckCircle2 aria-hidden="true" className="size-4 text-ok" />
              <AlertTitle>
                连通测试通过（<span className="measured">{probeResult.latency_ms} ms</span>）
              </AlertTitle>
              <AlertDescription className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                <span>
                  模型 <code className="measured">{probeResult.model_id}</code> 回复：「
                  {probeResult.sample_reply}」
                </span>
                <span>
                  Token 用量{" "}
                  <span className="measured">
                    {probeResult.usage.input_tokens} / {probeResult.usage.output_tokens}
                  </span>
                </span>
                <span>
                  单次预估费用{" "}
                  <span className="measured">
                    {probeResult.estimated_cost.currency}{" "}
                    {probeResult.estimated_cost.amount.toFixed(6)}
                  </span>
                </span>
              </AlertDescription>
            </Alert>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>预设厂商模板</Label>
              <Select value={presetKey} onValueChange={applyPresetSelection}>
                <SelectTrigger className="w-full" aria-label="大模型厂商预设模板">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {catalog.map((c) => (
                    <SelectItem key={c.vendor_key} value={c.vendor_key}>
                      {c.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-disp-name">显示名称</Label>
              <Input
                id="llm-disp-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 DeepSeek 主力编导模型"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label>所属区域</Label>
              <Select value={region} onValueChange={(v) => setRegion(v as RegionCode)}>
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
              <Label>接口类型</Label>
              <Select value={protocol} onValueChange={(v) => setProtocol(v as LlmProtocolKind)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {LLM_PROTOCOLS.map((p) => (
                    <SelectItem key={p} value={p}>
                      {LLM_PROTOCOL_LABELS[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-timeout-ms">超时上限（毫秒）</Label>
              <Input
                id="llm-timeout-ms"
                type="number"
                min={1000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Math.max(1000, Number(e.target.value) || 20_000))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="llm-base-url">服务接口地址</Label>
              <Input
                id="llm-base-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="llm-api-key">
                访问密钥{" "}
                {editingVendor?.has_api_key ? (
                  <span className="text-muted-foreground">
                    （留空保留原密钥 {editingVendor.masked_key_preview}）
                  </span>
                ) : null}
              </Label>
              <Input
                id="llm-api-key"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={editingVendor?.has_api_key ? "已配置密钥，留空不修改" : "输入访问密钥"}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <ModelDiscoverySection
            models={discoveredModels}
            selectedModelId={modelId}
            notice={discoveryNotice}
            error={discoveryError}
            discovering={busyMode === "discover"}
            canDiscover={
              busyMode === null &&
              Boolean(baseUrl.trim()) &&
              Boolean(apiKey.trim() || editingVendor?.has_api_key)
            }
            onDiscover={() => void handleDiscoverModels()}
            onPickModel={handleModelCandidatePick}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            {selectedPreset && selectedPreset.models.length > 0 && (
              <div className="space-y-1.5">
                <Label>预设候选模型（选择后同步参考单价）</Label>
                <Select value={modelId} onValueChange={handleModelCandidatePick}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="从候选模型中选择" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {selectedPreset.models.map((m) => (
                      <SelectItem key={m.model_id} value={m.model_id}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="llm-model-id">模型名称（可手动输入新模型）</Label>
              <Input
                id="llm-model-id"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="如 gemini-3.5-flash-lite / deepseek-flash"
                className="font-mono text-xs"
              />
            </div>
          </div>

          <Separator />

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">计费标准</span>
              <Badge variant="outline" className="text-[10px]">
                保存前必填
              </Badge>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>结算币种</Label>
                <Select
                  value={billingDraft.currency}
                  onValueChange={(v) =>
                    setBillingDraft((b) => ({ ...b, currency: v as CurrencyCode }))
                  }
                >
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
              <div className="space-y-1.5">
                <Label>计费方式</Label>
                <Select
                  value={billingDraft.billingMode}
                  onValueChange={(v) =>
                    setBillingDraft((b) => ({ ...b, billingMode: v as LlmBillingMode }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {LLM_BILLING_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {LLM_BILLING_MODE_LABELS[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {billingDraft.billingMode === "PER_1M_TOKENS" ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="llm-in-price">输入单价（每百万 Token）*</Label>
                  <Input
                    id="llm-in-price"
                    type="number"
                    step="0.01"
                    value={billingDraft.inputPriceText}
                    onChange={(e) =>
                      setBillingDraft((b) => ({ ...b, inputPriceText: e.target.value }))
                    }
                    placeholder="必填"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="llm-cache-price">缓存命中输入价（每百万 Token）</Label>
                  <Input
                    id="llm-cache-price"
                    type="number"
                    step="0.01"
                    value={billingDraft.cachedInputPriceText}
                    onChange={(e) =>
                      setBillingDraft((b) => ({ ...b, cachedInputPriceText: e.target.value }))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="llm-out-price">输出单价（每百万 Token）*</Label>
                  <Input
                    id="llm-out-price"
                    type="number"
                    step="0.01"
                    value={billingDraft.outputPriceText}
                    onChange={(e) =>
                      setBillingDraft((b) => ({ ...b, outputPriceText: e.target.value }))
                    }
                    placeholder="必填"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="llm-call-price">单次调用价格 *</Label>
                <Input
                  id="llm-call-price"
                  type="number"
                  step="0.001"
                  value={billingDraft.pricePerCallText}
                  onChange={(e) =>
                    setBillingDraft((b) => ({ ...b, pricePerCallText: e.target.value }))
                  }
                />
              </div>
            )}
          </div>

          <Separator />

          <div className="space-y-2.5">
            <div className="text-xs font-semibold">模型生成参数</div>
            <div className="grid gap-3 sm:grid-cols-5">
              <div className="space-y-1.5">
                <Label htmlFor="inf-temp">生成随机度</Label>
                <Input
                  id="inf-temp"
                  type="number"
                  step="0.05"
                  min={0}
                  max={2}
                  value={inferenceParams.temperature}
                  onChange={(e) =>
                    setInferenceParams((p) => ({
                      ...p,
                      temperature: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inf-topp">采样范围</Label>
                <Input
                  id="inf-topp"
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={inferenceParams.top_p}
                  onChange={(e) =>
                    setInferenceParams((p) => ({
                      ...p,
                      top_p: Number(e.target.value) || 0.95,
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inf-maxtok">最大输出长度</Label>
                <Input
                  id="inf-maxtok"
                  type="number"
                  min={64}
                  value={inferenceParams.max_tokens}
                  onChange={(e) =>
                    setInferenceParams((p) => ({
                      ...p,
                      max_tokens: Math.max(64, Number.parseInt(e.target.value, 10) || 2048),
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label>深度思考模式</Label>
                <Select
                  value={inferenceParams.thinking_mode}
                  onValueChange={(v) =>
                    setInferenceParams((p) => ({
                      ...p,
                      thinking_mode: v as LlmInferenceParams["thinking_mode"],
                    }))
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="disabled">{THINKING_MODE_LABELS.disabled}</SelectItem>
                    <SelectItem value="enabled">{THINKING_MODE_LABELS.enabled}</SelectItem>
                    <SelectItem value="auto">{THINKING_MODE_LABELS.auto}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="inf-seed">固定随机种子（可选）</Label>
                <Input
                  id="inf-seed"
                  type="number"
                  placeholder="留空不固定"
                  value={inferenceParams.seed ?? ""}
                  onChange={(e) =>
                    setInferenceParams((p) => ({
                      ...p,
                      seed:
                        e.target.value.trim() === "" ? null : Number.parseInt(e.target.value, 10),
                    }))
                  }
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium">承担任务角色：</span>
              {LLM_ROLES.map((role) => {
                const roleId = `llm-role-${role}`;
                return (
                  <div key={role} className="flex items-center gap-1.5">
                    <Checkbox
                      id={roleId}
                      checked={roles.includes(role)}
                      onCheckedChange={(c) => toggleRole(role, c === true)}
                    />
                    <Label htmlFor={roleId} className="cursor-pointer text-xs">
                      {LLM_ROLE_LABELS[role]}
                    </Label>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="llm-priority" className="text-xs">
                优先级
              </Label>
              <Input
                id="llm-priority"
                type="number"
                min={1}
                className="h-7 w-16 font-mono text-xs"
                value={priority}
                onChange={(e) => setPriority(Math.max(1, Number.parseInt(e.target.value, 10) || 1))}
              />
              <Label htmlFor="llm-enabled" className="text-xs">
                启用
              </Label>
              <Switch id="llm-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </div>
          </div>
        </div>

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            variant="secondary"
            disabled={busyMode !== null || !baseUrl.trim() || !modelId.trim()}
            onClick={() => {
              void handleProbeDraft();
            }}
          >
            <Activity className="mr-1.5 size-3.5" />
            {busyMode === "probe" ? "正在测试连通…" : "测试连通与费用估算"}
          </Button>
          <div className="flex items-center gap-2">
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
              {busyMode === "save" ? "正在保存…" : "保存大模型供应商"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
