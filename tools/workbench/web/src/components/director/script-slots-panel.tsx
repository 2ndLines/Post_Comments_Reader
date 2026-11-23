import {
  createNextScriptSlot,
  estimateScriptDurationMs,
  formatSlotGenError,
  resolvePromptVersionLabel,
  toEditableLinesFromSlot,
  toSavedUserScriptLines,
} from "@/components/director/script-slots-helpers";
import { formatCacheExpiryTimestamp } from "@/components/shared/text-cache-policy-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import {
  WorkbenchApiError,
  apiAppendDirectorBatch,
  apiCreateDirectorSession,
  apiGenerateReadingScript,
  apiSaveUserPostScript,
} from "@/lib/api-client";
import { formatReadableDurationShort } from "@/lib/formatters";
import {
  EMOTION_LABELS,
  REGION_LABELS,
  formatFallbackReasonHumanText,
  formatUtteranceKindLabel,
  formatVendorHumanName,
  resolveCommentSpeakerLabel,
} from "@/lib/ui-labels";
import type {
  AiScriptSlot,
  CanonicalUnit,
  GeneratedScriptResponse,
  LlmVendorInstance,
  PromptsStoreResponse,
  QueuedPostDraft,
  ScriptLine,
} from "@/types/workbench";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Lock,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useState } from "react";

export interface AiScriptSlotsPanelProps {
  llmVendors: readonly LlmVendorInstance[];
  selectedVendorId: string;
  targetLang: string;
  promptsStore: PromptsStoreResponse | null;
  slots: readonly AiScriptSlot[];
  selectedSynthSlotId: string;
  onSelectedVendorChange: (id: string) => void;
  onSlotsChange: (nextSlots: AiScriptSlot[]) => void;
  onSelectSynthSlot: (slotId: string) => void;
  onOpenPromptManager: () => void;
  onGoToSynthesis: () => void;
}

function SlotReadOnlyLineRow({
  line,
  cleanedUnits,
}: {
  line: ScriptLine;
  cleanedUnits: readonly CanonicalUnit[];
}) {
  const isVerbatimLocked =
    line.utterance_kind === "SAME_LANG_VERBATIM" || line.editable_text === false;
  const speakerLabel = resolveCommentSpeakerLabel({
    voiceSlot: line.voice_slot,
    utteranceKind: line.utterance_kind,
    utteranceId: line.utterance_id,
    unitId: line.unit_id,
    authorLabel: line.author_id,
    isOp: line.is_op,
    displayText: line.display_text,
    parsedUnits: cleanedUnits.map((u) => ({
      unit_id: u.unit_id,
      unit_kind: u.unit_kind,
      author_label: u.author_id,
      is_op: u.unit_kind === "POST_BODY",
      clean_text: u.clean_text,
      raw_text: u.clean_text,
    })),
  });

  return (
    <div className="space-y-1 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="measured font-semibold text-cool">#{line.line_seq}</span>
          <span className="font-medium text-ink">{speakerLabel}</span>
          <Badge variant={isVerbatimLocked ? "secondary" : "cool"} className="text-[10px]">
            {formatUtteranceKindLabel(line.utterance_kind)}
          </Badge>
          {isVerbatimLocked && (
            <Badge variant="warn" className="text-[10px]">
              <Lock aria-hidden="true" className="mr-0.5 size-2.5" />
              原文只读
            </Badge>
          )}
        </div>
        <span className="measured">
          {EMOTION_LABELS[line.emotion]} · {line.pause_before_ms} ms
        </span>
      </div>
      <p className="leading-relaxed text-ink">{line.display_text}</p>
    </div>
  );
}

function resolveSlotGenerateLabel(generating: boolean, hasLines: boolean): string {
  if (generating) {
    return "生成中…";
  }
  return hasLines ? "重新生成" : "AI 生成脚本";
}

function SlotCacheAndFallbackMeta({ scriptMeta }: { scriptMeta: GeneratedScriptResponse }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
      <span>模型 {formatVendorHumanName(scriptMeta.llm_vendor_used)}</span>
      <span>·</span>
      <span className="measured">耗时 {scriptMeta.latency_ms} ms</span>
      {scriptMeta.cache_hit && (
        <Badge variant="ok" className="text-[10px]">
          服务端缓存命中
          {scriptMeta.expires_at_ms
            ? ` · 有效期至 ${formatCacheExpiryTimestamp(scriptMeta.expires_at_ms)}`
            : ""}
        </Badge>
      )}
      {scriptMeta.fallback_reason && (
        <Badge variant="warn" className="text-[10px]">
          <AlertTriangle aria-hidden="true" className="mr-0.5 size-2.5" />
          {formatFallbackReasonHumanText(scriptMeta.fallback_reason)}
        </Badge>
      )}
    </div>
  );
}

