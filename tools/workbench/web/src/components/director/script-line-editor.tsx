import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Textarea } from "@/components/ui/textarea";
import { useWorkbench } from "@/context/workbench-context";
import {
  WorkbenchApiError,
  apiAppendDirectorBatch,
  apiCreateDirectorSession,
  apiGenerateReadingScript,
  apiSaveUserPostScript,
} from "@/lib/api-client";
import {
  EMOTION_LABELS,
  REGION_LABELS,
  VOICE_SLOT_LABELS,
  formatFallbackReasonHumanText,
  formatPromptVersionHumanLabel,
  formatUnitHumanLabel,
  formatUtteranceKindLabel,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import {
  type CanonicalUnit,
  EMOTION_TAGS,
  type EditableScriptLine,
  type EmotionTag,
  type LlmVendorInstance,
  VOICE_SLOTS,
} from "@/types/workbench";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  FileText,
  Lock,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useState } from "react";

function renumberScriptLines(lines: EditableScriptLine[]): EditableScriptLine[] {
  return lines.map((line, index) => ({
    ...line,
    line_seq: index + 1,
  }));
}

function formatScriptGenError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "生成朗读脚本失败";
}

function toSavedUserScriptLines(
  lines: Awaited<ReturnType<typeof apiGenerateReadingScript>>["lines"],
) {
  return lines.map((line) => ({
    line_seq: line.line_seq,
    utterance_id: line.utterance_id,
    utterance_kind: line.utterance_kind,
    voice_slot: line.voice_slot,
    emotion: line.emotion,
    pause_before_ms: line.pause_before_ms,
    display_text: line.display_text,
    ...(line.unit_id ? { unit_id: line.unit_id } : {}),
    ...(line.author_id ? { author_label: line.author_id } : {}),
    ...(line.is_op !== undefined ? { is_op: line.is_op } : {}),
    ...(line.chapter_title ? { chapter_title: line.chapter_title } : {}),
  }));
}

function ScriptEmptyPlaceholder(props: {
  postTitle: string | null;
  unitCount: number;
  generating: boolean;
  onGenerate: () => void;
}) {
  return (
    <div className="space-y-3 rounded-md bg-paper-2 px-4 py-10 text-center text-xs text-ink-muted">
      <div>
        {props.postTitle
          ? `当前贴文「${props.postTitle}」（共 ${props.unitCount} 条正文与评论）尚未生成朗读脚本，不会展示默认示例脚本。`
          : "请先在「1. 样本与清洗译制」中载入账号真实贴文。"}
      </div>
      {props.postTitle && (
        <Button type="button" size="sm" disabled={props.generating} onClick={props.onGenerate}>
          {props.generating ? "正在基于当前贴文生成脚本…" : "立即基于当前贴文生成朗读脚本"}
        </Button>
      )}
    </div>
  );
}

export interface ScriptLineEditorProps {
  llmVendors: readonly LlmVendorInstance[];
  selectedVendorId: string;
  onSelectedVendorChange: (id: string) => void;
  onOpenPromptSheet: () => void;
}

