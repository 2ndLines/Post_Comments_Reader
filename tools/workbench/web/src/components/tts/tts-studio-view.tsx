import { TtsScriptFollowPanel, TtsSlotSourceSelector } from "@/components/tts/tts-follow-panel";
import {
  SynthesizedSliceCard,
  TtsAcousticRatingCard,
  TtsBillingLedgerCard,
  TtsJointAuditionCard,
} from "@/components/tts/tts-panels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import { apiListTtsVendors, apiSynthesizeScript } from "@/lib/api-client";
import { formatClientError, formatQuotaMs } from "@/lib/formatters";
import { recordQualitySynthesisReport } from "@/lib/report-recorder";
import {
  CACHE_DOMAIN_LABELS,
  REGION_LABELS,
  TTS_CATEGORY_LABELS,
  resolveCommentSpeakerLabel,
} from "@/lib/ui-labels";
import {
  type AiScriptSlot,
  CACHE_DOMAINS,
  type CacheDomain,
  type EditableScriptLine,
  type QueuedPostDraft,
  type ScriptLine,
  type SynthesizeScriptResponse,
  type TargetLanguageCode,
  type TtsVendorInstance,
  type WorkbenchUserAccount,
} from "@/types/workbench";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ListMusic,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

function buildLinesFromQueuedPost(post: QueuedPostDraft | null): EditableScriptLine[] {
  if (!post || post.cleanedUnits.length === 0) {
    return [];
  }
  return post.cleanedUnits
    .filter((u) => u.clean_text.trim().length > 0)
    .slice(0, 6)
    .map((u, idx) => ({
      line_seq: idx + 1,
      utterance_id: `utt_post_${u.unit_id}_${idx + 1}`,
      chapter_id: idx === 0 ? "ch_body" : "ch_comments",
      chapter_title: u.unit_kind === "POST_BODY" ? "主帖正文" : "社区评论",
      utterance_kind: "SAME_LANG_VERBATIM",
      unit_id: u.unit_id,
      author_id: u.author_id,
      is_op: u.unit_kind === "POST_BODY",
      voice_slot: u.unit_kind === "POST_BODY" ? "OP_DEDICATED" : `NETIZEN_SLOT_${idx % 4}`,
      emotion: idx === 0 ? "EMPHATIC" : "NEUTRAL",
      pause_before_ms: idx === 0 ? 550 : 350,
      display_text: u.clean_text,
      source_clean_text: u.clean_text,
      text_sha256: u.text_sha256,
      editable_text: false,
      included: true,
    }));
}

function selectActiveTtsScriptLines(
  activeSlot: AiScriptSlot | null,
  hasSlotMode: boolean,
  activePostId: string | undefined,
  scriptPostId: string | null,
  editableLines: readonly EditableScriptLine[],
): ScriptLine[] {
  if (hasSlotMode) {
    if (!activeSlot || activeSlot.lines.length === 0) {
      return [];
    }
    return activeSlot.lines.map((line, i) => ({ ...line, line_seq: i + 1 }));
  }
  if (!activePostId || scriptPostId !== activePostId) {
    return [];
  }
  return editableLines
    .filter((l) => l.included)
    .map(({ included: _inc, ...rest }, i) => ({
      ...rest,
      line_seq: i + 1,
    }));
}

function mergeSingleOrFullSynthResult(
  prevResult: SynthesizeScriptResponse | null,
  freshData: SynthesizeScriptResponse,
  singleLineSeq?: number,
): SynthesizeScriptResponse {
  if (singleLineSeq !== undefined && prevResult && freshData.slices[0]) {
    const updatedSlice = freshData.slices[0];
    return {
      ...freshData,
      slices: prevResult.slices.map((s) =>
        s.line_seq === singleLineSeq ? { ...updatedSlice, line_seq: singleLineSeq } : s,
      ),
    };
  }
  return freshData;
}