function SlotCardToolbar(props: {
  slot: AiScriptSlot;
  canDelete: boolean;
  isSelectedForSynth: boolean;
  generating: boolean;
  promptsStore: PromptsStoreResponse | null;
  hasActivePost: boolean;
  onChangePrompt: (versionId: string) => void;
  onGenerate: () => void;
  onSelectForSynth: () => void;
  onDelete: () => void;
}) {
  const { slot, promptsStore } = props;
  const versions = promptsStore?.director.versions ?? [];
  const activeGlobalId = promptsStore?.director.active_version_id ?? "";
  const estDurationMs = estimateScriptDurationMs(slot.lines);
  const scriptMeta = slot.generated_script;

  return (
    <div className="space-y-2.5 border-b border-rule bg-paper-2/40 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-ink">{slot.slot_name}</span>
          <Badge variant={props.isSelectedForSynth ? "ok" : "outline"} className="text-[10px]">
            {props.isSelectedForSynth ? "已选待合成" : `${slot.lines.length} 句`}
          </Badge>
          {slot.lines.length > 0 && (
            <span className="measured text-[11px] text-ink-muted">
              {slot.lines.length} 句 · 约 {formatReadableDurationShort(estDurationMs)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant={props.isSelectedForSynth ? "secondary" : "outline"}
            size="xs"
            disabled={slot.lines.length === 0}
            onClick={props.onSelectForSynth}
          >
            {props.isSelectedForSynth && <Check aria-hidden="true" className="mr-1 size-3" />}
            {props.isSelectedForSynth ? "当前合成源" : "设为待合成脚本"}
          </Button>
          {props.canDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`删除${slot.slot_name}`}
              title={`删除${slot.slot_name}`}
              onClick={props.onDelete}
            >
              <Trash2 aria-hidden="true" className="size-3.5 text-ink-muted" />
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={slot.prompt_version_id || activeGlobalId}
          onValueChange={props.onChangePrompt}
          disabled={versions.length === 0}
        >
          <SelectTrigger
            size="sm"
            className="min-w-[200px] flex-1 text-xs"
            aria-label={`${slot.slot_name}系统提示词版本`}
          >
            <SelectValue placeholder="选择系统提示词版本" />
          </SelectTrigger>
          <SelectContent position="popper">
            {versions.map((ver) => (
              <SelectItem key={ver.version_id} value={ver.version_id}>
                {ver.version_id === activeGlobalId ? "[全局生效] " : ""}
                {ver.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          type="button"
          variant="default"
          size="xs"
          disabled={props.generating || !props.hasActivePost}
          onClick={props.onGenerate}
        >
          <RefreshCw
            aria-hidden="true"
            className={`mr-1 size-3 ${props.generating ? "animate-spin" : ""}`}
          />
          {resolveSlotGenerateLabel(props.generating, slot.lines.length > 0)}
        </Button>
      </div>

      {scriptMeta && <SlotCacheAndFallbackMeta scriptMeta={scriptMeta} />}
    </div>
  );
}

function AiScriptSlotCard(props: {
  slot: AiScriptSlot;
  canDelete: boolean;
  isSelectedForSynth: boolean;
  generating: boolean;
  errorMsg: string | null;
  promptsStore: PromptsStoreResponse | null;
  activePost: QueuedPostDraft | null;
  onChangePrompt: (versionId: string) => void;
  onGenerate: () => void;
  onSelectForSynth: () => void;
  onDelete: () => void;
}) {
  const { slot } = props;

  return (
    <section
      className={`apple-card-surface flex min-w-0 flex-col overflow-hidden border transition-colors ${
        props.isSelectedForSynth ? "border-primary/65 ring-1 ring-primary/25" : "border-rule"
      }`}
    >
      <SlotCardToolbar
        slot={slot}
        canDelete={props.canDelete}
        isSelectedForSynth={props.isSelectedForSynth}
        generating={props.generating}
        promptsStore={props.promptsStore}
        hasActivePost={Boolean(props.activePost)}
        onChangePrompt={props.onChangePrompt}
        onGenerate={props.onGenerate}
        onSelectForSynth={props.onSelectForSynth}
        onDelete={props.onDelete}
      />

      {props.errorMsg && (
        <div className="border-b border-rule px-4 py-2.5">
          <Alert variant="destructive">
            <AlertTitle>脚本生成失败</AlertTitle>
            <AlertDescription>{props.errorMsg}</AlertDescription>
          </Alert>
        </div>
      )}

      {slot.lines.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 bg-paper-2/30 px-4 py-10 text-center text-xs text-ink-muted">
          <Sparkles aria-hidden="true" className="size-4 text-ink-muted/70" />
          <p>
            已绑定提示词「{slot.prompt_label}」，点击“AI 生成脚本”生成该版本对应的只读朗读脚本。
          </p>
        </div>
      ) : (
        <div className="max-h-[380px] divide-y divide-rule overflow-y-auto px-4">
          {slot.lines.map((line) => (
            <SlotReadOnlyLineRow
              key={`${slot.slot_id}-${line.utterance_id}-${line.line_seq}`}
              line={line}
              cleanedUnits={props.activePost?.cleanedUnits ?? []}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function AiScriptSlotsPanel({
  llmVendors,
  selectedVendorId,
  targetLang,
  promptsStore,
  slots,
  selectedSynthSlotId,
  onSelectedVendorChange,
  onSlotsChange,
  onSelectSynthSlot,
  onOpenPromptManager,
  onGoToSynthesis,
}: AiScriptSlotsPanelProps) {
  const { activeAccount, activePost, upsertQueuedPost, adoptGeneratedScript } = useWorkbench();
  const [generatingBySlotId, setGeneratingBySlotId] = useState<Record<string, boolean>>({});
  const [errorBySlotId, setErrorBySlotId] = useState<Record<string, string>>({});

  const createFreshBackendSession = async (): Promise<string> => {
    if (!activePost) {
      throw new Error("请先载入或导入真实贴文");
    }
    const firstBatch =
      activePost.rawBatches[0] && activePost.rawBatches[0].length > 0
        ? activePost.rawBatches[0]
        : activePost.cleanedUnits;
    const created = await apiCreateDirectorSession({
      post_id: activePost.postId,
      source_domain: activePost.sourceDomain,
      detected_source_lang: activePost.detectedSourceLang,
      initial_units: firstBatch,
      tau_lineage: activeAccount.iosPrefs.tau_lineage,
    });
    for (let i = 1; i < activePost.rawBatches.length; i++) {
      const batch = activePost.rawBatches[i];
      if (batch && batch.length > 0) {
        await apiAppendDirectorBatch(created.session_id, {
          raw_items: batch,
          tau_lineage: activeAccount.iosPrefs.tau_lineage,
        });
      }
    }
    upsertQueuedPost({ ...activePost, sessionId: created.session_id });
    return created.session_id;
  };

  const requestScriptWithRetry = async (
    genPayload: Parameters<typeof apiGenerateReadingScript>[1],
  ) => {
    if (!activePost) {
      throw new Error("请先载入或导入真实贴文");
    }
    const sessionId = activePost.sessionId || (await createFreshBackendSession());
    try {
      return await apiGenerateReadingScript(sessionId, genPayload);
    } catch (firstErr) {
      if (firstErr instanceof WorkbenchApiError && firstErr.httpStatus === 404) {
        const freshId = await createFreshBackendSession();
        return apiGenerateReadingScript(freshId, genPayload);
      }
      throw firstErr;
    }
  };

  const handleGenerateSlot = async (slot: AiScriptSlot) => {
    setGeneratingBySlotId((prev) => ({ ...prev, [slot.slot_id]: true }));
    setErrorBySlotId((prev) => {
      const next = { ...prev };
      delete next[slot.slot_id];
      return next;
    });

    try {
      const prefs = activeAccount.iosPrefs;
      const isRefresh = slot.lines.length > 0;
      const script = await requestScriptWithRetry({
        region_code: activeAccount.homeRegion,
        ...(selectedVendorId !== "AUTO" ? { vendor_id: selectedVendorId } : {}),
        target_lang: targetLang || prefs.language_prefs.target_lang,
        passthrough_langs: prefs.language_prefs.passthrough_langs,
        per_post_override: prefs.language_prefs.per_post_override,
        director_prefs: prefs.director_prefs,
        ...(slot.prompt_version_id ? { prompt_version_id: slot.prompt_version_id } : {}),
        use_cache: true,
        force_refresh: isRefresh,
      });

      const resolvedLabel = resolvePromptVersionLabel(promptsStore, script.prompt_version_id);
      const nextSlots = slots.map((item) =>
        item.slot_id === slot.slot_id
          ? {
              ...item,
              prompt_version_id: item.prompt_version_id || script.prompt_version_id,
              prompt_label: item.prompt_version_id ? item.prompt_label : resolvedLabel,
              generated_at_ms: Date.now(),
              generated_script: script,
              lines: script.lines,
            }
          : item,
      );
      onSlotsChange(nextSlots);

      const shouldAutoSelect =
        slot.slot_id === selectedSynthSlotId ||
        !slots.some((s) => s.slot_id === selectedSynthSlotId && s.lines.length > 0);
      if (shouldAutoSelect) {
        onSelectSynthSlot(slot.slot_id);
        adoptGeneratedScript(script, toEditableLinesFromSlot(script.lines));
      }

      if (activePost && script.lines.length > 0) {
        void apiSaveUserPostScript(activeAccount.accountId, activePost.postId, {
          title: activePost.title,
          source_domain: activePost.sourceDomain,
          cache_domain: activePost.cacheDomain,
          lines: toSavedUserScriptLines(script.lines),
        }).catch(() => undefined);
      }
    } catch (err) {
      setErrorBySlotId((prev) => ({ ...prev, [slot.slot_id]: formatSlotGenError(err) }));
    } finally {
      setGeneratingBySlotId((prev) => ({ ...prev, [slot.slot_id]: false }));
    }
  };

  const handleSelectSlotForSynth = (slot: AiScriptSlot) => {
    onSelectSynthSlot(slot.slot_id);
    if (slot.generated_script) {
      adoptGeneratedScript(slot.generated_script, toEditableLinesFromSlot(slot.lines));
    }
  };

  const selectedSlot = slots.find((s) => s.slot_id === selectedSynthSlotId);
  const canEnterTts = Boolean(selectedSlot && selectedSlot.lines.length > 0);

  return (
    <div className="space-y-4">
      <div className="apple-card-surface flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={selectedVendorId} onValueChange={onSelectedVendorChange}>
            <SelectTrigger size="sm" className="w-[210px] text-xs" aria-label="脚本生成模型服务商">
              <SelectValue placeholder="智能选择编导大模型" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="AUTO">自动分配最佳大模型</SelectItem>
              {llmVendors.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.display_name}（{REGION_LABELS[v.region]}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onSlotsChange([...slots, createNextScriptSlot(slots, promptsStore)])}
          >
            <Plus aria-hidden="true" className="mr-1 size-3.5" />
            添加脚本生成槽位
          </Button>

          <Button type="button" variant="outline" size="sm" onClick={onOpenPromptManager}>
            <Settings2 aria-hidden="true" className="mr-1 size-3.5" />
            提示词版本与标杆管理
          </Button>
        </div>

        <Button type="button" size="sm" disabled={!canEnterTts} onClick={onGoToSynthesis}>
          带选定槽位进入语音合成（{selectedSlot?.lines.length ?? 0} 句）
          <ArrowRight aria-hidden="true" className="ml-1 size-3.5" />
        </Button>
      </div>

      <div className={slots.length > 1 ? "grid gap-4 lg:grid-cols-2" : "grid gap-4"}>
        {slots.map((slot) => (
          <AiScriptSlotCard
            key={slot.slot_id}
            slot={slot}
            canDelete={slots.length > 1}
            isSelectedForSynth={slot.slot_id === selectedSynthSlotId}
            generating={Boolean(generatingBySlotId[slot.slot_id])}
            errorMsg={errorBySlotId[slot.slot_id] ?? null}
            promptsStore={promptsStore}
            activePost={activePost}
            onChangePrompt={(versionId) => {
              onSlotsChange(
                slots.map((item) =>
                  item.slot_id === slot.slot_id
                    ? {
                        ...item,
                        prompt_version_id: versionId,
                        prompt_label: resolvePromptVersionLabel(promptsStore, versionId),
                      }
                    : item,
                ),
              );
            }}
            onGenerate={() => {
              void handleGenerateSlot(slot);
            }}
            onSelectForSynth={() => handleSelectSlotForSynth(slot)}
            onDelete={() => {
              const remaining = slots.filter((item) => item.slot_id !== slot.slot_id);
              onSlotsChange(remaining);
              if (selectedSynthSlotId === slot.slot_id && remaining[0]) {
                handleSelectSlotForSynth(remaining[0]);
              }
            }}
          />
        ))}
      </div>
    </div>
  );
}
