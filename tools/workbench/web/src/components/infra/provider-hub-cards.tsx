import type { VendorCheckRecord } from "@/components/infra/infra-readiness";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  LANGUAGE_LABELS,
  LLM_PROTOCOL_LABELS,
  LLM_ROLE_LABELS,
  REGION_LABELS,
  TTS_BILLING_MODE_LABELS,
  TTS_PROTOCOL_LABELS,
} from "@/lib/ui-labels";
import type {
  LlmVendorInstance,
  ModelCapabilityKind,
  ProviderAccountView,
  TargetLanguageCode,
  TtsVendorInstance,
} from "@/types/workbench";
import {
  Activity,
  AudioLines,
  Cpu,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Volume2,
} from "lucide-react";

function formatLanguageChip(code: string): string {
  const known = LANGUAGE_LABELS[code as TargetLanguageCode];
  return known ? `${known}` : code;
}

function formatLlmBillingShort(v: LlmVendorInstance): string {
  if (v.billing.billing_mode === "PER_CALL") {
    return `${v.billing.currency} ${v.billing.price_per_call}/次`;
  }
  return `${v.billing.currency} ${v.billing.input_price_per_1m_tokens}/${v.billing.output_price_per_1m_tokens} (百万Token)`;
}

function formatTtsBillingShort(v: TtsVendorInstance): string {
  return `${v.billing.currency} ${v.billing.price_rate} · ${TTS_BILLING_MODE_LABELS[v.billing.billing_mode]}`;
}