export function ScriptLineEditor({
  llmVendors,
  selectedVendorId,
  onSelectedVendorChange,
  onOpenPromptSheet,
}: ScriptLineEditorProps) {
  const { draft, updateDraft, activeAccount, activePost, upsertQueuedPost, adoptGeneratedScript } =
    useWorkbench();

  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [appendUnitId, setAppendUnitId] = useState<string>("");
  const [expandAllParams, setExpandAllParams] = useState(false);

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

  const ensureBackendSessionId = async (): Promise<string> => {
    if (!activePost) {
      throw new Error("请先载入或导入真实贴文");
    }
    if (activePost.sessionId) {
      return activePost.sessionId;
    }
    return createFreshBackendSession();
  };

  const requestScriptWithRetry = async (
    genPayload: Parameters<typeof apiGenerateReadingScript>[1],
  ) => {
    const sessionId = await ensureBackendSessionId();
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

  const handleGenerateScript = async () => {
    setGenerating(true);
    setErrorMsg(null);
    try {
      const prefs = activeAccount.iosPrefs;
      const script = await requestScriptWithRetry({
        region_code: activeAccount.homeRegion,
        ...(selectedVendorId !== "AUTO" ? { vendor_id: selectedVendorId } : {}),
        target_lang: prefs.language_prefs.target_lang,
        passthrough_langs: prefs.language_prefs.passthrough_langs,
        per_post_override: prefs.language_prefs.per_post_override,
        director_prefs: prefs.director_prefs,
      });
      adoptGeneratedScript(script);
      if (activePost && script.lines.length > 0) {
        void apiSaveUserPostScript(activeAccount.accountId, activePost.postId, {
          title: activePost.title,
          source_domain: activePost.sourceDomain,
          cache_domain: activePost.cacheDomain,
          lines: toSavedUserScriptLines(script.lines),
        }).catch(() => undefined);
      }
    } catch (err) {
      setErrorMsg(formatScriptGenError(err));
    } finally {
      setGenerating(false);
    }
  };

  const updateLineAt = (idx: number, patch: Partial<EditableScriptLine>) => {
    updateDraft((prev) => {
      const copy = [...prev.editableLines];
      const current = copy[idx];
      if (!current) {
        return prev;
      }
      if (current.utterance_kind === "SAME_LANG_VERBATIM" && patch.display_text !== undefined) {
        return prev;
      }
      copy[idx] = { ...current, ...patch };
      return { ...prev, editableLines: copy };
    });
  };

  const moveLine = (idx: number, delta: -1 | 1) => {
    updateDraft((prev) => {
      const targetIdx = idx + delta;
      if (targetIdx < 0 || targetIdx >= prev.editableLines.length) {
        return prev;
      }
      const copy = [...prev.editableLines];
      const itemA = copy[idx];
      const itemB = copy[targetIdx];
      if (!itemA || !itemB) {
        return prev;
      }
      copy[idx] = itemB;
      copy[targetIdx] = itemA;
      return { ...prev, editableLines: renumberScriptLines(copy) };
    });
  };

  const insertHostTransition = () => {
    updateDraft((prev) => {
      const seq = prev.editableLines.length + 1;
      const newLine: EditableScriptLine = {
        line_seq: seq,
        utterance_id: `utt_host_manual_${Date.now().toString().slice(-4)}`,
        chapter_id: "ch_manual",
        chapter_title: "补充观点串联",
        utterance_kind: "HOST_TRANSITION",
        unit_id: "",
        author_id: "host_primary",
        is_op: false,
        voice_slot: "HOST_PRIMARY",
        emotion: "NEUTRAL",
        pause_before_ms: 350,
        display_text: "接下来再听一条补充视角的讨论。",
        source_clean_text: "",
        text_sha256: "",
        editable_text: true,
        included: true,
      };
      return {
        ...prev,
        scriptPostId: activePost?.postId ?? prev.activePostId,
        editableLines: renumberScriptLines([...prev.editableLines, newLine]),
      };
    });
  };

  const appendUnusedVerbatimUnit = (unit: CanonicalUnit) => {
    updateDraft((prev) => {
      const baseLines =
        activePost && prev.scriptPostId === activePost.postId ? prev.editableLines : [];
      const seq = baseLines.length + 1;
      const newLine: EditableScriptLine = {
        line_seq: seq,
        utterance_id: `utt_add_${unit.unit_id}`,
        chapter_id: "ch_added",
        chapter_title: "人工补选讨论",
        utterance_kind: "SAME_LANG_VERBATIM",
        unit_id: unit.unit_id,
        author_id: unit.author_id,
        is_op: unit.unit_kind === "POST_BODY",
        voice_slot: unit.unit_kind === "POST_BODY" ? "OP_DEDICATED" : "NETIZEN_SLOT_1",
        emotion: "NEUTRAL",
        pause_before_ms: 350,
        display_text: unit.clean_text,
        source_clean_text: unit.clean_text,
        text_sha256: unit.text_sha256,
        editable_text: false,
        included: true,
      };
      return {
        ...prev,
        scriptPostId: activePost?.postId ?? prev.activePostId,
        editableLines: renumberScriptLines([...baseLines, newLine]),
      };
    });
  };

  const removeLineAt = (idx: number) => {
    updateDraft((prev) => {
      const nextLines = prev.editableLines.filter((_, i) => i !== idx);
      return { ...prev, editableLines: renumberScriptLines(nextLines) };
    });
  };

  const restoreOriginalScript = () => {
    if (!draft.generatedScript) {
      return;
    }
    adoptGeneratedScript(draft.generatedScript);
  };

  const clearScriptLines = () => {
    updateDraft((prev) => ({ ...prev, editableLines: [] }));
  };

  const isCurrentPostScript = Boolean(activePost && draft.scriptPostId === activePost.postId);
  const currentLines = isCurrentPostScript ? draft.editableLines : [];
  const usedUnitIds = new Set(currentLines.map((l) => l.unit_id).filter(Boolean));
  const unselectedUnits = (activePost?.cleanedUnits ?? []).filter(
    (u) => !usedUnitIds.has(u.unit_id) && u.clean_text.trim().length > 0,
  );
  const scriptMeta = isCurrentPostScript ? draft.generatedScript : null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText aria-hidden="true" className="size-4 text-primary" />
              朗读脚本生成与逐句编导
            </CardTitle>
            <CardDescription>
              同语种原文保持只读锁定，可调整句序、章节、串场词、角色音色、语气与停顿时长。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={selectedVendorId} onValueChange={onSelectedVendorChange}>
              <SelectTrigger size="sm" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="AUTO">
                  按区域自动分配（{REGION_LABELS[activeAccount.homeRegion]}）
                </SelectItem>
                {llmVendors.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {v.display_name}（{v.model_id}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button type="button" variant="outline" size="sm" onClick={onOpenPromptSheet}>
              提示词版本管理
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={generating || !activePost}
              onClick={() => {
                void handleGenerateScript();
              }}
            >
              {generating ? "正在生成脚本…" : "生成朗读脚本"}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorMsg && (
          <Alert variant="destructive">
            <AlertTitle>朗读脚本生成异常</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        )}

        {scriptMeta?.fallback_to_offline && (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" />
            <AlertTitle>当前已切换为本地规则生成脚本</AlertTitle>
            <AlertDescription>
              {formatFallbackReasonHumanText(scriptMeta.fallback_reason)}
            </AlertDescription>
          </Alert>
        )}

        {scriptMeta && (
          <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-rule bg-paper-2/60 px-3.5 py-2 text-xs">
            <Badge variant="cool">模型 {formatVendorHumanName(scriptMeta.llm_vendor_used)}</Badge>
            <Badge variant="outline">
              提示词 {formatPromptVersionHumanLabel(scriptMeta.prompt_version_id)}
            </Badge>
            <Badge variant="secondary">
              耗时 <span className="measured">{scriptMeta.latency_ms} ms</span>
            </Badge>
            <Badge variant="outline">
              成本{" "}
              <span className="measured">
                {scriptMeta.cost.currency} {scriptMeta.cost.amount.toFixed(5)}
              </span>
            </Badge>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={insertHostTransition}>
              <Plus aria-hidden="true" className="size-3.5" />
              插入主持人串场
            </Button>
            {unselectedUnits.length > 0 && (
              <div className="flex items-center gap-1.5">
                <Select value={appendUnitId} onValueChange={setAppendUnitId}>
                  <SelectTrigger size="sm" className="w-64">
                    <SelectValue placeholder={`补选未入选内容（${unselectedUnits.length} 条）`} />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {unselectedUnits.slice(0, 40).map((u) => (
                      <SelectItem key={u.unit_id} value={u.unit_id}>
                        {formatUnitHumanLabel(u.unit_id, u.unit_kind)}：{u.clean_text.slice(0, 22)}…
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!appendUnitId}
                  onClick={() => {
                    const found = unselectedUnits.find((u) => u.unit_id === appendUnitId);
                    if (found) {
                      appendUnusedVerbatimUnit(found);
                      setAppendUnitId("");
                    }
                  }}
                >
                  补入脚本
                </Button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {currentLines.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setExpandAllParams((prev) => !prev)}
              >
                <SlidersHorizontal aria-hidden="true" className="size-3.5" />
                {expandAllParams ? "收起全部参数" : "展开全部参数"}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!scriptMeta}
              onClick={restoreOriginalScript}
            >
              <RotateCcw aria-hidden="true" className="size-3.5" />
              还原原始脚本
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={currentLines.length === 0}
              onClick={clearScriptLines}
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              清空脚本
            </Button>
            <span className="text-xs text-ink-muted">
              已启用{" "}
              <span className="measured">
                {currentLines.filter((l) => l.included).length} / {currentLines.length}
              </span>{" "}
              句
            </span>
          </div>
        </div>

        <div className="divide-y divide-rule border-t border-rule">
          {currentLines.length === 0 ? (
            <ScriptEmptyPlaceholder
              postTitle={activePost?.title ?? null}
              unitCount={activePost?.cleanedUnits.length ?? 0}
              generating={generating}
              onGenerate={() => {
                void handleGenerateScript();
              }}
            />
          ) : (
            currentLines.map((line, idx) => (
              <ScriptLineRowCard
                key={`${line.utterance_id}-${idx}`}
                line={line}
                index={idx}
                total={currentLines.length}
                forceExpand={expandAllParams}
                onUpdate={(patch) => updateLineAt(idx, patch)}
                onMove={(delta) => moveLine(idx, delta)}
                onRemove={() => removeLineAt(idx)}
              />
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ScriptLineParamsDrawer(props: {
  line: EditableScriptLine;
  onUpdate: (patch: Partial<EditableScriptLine>) => void;
}) {
  const { line, onUpdate } = props;
  return (
    <div className="grid items-end gap-3 rounded-[10px] border border-rule bg-paper-2/60 p-3 sm:grid-cols-4">
      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">章节名称</Label>
        <Input
          value={line.chapter_title}
          onChange={(e) => onUpdate({ chapter_title: e.target.value })}
          className="h-8 text-xs"
        />
      </div>

      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">播讲角色</Label>
        <Select value={line.voice_slot} onValueChange={(v) => onUpdate({ voice_slot: v })}>
          <SelectTrigger size="sm" className="w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {VOICE_SLOTS.map((slot) => (
              <SelectItem key={slot} value={slot}>
                {VOICE_SLOT_LABELS[slot]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">语气情绪</Label>
        <Select value={line.emotion} onValueChange={(v) => onUpdate({ emotion: v as EmotionTag })}>
          <SelectTrigger size="sm" className="w-full text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {EMOTION_TAGS.map((em) => (
              <SelectItem key={em} value={em}>
                {EMOTION_LABELS[em]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">句前停顿（毫秒）</Label>
        <div className="flex items-center gap-1">
          <Input
            type="number"
            min={0}
            max={2000}
            value={line.pause_before_ms}
            onChange={(e) =>
              onUpdate({ pause_before_ms: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })
            }
            className="h-8 w-20 font-mono text-xs"
          />
          {[200, 350, 550].map((presetMs) => (
            <Button
              key={presetMs}
              type="button"
              variant="outline"
              size="xs"
              className="font-mono text-[10px]"
              onClick={() => onUpdate({ pause_before_ms: presetMs })}
            >
              {presetMs}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

function ScriptLineRowCard(props: {
  line: EditableScriptLine;
  index: number;
  total: number;
  forceExpand: boolean;
  onUpdate: (patch: Partial<EditableScriptLine>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const { line, index, total, forceExpand, onUpdate, onMove, onRemove } = props;
  const [localExpanded, setLocalExpanded] = useState(false);
  const isVerbatimLocked =
    line.utterance_kind === "SAME_LANG_VERBATIM" || line.editable_text === false;
  const showParams = forceExpand || localExpanded;
  const voiceSlotText =
    (VOICE_SLOT_LABELS as Readonly<Record<string, string>>)[line.voice_slot] ?? line.voice_slot;

  return (
    <div
      className={`space-y-2.5 py-4 transition-opacity ${
        line.included ? "" : "bg-paper-2/60 px-2 opacity-60"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Switch
            checked={line.included}
            onCheckedChange={(checked) => onUpdate({ included: checked })}
            aria-label={`启用第 ${line.line_seq} 句`}
          />
          <span className="measured text-xs font-semibold text-cool">#{line.line_seq}</span>
          <Badge variant={isVerbatimLocked ? "secondary" : "cool"} className="text-[11px]">
            {formatUtteranceKindLabel(line.utterance_kind)}
          </Badge>
          {line.unit_id && (
            <Badge variant="outline" className="text-[11px]">
              {formatUnitHumanLabel(line.unit_id, line.is_op ? "POST_BODY" : undefined)}
            </Badge>
          )}
          <span className="text-[11px] text-ink-muted">
            {voiceSlotText} · {EMOTION_LABELS[line.emotion]} ·{" "}
            <span className="measured">{line.pause_before_ms} ms</span>
            {line.chapter_title ? ` · ${line.chapter_title}` : ""}
          </span>
          {isVerbatimLocked && (
            <Badge variant="warn" className="text-[11px]">
              <Lock aria-hidden="true" className="size-3" />
              <span>原文只读保护</span>
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={showParams ? "secondary" : "ghost"}
            size="xs"
            onClick={() => setLocalExpanded((prev) => !prev)}
            aria-expanded={showParams}
          >
            <SlidersHorizontal aria-hidden="true" className="size-3" />
            {showParams ? "收起" : "调整参数"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={index === 0}
            onClick={() => onMove(-1)}
            aria-label="上移该句"
          >
            <ArrowUp className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={index === total - 1}
            onClick={() => onMove(1)}
            aria-label="下移该句"
          >
            <ArrowDown className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onRemove}
            aria-label="删除该行"
            title="删除该行"
            className="text-ink-muted hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {showParams && <ScriptLineParamsDrawer line={line} onUpdate={onUpdate} />}

      {isVerbatimLocked ? (
        <Textarea
          readOnly
          rows={2}
          value={line.display_text}
          aria-readonly="true"
          className="cursor-not-allowed bg-paper-2/75 text-xs leading-relaxed select-text"
        />
      ) : (
        <Textarea
          rows={2}
          value={line.display_text}
          onChange={(e) => onUpdate({ display_text: e.target.value })}
          className="text-xs leading-relaxed"
          placeholder="编辑主持人过渡串场词或跨语种口语译文…"
        />
      )}
    </div>
  );
}