function TtsStudioHeaderActions(props: {
  onBackToScript?: () => void;
  activeLineCount: number;
  synthSliceCount: number;
  isSequentialPlaying: boolean;
  synthesizing: boolean;
  onLoadStarter: () => void;
  onStartSequential: () => void;
  onStopSequential: () => void;
  onClearSynth: () => void;
  onSynthesize: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.onBackToScript && (
        <Button type="button" variant="outline" size="sm" onClick={props.onBackToScript}>
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          返回脚本生成
        </Button>
      )}

      {props.activeLineCount === 0 && (
        <Button type="button" variant="outline" size="sm" onClick={props.onLoadStarter}>
          从当前贴文快速提取朗读句
        </Button>
      )}

      {props.synthSliceCount > 0 && (
        <>
          {props.isSequentialPlaying ? (
            <Button type="button" variant="destructive" size="sm" onClick={props.onStopSequential}>
              <Square className="mr-1.5 size-3.5" />
              停止联播
            </Button>
          ) : (
            <Button type="button" variant="secondary" size="sm" onClick={props.onStartSequential}>
              <ListMusic className="mr-1.5 size-3.5" />
              整篇顺序联播（{props.synthSliceCount} 句）
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={props.onClearSynth}>
            <Trash2 className="mr-1.5 size-3.5" />
            清空合成结果
          </Button>
        </>
      )}

      <Button
        type="button"
        size="sm"
        disabled={props.synthesizing || props.activeLineCount === 0}
        onClick={props.onSynthesize}
      >
        <Play className="mr-1.5 size-3.5" />
        {props.synthesizing ? "正在合成语音…" : "合成语音"}
      </Button>
    </div>
  );
}

function TtsAcousticParamsGrid(props: {
  cacheDomain: CacheDomain;
  ttsMode: "auto_route" | "vendor" | "macos";
  selectedVendorId: string;
  voiceOverride: string;
  ttsVendors: readonly TtsVendorInstance[];
  onCacheDomainChange: (v: CacheDomain) => void;
  onTtsModeChange: (v: "auto_route" | "vendor" | "macos") => void;
  onVendorChange: (v: string) => void;
  onVoiceOverrideChange: (v: string) => void;
  onGoToInfra: () => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      <div className="space-y-1.5">
        <Label>音频缓存方式</Label>
        <Select
          value={props.cacheDomain}
          onValueChange={(v) => props.onCacheDomainChange(v as CacheDomain)}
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
      </div>

      <div className="space-y-1.5">
        <Label>语音合成方式</Label>
        <Select
          value={props.ttsMode}
          onValueChange={(v) => props.onTtsModeChange(v as "auto_route" | "vendor" | "macos")}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="auto_route">按区域与档位自动分配</SelectItem>
            <SelectItem value="vendor">指定云端语音供应商</SelectItem>
            <SelectItem value="macos">使用本机离线语音</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label>指定云端语音供应商</Label>
        <Select
          value={props.selectedVendorId}
          onValueChange={props.onVendorChange}
          disabled={props.ttsMode !== "vendor" || props.ttsVendors.length === 0}
        >
          <SelectTrigger className="w-full">
            <SelectValue
              placeholder={
                props.ttsVendors.length === 0 ? "暂未接入云端语音供应商" : "选择已配置的语音供应商"
              }
            />
          </SelectTrigger>
          <SelectContent position="popper">
            {props.ttsVendors.map((v) => (
              <SelectItem key={v.id} value={v.id}>
                [{TTS_CATEGORY_LABELS[v.vendor_category]}] {v.display_name}（
                {REGION_LABELS[v.region]}）
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {props.ttsMode === "vendor" && props.ttsVendors.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-ink-muted">
            <span>当前尚未配置云端语音服务</span>
            <button
              type="button"
              className="font-medium text-primary underline-offset-2 hover:underline"
              onClick={props.onGoToInfra}
            >
              前往基础设施管理添加
            </button>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="tts-voice-ov">统一指定音色（可选）</Label>
        <Input
          id="tts-voice-ov"
          value={props.voiceOverride}
          onChange={(e) => props.onVoiceOverrideChange(e.target.value)}
          placeholder="留空则按播讲角色自动分配"
          className="text-xs"
        />
      </div>
    </div>
  );
}

function TtsSynthSlicesColumn(props: {
  synthResult: SynthesizeScriptResponse;
  activeScriptLines: readonly ScriptLine[];
  activePost: QueuedPostDraft | null;
  ttsVendors: readonly TtsVendorInstance[];
  activeAccount: WorkbenchUserAccount;
  currencyDisplay: "CNY" | "USD";
  activePlayingIdx: number | null;
  autoPlayTriggers: Readonly<Record<number, number>>;
  stopAllTrigger: number;
  resynthSeq: number | null;
  onSliceStarted: (idx: number) => void;
  onSlicePaused: (idx: number) => void;
  onSliceProgress: (idx: number, ratio: number) => void;
  onSliceEnded: (idx: number) => void;
  onResynthesizeSingle: (line: ScriptLine, lineSeq: number) => void;
}) {
  return (
    <div className="divide-y divide-rule border-t border-rule">
      {props.synthResult.slices.map((slice, idx) => {
        const targetLine = props.activeScriptLines.find((l) => l.line_seq === slice.line_seq);
        const speakerLabel = resolveCommentSpeakerLabel({
          voiceSlot: slice.voice_slot,
          utteranceKind: slice.utterance_kind,
          utteranceId: slice.utterance_id,
          unitId: targetLine?.unit_id,
          authorLabel: targetLine?.author_id,
          isOp: targetLine?.is_op,
          displayText: slice.display_text,
          parsedUnits: props.activePost?.cleanedUnits.map((u) => ({
            unit_id: u.unit_id,
            unit_kind: u.unit_kind,
            author_label: u.author_id,
            is_op: u.unit_kind === "POST_BODY",
            clean_text: u.clean_text,
            raw_text: u.clean_text,
          })),
        });
        return (
          <SynthesizedSliceCard
            key={`${slice.utterance_id}-${slice.line_seq}`}
            slice={slice}
            speakerLabel={speakerLabel}
            ttsVendors={props.ttsVendors}
            account={props.activeAccount}
            usdToCnyRate={props.synthResult.billing_summary.usd_to_cny_rate ?? 7.2}
            currencyDisplay={props.currencyDisplay}
            autoPlayTrigger={props.autoPlayTriggers[idx] ?? 0}
            stopTrigger={props.stopAllTrigger}
            resynthesizing={props.resynthSeq === slice.line_seq}
            isActivePlaying={props.activePlayingIdx === idx}
            onPlaybackStarted={() => props.onSliceStarted(idx)}
            onPlaybackPaused={() => props.onSlicePaused(idx)}
            onProgressRatioChange={(ratio) => props.onSliceProgress(idx, ratio)}
            onEnded={() => props.onSliceEnded(idx)}
            onResynthesizeSingle={() => {
              if (targetLine) {
                props.onResynthesizeSingle(targetLine, slice.line_seq);
              }
            }}
          />
        );
      })}
    </div>
  );
}

function TtsSecondaryDrawers(props: {
  auditionOpen: boolean;
  ratingOpen: boolean;
  ttsVendors: readonly TtsVendorInstance[];
  activeAccount: WorkbenchUserAccount;
  onAuditionOpenChange: (open: boolean) => void;
  onRatingOpenChange: (open: boolean) => void;
}) {
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <Collapsible
        open={props.auditionOpen}
        onOpenChange={props.onAuditionOpenChange}
        className="apple-card-surface overflow-hidden"
      >
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-ink transition-colors hover:bg-paper-2/70"
          >
            <span>双角色音色交替试听（按需展开）</span>
            <ChevronDown
              aria-hidden="true"
              className={`size-4 text-ink-muted transition-transform duration-150 ${
                props.auditionOpen ? "rotate-180" : ""
              }`}
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-rule">
          <TtsJointAuditionCard ttsVendors={props.ttsVendors} account={props.activeAccount} />
        </CollapsibleContent>
      </Collapsible>

      <Collapsible
        open={props.ratingOpen}
        onOpenChange={props.onRatingOpenChange}
        className="apple-card-surface overflow-hidden"
      >
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-ink transition-colors hover:bg-paper-2/70"
          >
            <span>语音听感主观评分（随合成报告自动记录）</span>
            <ChevronDown
              aria-hidden="true"
              className={`size-4 text-ink-muted transition-transform duration-150 ${
                props.ratingOpen ? "rotate-180" : ""
              }`}
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-rule">
          <TtsAcousticRatingCard />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function TtsPlaybackWorkspaceSplit(props: {
  synthResult: SynthesizeScriptResponse | null;
  activeScriptLines: readonly ScriptLine[];
  activeSlot: AiScriptSlot | null;
  activePost: QueuedPostDraft | null;
  ttsVendors: readonly TtsVendorInstance[];
  activeAccount: WorkbenchUserAccount;
  currencyDisplay: "CNY" | "USD";
  activePlayingIdx: number | null;
  activeProgressRatio: number;
  autoPlayTriggers: Readonly<Record<number, number>>;
  stopAllTrigger: number;
  resynthSeq: number | null;
  onSliceStarted: (idx: number) => void;
  onSlicePaused: (idx: number) => void;
  onSliceProgress: (idx: number, ratio: number) => void;
  onSliceEnded: (idx: number) => void;
  onResynthesizeSingle: (line: ScriptLine, lineSeq: number) => void;
  onJumpToLine: (idx: number) => void;
}) {
  const hasSlices = Boolean(props.synthResult && props.synthResult.slices.length > 0);
  if (props.activeScriptLines.length === 0 && !hasSlices) {
    return null;
  }

  return (
    <div className="grid gap-4 xl:grid-cols-12">
      <div className="xl:col-span-7">
        {props.synthResult && props.synthResult.slices.length > 0 ? (
          <TtsSynthSlicesColumn
            synthResult={props.synthResult}
            activeScriptLines={props.activeScriptLines}
            activePost={props.activePost}
            ttsVendors={props.ttsVendors}
            activeAccount={props.activeAccount}
            currencyDisplay={props.currencyDisplay}
            activePlayingIdx={props.activePlayingIdx}
            autoPlayTriggers={props.autoPlayTriggers}
            stopAllTrigger={props.stopAllTrigger}
            resynthSeq={props.resynthSeq}
            onSliceStarted={props.onSliceStarted}
            onSlicePaused={props.onSlicePaused}
            onSliceProgress={props.onSliceProgress}
            onSliceEnded={props.onSliceEnded}
            onResynthesizeSingle={props.onResynthesizeSingle}
          />
        ) : (
          <div className="flex h-full min-h-[200px] items-center justify-center rounded-xl border border-dashed border-rule bg-paper-2/40 px-4 py-12 text-center text-xs text-ink-muted">
            点击右上角「合成语音」后，此处展示每段声学波形，点击「整篇顺序联播」可自动连续播报。
          </div>
        )}
      </div>

      <div className="xl:col-span-5">
        <TtsScriptFollowPanel
          lines={props.activeScriptLines}
          activeSlotLabel={
            props.activeSlot
              ? `${props.activeSlot.slot_name} · ${props.activeSlot.prompt_label}`
              : undefined
          }
          activePlayingIdx={props.activePlayingIdx}
          progressRatio={props.activeProgressRatio}
          canJumpPlay={hasSlices}
          cleanedUnits={props.activePost?.cleanedUnits ?? []}
          onJumpToLine={props.onJumpToLine}
        />
      </div>
    </div>
  );
}

export interface TtsStudioViewProps {
  embedded?: boolean;
  targetLang?: TargetLanguageCode;
  onBackToScript?: () => void;
  scriptSlots?: readonly AiScriptSlot[];
  selectedSlotId?: string;
  onSelectSlot?: (slotId: string) => void;
  onQuickExtractLines?: (lines: ScriptLine[]) => void;
}

export function TtsStudioView({
  embedded = false,
  targetLang,
  onBackToScript,
  scriptSlots,
  selectedSlotId,
  onSelectSlot,
  onQuickExtractLines,
}: TtsStudioViewProps = {}) {
  const {
    draft,
    updateDraft,
    activeAccount,
    activePost,
    upsertUserInState,
    refreshUsers,
    openReportCenter,
    setActiveNav,
  } = useWorkbench();

  const [ttsVendors, setTtsVendors] = useState<TtsVendorInstance[]>([]);
  const [cacheDomain, setCacheDomain] = useState<CacheDomain>(
    activeAccount.iosPrefs.default_cache_domain,
  );
  const [ttsMode, setTtsMode] = useState<"auto_route" | "vendor" | "macos">("auto_route");
  const [selectedVendorId, setSelectedVendorId] = useState<string>("");
  const [voiceOverride, setVoiceOverride] = useState<string>("");

  const [synthResult, setSynthResult] = useState<SynthesizeScriptResponse | null>(null);
  const [totalReqLatencyMs, setTotalReqLatencyMs] = useState<number>(0);
  const [synthesizing, setSynthesizing] = useState(false);
  const [resynthSeq, setResynthSeq] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastReportRunId, setLastReportRunId] = useState<string | null>(null);
  const [auditionOpen, setAuditionOpen] = useState(false);
  const [ratingOpen, setRatingOpen] = useState(false);

  const [sequentialPlayingIdx, setSequentialPlayingIdx] = useState<number | null>(null);
  const [manualPlayingIdx, setManualPlayingIdx] = useState<number | null>(null);
  const [activeProgressRatio, setActiveProgressRatio] = useState<number>(0);
  const [autoPlayTriggers, setAutoPlayTriggers] = useState<Record<number, number>>({});
  const [stopAllTrigger, setStopAllTrigger] = useState(0);
  const seqTimerRef = useRef<number | null>(null);

  const clearPendingSeqTimer = useCallback(() => {
    if (seqTimerRef.current !== null) {
      window.clearTimeout(seqTimerRef.current);
      seqTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPendingSeqTimer, [clearPendingSeqTimer]);

  useEffect(() => {
    setCacheDomain(activeAccount.iosPrefs.default_cache_domain);
  }, [activeAccount.iosPrefs.default_cache_domain]);

  const loadVendors = useCallback(async () => {
    try {
      const res = await apiListTtsVendors();
      setTtsVendors(res.vendors);
      if (res.vendors[0] && !selectedVendorId) {
        setSelectedVendorId(res.vendors[0].id);
      }
    } catch {
      // ignore offline
    }
  }, [selectedVendorId]);

  useEffect(() => {
    void loadVendors();
  }, [loadVendors]);

  const hasSlotMode = scriptSlots !== undefined;
  const activeSlot = scriptSlots?.find((s) => s.slot_id === selectedSlotId) ?? null;
  const activeScriptLines = selectActiveTtsScriptLines(
    activeSlot,
    hasSlotMode,
    activePost?.postId,
    draft.scriptPostId,
    draft.editableLines,
  );
  const activePlayingIdx = sequentialPlayingIdx ?? manualPlayingIdx;

  const buildSynthesisPayload = (
    linesToSynth: ScriptLine[],
  ): Parameters<typeof apiSynthesizeScript>[1] => {
    const effectiveDomain =
      cacheDomain === "PRIVATE"
        ? "internal.private.local"
        : (activePost?.sourceDomain ?? "www.reddit.com");
    const payload: Parameters<typeof apiSynthesizeScript>[1] = {
      post_id: activePost?.postId ?? "pub_espresso_maintenance_01",
      source_domain: effectiveDomain,
      client_cache_domain: cacheDomain,
      target_lang: targetLang ?? activeAccount.iosPrefs.language_prefs.target_lang,
      tts_mode: ttsMode,
      lines: linesToSynth,
    };
    if (ttsMode === "vendor" && selectedVendorId) {
      payload.vendor_id = selectedVendorId;
    }
    if (voiceOverride.trim()) {
      payload.voice_override = voiceOverride.trim();
    }
    return payload;
  };

  const runSynthesisForLines = async (linesToSynth: ScriptLine[], singleLineSeq?: number) => {
    if (linesToSynth.length === 0) {
      setErrorMsg("当前没有可合成的朗读语句，请先选择上阶段已生成的脚本槽位或提取朗读句。");
      return;
    }
    setResynthSeq(singleLineSeq ?? null);
    setSynthesizing(singleLineSeq === undefined);
    setErrorMsg(null);
    try {
      const { data, latencyMs } = await apiSynthesizeScript(
        activeAccount,
        buildSynthesisPayload(linesToSynth),
      );
      setTotalReqLatencyMs(latencyMs);
      setSynthResult((prev) => mergeSingleOrFullSynthResult(prev, data, singleLineSeq));
      upsertUserInState({
        ...activeAccount,
        remainingQuotaMs: data.billing_summary.remaining_quota_ms,
      });
      void refreshUsers().catch(() => undefined);
      if (singleLineSeq === undefined) {
        const recorded = await recordQualitySynthesisReport({
          account: activeAccount,
          postId: activePost?.postId ?? "pub_espresso_maintenance_01",
          script: activeSlot?.generated_script ?? draft.generatedScript,
          synthResult: data,
          totalRequestLatencyMs: latencyMs,
          scriptHumanScore: draft.scriptHumanScore,
          acousticEval: draft.ttsAcousticEval,
        });
        if (recorded) {
          setLastReportRunId(recorded.run_id);
        }
      }
    } catch (err) {
      setErrorMsg(formatClientError(err, "语音合成请求失败"));
    } finally {
      setSynthesizing(false);
      setResynthSeq(null);
    }
  };

  const triggerSliceAutoPlay = (idx: number) => {
    clearPendingSeqTimer();
    setManualPlayingIdx(null);
    setActiveProgressRatio(0);
    setSequentialPlayingIdx(idx);
    setAutoPlayTriggers((prev) => ({
      ...prev,
      [idx]: (prev[idx] ?? 0) + 1,
    }));
  };

  const handleStopSequentialPlay = () => {
    clearPendingSeqTimer();
    setSequentialPlayingIdx(null);
    setManualPlayingIdx(null);
    setActiveProgressRatio(0);
    setStopAllTrigger((prev) => prev + 1);
  };

  const handleClearSynthResult = () => {
    handleStopSequentialPlay();
    setSynthResult(null);
    setTotalReqLatencyMs(0);
    setLastReportRunId(null);
    setErrorMsg(null);
  };

  const handleSelectSlotAndReset = (slotId: string) => {
    handleClearSynthResult();
    onSelectSlot?.(slotId);
  };

  const handleSlicePlaybackEnded = (idx: number) => {
    if (manualPlayingIdx === idx) {
      setManualPlayingIdx(null);
      setActiveProgressRatio(0);
    }
    if (sequentialPlayingIdx !== idx || !synthResult) {
      return;
    }
    const nextIdx = idx + 1;
    const nextSlice = synthResult.slices[nextIdx];
    if (!nextSlice) {
      setSequentialPlayingIdx(null);
      setActiveProgressRatio(0);
      return;
    }
    const pauseMs = Math.min(2000, Math.max(0, nextSlice.pause_before_ms));
    clearPendingSeqTimer();
    seqTimerRef.current = window.setTimeout(() => {
      seqTimerRef.current = null;
      triggerSliceAutoPlay(nextIdx);
    }, pauseMs);
  };

  return (
    <div className="space-y-5">
      {!embedded && (
        <div>
          <h2 className="text-lg font-medium tracking-tight text-ink">语音合成与声学评测</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            使用当前账号合成多角色播客语音，核验时长扣减、缓存复用与真实音频波形。
          </p>
        </div>
      )}

      {lastReportRunId && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-ok/25 bg-ok-soft px-4 py-2.5 text-xs">
          <span className="text-ink">本次整篇语音合成指标已自动记入测试报告中心。</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openReportCenter(lastReportRunId)}
          >
            查看合成验收报告
            <ArrowRight aria-hidden="true" className="size-3" />
          </Button>
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                朗读脚本语音合成（待合成 {activeScriptLines.length} 句）
              </CardTitle>
              <CardDescription>
                选定上阶段生成的朗读脚本即可一键合成，开启顺序联播时右侧脚本同步高亮对应句。
              </CardDescription>
            </div>
            <TtsStudioHeaderActions
              onBackToScript={onBackToScript}
              activeLineCount={activeScriptLines.length}
              synthSliceCount={synthResult?.slices.length ?? 0}
              isSequentialPlaying={sequentialPlayingIdx !== null}
              synthesizing={synthesizing}
              onLoadStarter={() => {
                const derivedLines = buildLinesFromQueuedPost(activePost);
                if (derivedLines.length > 0 && activePost) {
                  if (onQuickExtractLines) {
                    onQuickExtractLines(derivedLines);
                  }
                  updateDraft((prev) => ({
                    ...prev,
                    scriptPostId: activePost.postId,
                    editableLines: derivedLines,
                  }));
                } else {
                  onBackToScript?.();
                }
              }}
              onStartSequential={() => triggerSliceAutoPlay(0)}
              onStopSequential={handleStopSequentialPlay}
              onClearSynth={handleClearSynthResult}
              onSynthesize={() => void runSynthesisForLines(activeScriptLines)}
            />
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {scriptSlots && scriptSlots.length > 0 && selectedSlotId && (
            <TtsSlotSourceSelector
              slots={scriptSlots}
              selectedSlotId={selectedSlotId}
              onSelectSlot={handleSelectSlotAndReset}
            />
          )}

          {errorMsg && (
            <Alert variant="destructive">
              <AlertTitle>语音合成失败</AlertTitle>
              <AlertDescription>{errorMsg}</AlertDescription>
            </Alert>
          )}

          <TtsAcousticParamsGrid
            cacheDomain={cacheDomain}
            ttsMode={ttsMode}
            selectedVendorId={selectedVendorId}
            voiceOverride={voiceOverride}
            ttsVendors={ttsVendors}
            onCacheDomainChange={setCacheDomain}
            onTtsModeChange={setTtsMode}
            onVendorChange={setSelectedVendorId}
            onVoiceOverrideChange={setVoiceOverride}
            onGoToInfra={() => setActiveNav("infra")}
          />

          {synthResult?.handover && (
            <Alert variant="destructive">
              <AlertTriangle aria-hidden="true" className="size-4" />
              <AlertTitle>
                配额已用尽，已完成前{" "}
                <span className="measured">{synthResult.handover.completed_utterance_seq}</span>{" "}
                句合成，剩余{" "}
                <span className="measured">{synthResult.handover.handover_units.length}</span>{" "}
                句转交端侧离线续播
              </AlertTitle>
              <AlertDescription>
                当前账号剩余可用配额为{" "}
                <span className="measured">
                  {formatQuotaMs(synthResult.handover.remaining_quota_ms)}
                </span>
                ，后续未合成语句已自动切换为端侧本机语音继续播报。
              </AlertDescription>
            </Alert>
          )}

          {synthResult && (
            <TtsBillingLedgerCard
              synthResult={synthResult}
              totalReqLatencyMs={totalReqLatencyMs}
              currencyDisplay={draft.ttsCurrencyDisplay}
              onCurrencyChange={(cur) =>
                updateDraft((prev) => ({ ...prev, ttsCurrencyDisplay: cur }))
              }
            />
          )}

          <TtsPlaybackWorkspaceSplit
            synthResult={synthResult}
            activeScriptLines={activeScriptLines}
            activeSlot={activeSlot}
            activePost={activePost}
            ttsVendors={ttsVendors}
            activeAccount={activeAccount}
            currencyDisplay={draft.ttsCurrencyDisplay}
            activePlayingIdx={activePlayingIdx}
            activeProgressRatio={activeProgressRatio}
            autoPlayTriggers={autoPlayTriggers}
            stopAllTrigger={stopAllTrigger}
            resynthSeq={resynthSeq}
            onSliceStarted={(idx) => {
              if (sequentialPlayingIdx !== idx) {
                setManualPlayingIdx(idx);
              }
            }}
            onSlicePaused={(idx) => {
              if (manualPlayingIdx === idx) {
                setManualPlayingIdx(null);
              }
            }}
            onSliceProgress={(idx, ratio) => {
              if (activePlayingIdx === idx) {
                setActiveProgressRatio(ratio);
              }
            }}
            onSliceEnded={handleSlicePlaybackEnded}
            onResynthesizeSingle={(line, lineSeq) => {
              void runSynthesisForLines([line], lineSeq);
            }}
            onJumpToLine={(idx) => triggerSliceAutoPlay(idx)}
          />
        </CardContent>
      </Card>

      <TtsSecondaryDrawers
        auditionOpen={auditionOpen}
        ratingOpen={ratingOpen}
        ttsVendors={ttsVendors}
        activeAccount={activeAccount}
        onAuditionOpenChange={setAuditionOpen}
        onRatingOpenChange={setRatingOpen}
      />
    </div>
  );
}