function AttachedLlmRow(props: {
  model: LlmVendorInstance;
  probing: boolean;
  toggling: boolean;
  check?: VendorCheckRecord;
  onToggleEnabled: (next: boolean) => void;
  onProbe: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { model } = props;
  const langs = model.supported_languages ?? [];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-3.5 py-2.5">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold text-ink">{model.model_id}</span>
          <Badge variant="outline" className="text-[10px]">
            {LLM_PROTOCOL_LABELS[model.protocol]}
          </Badge>
          {model.roles.map((r) => (
            <Badge key={r} variant="secondary" className="text-[10px]">
              {LLM_ROLE_LABELS[r]}
            </Badge>
          ))}
          {props.check ? (
            <Badge variant={props.check.ok ? "ok" : "destructive"} className="text-[10px]">
              {props.check.summary}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="truncate font-mono">{model.base_url}</span>
          <span>计价：{formatLlmBillingShort(model)}</span>
          {langs.length > 0 ? (
            <span>语言：{langs.slice(0, 4).map(formatLanguageChip).join(" / ")}</span>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <Switch
          checked={model.enabled}
          disabled={props.toggling}
          aria-label={`启用 ${model.model_id}`}
          onCheckedChange={props.onToggleEnabled}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          disabled={props.probing}
          onClick={props.onProbe}
        >
          <Activity aria-hidden="true" className="size-3" />
          {props.probing ? "探测中" : "探测"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0"
          aria-label={`编辑 ${model.model_id}`}
          onClick={props.onEdit}
        >
          <Pencil aria-hidden="true" className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 text-destructive"
          aria-label={`删除 ${model.model_id}`}
          onClick={props.onDelete}
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function AttachedTtsRow(props: {
  model: TtsVendorInstance;
  auditioning: boolean;
  toggling: boolean;
  check?: VendorCheckRecord;
  onToggleEnabled: (next: boolean) => void;
  onAudition: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { model } = props;
  const langs = model.supported_languages ?? [];
  const hostVoice = model.voice_map.HOST_PRIMARY || Object.values(model.voice_map)[0] || "默认音色";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-3.5 py-2.5">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold text-ink">{model.model_id}</span>
          <Badge variant="outline" className="text-[10px]">
            {TTS_PROTOCOL_LABELS[model.protocol]}
          </Badge>
          <Badge variant="secondary" className="font-mono text-[10px]">
            默认音色 {hostVoice}
          </Badge>
          {props.check ? (
            <Badge variant={props.check.ok ? "ok" : "destructive"} className="text-[10px]">
              {props.check.summary}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="truncate font-mono">{model.base_url}</span>
          <span>计价：{formatTtsBillingShort(model)}</span>
          {langs.length > 0 ? (
            <span>语言：{langs.slice(0, 4).map(formatLanguageChip).join(" / ")}</span>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <Switch
          checked={model.enabled}
          disabled={props.toggling}
          aria-label={`启用 ${model.model_id}`}
          onCheckedChange={props.onToggleEnabled}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          disabled={props.auditioning}
          onClick={props.onAudition}
        >
          <Volume2 aria-hidden="true" className="size-3" />
          {props.auditioning ? "合成中" : "试听"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0"
          aria-label={`编辑 ${model.model_id}`}
          onClick={props.onEdit}
        >
          <Pencil aria-hidden="true" className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 text-destructive"
          aria-label={`删除 ${model.model_id}`}
          onClick={props.onDelete}
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function ProviderHubCard(props: {
  provider: ProviderAccountView;
  llmModels: readonly LlmVendorInstance[];
  ttsModels: readonly TtsVendorInstance[];
  storedModelCount: number;
  discovering: boolean;
  probingIds: ReadonlySet<string>;
  auditioningId: string | null;
  togglingId: string | null;
  checkMap: Readonly<Record<string, VendorCheckRecord>>;
  onEditProvider: () => void;
  onDeleteProvider: () => void;
  onDiscoverModels: () => void;
  onAttachModel: (capability: ModelCapabilityKind) => void;
  onEditLlm: (model: LlmVendorInstance) => void;
  onEditTts: (model: TtsVendorInstance) => void;
  onToggleLlm: (model: LlmVendorInstance, enabled: boolean) => void;
  onToggleTts: (model: TtsVendorInstance, enabled: boolean) => void;
  onProbeLlm: (model: LlmVendorInstance) => void;
  onAuditionTts: (model: TtsVendorInstance) => void;
  onDeleteLlm: (model: LlmVendorInstance) => void;
  onDeleteTts: (model: TtsVendorInstance) => void;
}) {
  const { provider, llmModels, ttsModels } = props;
  const hasModels = llmModels.length > 0 || ttsModels.length > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">{provider.display_name}</CardTitle>
              <Badge variant="outline">{REGION_LABELS[provider.region]}</Badge>
              <Badge variant={provider.has_api_key ? "ok" : "destructive"} className="gap-1">
                <KeyRound aria-hidden="true" className="size-3" />
                {provider.has_api_key ? `已存密钥 ${provider.masked_key_preview}` : "未配置密钥"}
              </Badge>
              <Badge variant="secondary" className="text-[11px]">
                模型库 {props.storedModelCount} 个
              </Badge>
            </div>
            <CardDescription className="text-xs">
              共享同一份厂商访问凭证，按需挂载多个文本大模型与语音合成模型；选中模型时自动回填接口地址、音色、支持语言与计价方式。
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={props.discovering || !provider.has_api_key}
              onClick={props.onDiscoverModels}
            >
              <RefreshCw
                aria-hidden="true"
                className={`size-3.5 ${props.discovering ? "animate-spin" : ""}`}
              />
              {props.discovering ? "同步中..." : "同步可用模型"}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => props.onAttachModel("llm")}
            >
              <Plus aria-hidden="true" className="size-3.5" />
              挂载大模型
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => props.onAttachModel("tts")}
            >
              <Plus aria-hidden="true" className="size-3.5" />
              挂载语音模型
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs"
              onClick={props.onEditProvider}
            >
              <Pencil aria-hidden="true" className="size-3.5" />
              凭证
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-destructive"
              aria-label={`删除厂商 ${provider.display_name}`}
              onClick={props.onDeleteProvider}
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!hasModels ? (
          <div className="rounded-lg border border-dashed px-4 py-5 text-center text-xs text-muted-foreground">
            尚未在该厂商下挂载专项模型。可先点击「同步可用模型」，或直接点击「挂载大模型」/「挂载语音模型」。
          </div>
        ) : null}

        {llmModels.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <Cpu aria-hidden="true" className="size-3.5" />
              <span>文本大模型 ({llmModels.length})</span>
            </div>
            <div className="space-y-2">
              {llmModels.map((m) => (
                <AttachedLlmRow
                  key={m.id}
                  model={m}
                  probing={props.probingIds.has(m.id)}
                  toggling={props.togglingId === m.id}
                  {...(props.checkMap[m.id] ? { check: props.checkMap[m.id] } : {})}
                  onToggleEnabled={(next) => props.onToggleLlm(m, next)}
                  onProbe={() => props.onProbeLlm(m)}
                  onEdit={() => props.onEditLlm(m)}
                  onDelete={() => props.onDeleteLlm(m)}
                />
              ))}
            </div>
          </div>
        ) : null}

        {ttsModels.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
              <AudioLines aria-hidden="true" className="size-3.5" />
              <span>语音合成模型 ({ttsModels.length})</span>
            </div>
            <div className="space-y-2">
              {ttsModels.map((m) => (
                <AttachedTtsRow
                  key={m.id}
                  model={m}
                  auditioning={props.auditioningId === m.id}
                  toggling={props.togglingId === m.id}
                  {...(props.checkMap[m.id] ? { check: props.checkMap[m.id] } : {})}
                  onToggleEnabled={(next) => props.onToggleTts(m, next)}
                  onAudition={() => props.onAuditionTts(m)}
                  onEdit={() => props.onEditTts(m)}
                  onDelete={() => props.onDeleteTts(m)}
                />
              ))}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
