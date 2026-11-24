import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  LANGUAGE_LABELS,
  LLM_BILLING_MODE_LABELS,
  LLM_ROLE_LABELS,
  TTS_BILLING_MODE_LABELS,
} from "@/lib/ui-labels";
import {
  CURRENCY_CODES,
  type CurrencyCode,
  LLM_BILLING_MODES,
  LLM_ROLES,
  type LlmBillingConfig,
  type LlmBillingMode,
  type LlmRoleSlot,
  TARGET_LANGUAGES,
  TTS_BILLING_MODES,
  type TtsBillingConfig,
  type TtsBillingMode,
  type TtsPresetVoiceOption,
  type TtsProtocolKind,
} from "@/types/workbench";
import { Plus, RefreshCw, X } from "lucide-react";
import { useState } from "react";

export function LanguageChipsEditor(props: {
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const toggleLang = (code: string) => {
    if (props.selected.includes(code)) {
      props.onChange(props.selected.filter((item) => item !== code));
      return;
    }
    props.onChange([...props.selected, code]);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs">支持语种（已关联 {props.selected.length} 项）</Label>
        <span className="text-[11px] text-muted-foreground">点击标签可增删并随模型持久保存</span>
      </div>
      <div className="flex flex-wrap gap-1.5 rounded-lg border bg-muted/20 p-2">
        {TARGET_LANGUAGES.map((code) => {
          const active = props.selected.includes(code);
          return (
            <button
              key={code}
              type="button"
              onClick={() => toggleLang(code)}
              className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-accent"
              }`}
            >
              {LANGUAGE_LABELS[code]} ({code})
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LlmRoleSelector(props: {
  roles: readonly LlmRoleSlot[];
  onChange: (next: LlmRoleSlot[]) => void;
}) {
  const toggleRole = (role: LlmRoleSlot) => {
    if (props.roles.includes(role)) {
      if (props.roles.length === 1) {
        return;
      }
      props.onChange(props.roles.filter((item) => item !== role));
      return;
    }
    props.onChange([...props.roles, role]);
  };

  return (
    <div className="space-y-1.5">
      <Label className="text-xs">承担编排角色</Label>
      <div className="flex flex-wrap gap-1.5">
        {LLM_ROLES.map((role) => {
          const active = props.roles.includes(role);
          return (
            <button
              key={role}
              type="button"
              onClick={() => toggleRole(role)}
              className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-accent"
              }`}
            >
              {LLM_ROLE_LABELS[role]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LlmBillingFields(props: {
  billing: LlmBillingConfig;
  onChange: (next: LlmBillingConfig) => void;
}) {
  const { billing, onChange } = props;
  return (
    <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
      <div className="text-xs font-medium text-ink">计价方式（大模型）</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs">结算币种</Label>
          <Select
            value={billing.currency}
            onValueChange={(v) => onChange({ ...billing, currency: v as CurrencyCode })}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CURRENCY_CODES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">计费维度</Label>
          <Select
            value={billing.billing_mode}
            onValueChange={(v) => onChange({ ...billing, billing_mode: v as LlmBillingMode })}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LLM_BILLING_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {LLM_BILLING_MODE_LABELS[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {billing.billing_mode === "PER_1M_TOKENS" ? (
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="space-y-1">
            <Label className="text-[11px]">输入单价 (/百万Token)</Label>
            <Input
              type="number"
              step="0.01"
              min="0"
              className="h-8 text-xs"
              value={billing.input_price_per_1m_tokens}
              onChange={(e) =>
                onChange({ ...billing, input_price_per_1m_tokens: Number(e.target.value) || 0 })
              }
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">缓存命中输入 (/百万Token)</Label>
            <Input
              type="number"
              step="0.01"
              min="0"
              className="h-8 text-xs"
              value={billing.cached_input_price_per_1m_tokens}
              onChange={(e) =>
                onChange({
                  ...billing,
                  cached_input_price_per_1m_tokens: Number(e.target.value) || 0,
                })
              }
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">输出单价 (/百万Token)</Label>
            <Input
              type="number"
              step="0.01"
              min="0"
              className="h-8 text-xs"
              value={billing.output_price_per_1m_tokens}
              onChange={(e) =>
                onChange({ ...billing, output_price_per_1m_tokens: Number(e.target.value) || 0 })
              }
            />
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <Label className="text-[11px]">单次调用费用</Label>
          <Input
            type="number"
            step="0.0001"
            min="0"
            className="h-8 text-xs"
            value={billing.price_per_call}
            onChange={(e) => onChange({ ...billing, price_per_call: Number(e.target.value) || 0 })}
          />
        </div>
      )}
    </div>
  );
}

export function TtsBillingFields(props: {
  billing: TtsBillingConfig;
  onChange: (next: TtsBillingConfig) => void;
}) {
  const { billing, onChange } = props;
  return (
    <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3">
      <div className="text-xs font-medium text-ink">计价方式（语音合成）</div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label className="text-xs">结算币种</Label>
          <Select
            value={billing.currency}
            onValueChange={(v) => onChange({ ...billing, currency: v as CurrencyCode })}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CURRENCY_CODES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">计费维度</Label>
          <Select
            value={billing.billing_mode}
            onValueChange={(v) => onChange({ ...billing, billing_mode: v as TtsBillingMode })}
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TTS_BILLING_MODES.map((m) => (
                <SelectItem key={m} value={m}>
                  {TTS_BILLING_MODE_LABELS[m]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">费率单价</Label>
          <Input
            type="number"
            step="0.01"
            min="0"
            className="h-8 text-xs"
            value={billing.price_rate}
            onChange={(e) => onChange({ ...billing, price_rate: Number(e.target.value) || 0 })}
          />
        </div>
      </div>
    </div>
  );
}

export function TtsVoiceLibraryEditor(props: {
  protocol: TtsProtocolKind;
  hasApiKey: boolean;
  syncingVoices: boolean;
  voices: readonly TtsPresetVoiceOption[];
  onVoicesChange: (next: TtsPresetVoiceOption[]) => void;
  onSyncVoices: () => void;
}) {
  const [newVoiceId, setNewVoiceId] = useState("");
  const [newVoiceLabel, setNewVoiceLabel] = useState("");
  const [filterText, setFilterText] = useState("");

  const handleAddVoice = () => {
    const id = newVoiceId.trim();
    if (!id) {
      return;
    }
    if (props.voices.some((v) => v.voice_id === id)) {
      setNewVoiceId("");
      setNewVoiceLabel("");
      return;
    }
    props.onVoicesChange([...props.voices, { voice_id: id, label: newVoiceLabel.trim() || id }]);
    setNewVoiceId("");
    setNewVoiceLabel("");
  };

  const handleRemoveVoice = (voiceId: string) => {
    props.onVoicesChange(props.voices.filter((v) => v.voice_id !== voiceId));
  };

  const needle = filterText.trim().toLowerCase();
  const visibleVoices = needle
    ? props.voices.filter(
        (v) => v.voice_id.toLowerCase().includes(needle) || v.label.toLowerCase().includes(needle),
      )
    : props.voices;

  return (
    <div className="space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink">可用音色库（{props.voices.length} 个）</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          disabled={props.syncingVoices}
          onClick={props.onSyncVoices}
        >
          <RefreshCw
            aria-hidden="true"
            className={`size-3 ${props.syncingVoices ? "animate-spin" : ""}`}
          />
          {props.syncingVoices ? "同步音色中..." : "同步系统与自定义音色"}
        </Button>
      </div>

      {props.voices.length > 10 ? (
        <Input
          className="h-8 text-xs"
          placeholder={`搜索音色（共 ${props.voices.length} 个，可按 ID 或名称筛选）`}
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
      ) : null}

      {visibleVoices.length > 0 ? (
        <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto pr-1">
          {visibleVoices.map((v) => (
            <Badge
              key={v.voice_id}
              variant="secondary"
              className="gap-1 pr-1 font-mono text-[10px]"
            >
              <span>
                {v.voice_id}
                {v.label && v.label !== v.voice_id ? ` · ${v.label}` : ""}
              </span>
              <button
                type="button"
                aria-label={`移除音色 ${v.voice_id}`}
                onClick={() => handleRemoveVoice(v.voice_id)}
                className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-ink"
              >
                <X aria-hidden="true" className="size-2.5" />
              </button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          {props.voices.length > 0
            ? "未匹配到符合条件的音色。"
            : "当前模型暂无已存音色，可点击「同步系统与自定义音色」或手动追加音色 ID。"}
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Input
          className="h-8 font-mono text-xs"
          placeholder="追加自定义音色 ID（如 Cherry）"
          value={newVoiceId}
          onChange={(e) => setNewVoiceId(e.target.value)}
        />
        <Input
          className="h-8 text-xs"
          placeholder="音色备注名（可选）"
          value={newVoiceLabel}
          onChange={(e) => setNewVoiceLabel(e.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1 text-xs"
          onClick={handleAddVoice}
        >
          <Plus aria-hidden="true" className="size-3.5" />
          加入音色库
        </Button>
      </div>
    </div>
  );
}
