import { CleaningTab } from "@/components/director/cleaning-tab";
import { PromptManagerSheet } from "@/components/director/prompt-manager-sheet";
import { SampleBatchImporter } from "@/components/director/sample-batch-importer";
import {
  applyQuickLinesToSlot,
  buildInitialSlotsForPost,
  hydrateSlotsFromSavedScriptLines,
  makePostTargetLangKey,
  mergeCachedScriptsIntoSlots,
  toEditableLinesFromSlot,
} from "@/components/director/script-slots-helpers";
import { AiScriptSlotsPanel } from "@/components/director/script-slots-panel";
import { TranslationTab } from "@/components/director/translation-tab";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import {
  TextCachePolicyCard,
  formatCacheTtlShortLabel,
} from "@/components/shared/text-cache-policy-card";
import { TtsStudioView } from "@/components/tts/tts-studio-view";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiFetchPostCacheAssociations,
  apiFetchPromptsStore,
  apiListLlmVendors,
  apiRunTranslationTest,
} from "@/lib/api-client";
import type { ClientWorkspaceDraft } from "@/lib/client-storage";
import { formatClientError } from "@/lib/formatters";
import { isBuiltinMockPostId } from "@/lib/sample-packs";
import {
  CACHE_DOMAIN_LABELS,
  DENSITY_TIER_LABELS,
  DIRECTOR_MODE_LABELS,
  formatLanguageLabel,
  formatPostHumanTitle,
} from "@/lib/ui-labels";
import { readOptionalUrlParam, writeUrlQueryParam } from "@/lib/url-state";
import type {
  AiScriptSlot,
  LlmVendorInstance,
  PromptsStoreResponse,
  QualityLabStep,
  QueuedPostDraft,
  ScriptLine,
  TargetLanguageCode,
  UserPostRecord,
} from "@/types/workbench";
import { ArrowRight, ChevronDown, Clock, FileUp, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

type IngestVerifyMode = "clean" | "translate";

const QUALITY_STEP_OPTIONS: ReadonlyArray<{ value: QualityLabStep; label: string }> = [
  { value: "ingest", label: "1. 样本与清洗译制" },
  { value: "script", label: "2. 朗读脚本生成" },
  { value: "tts", label: "3. 语音合成" },
];

const INGEST_VERIFY_OPTIONS: ReadonlyArray<{ value: IngestVerifyMode; label: string }> = [
  { value: "clean", label: "正文清洗核验" },
  { value: "translate", label: "跨语种译制核验" },
];

function resolvePostSourceLabel(
  postId: string,
  realPostIdSet: ReadonlySet<string>,
): { prefix: string; badgeText: string; isReal: boolean } {
  if (realPostIdSet.has(postId)) {
    return { prefix: "真实贴文 · ", badgeText: "真实数据", isReal: true };
  }
  if (isBuiltinMockPostId(postId)) {
    return { prefix: "兜底样本 · ", badgeText: "兜底样本", isReal: false };
  }
  return { prefix: "自定义 · ", badgeText: "本地导入", isReal: false };
}

function resolveLanguageRouteHint(
  sourceLang: string | undefined,
  targetLang: string,
  passthroughLangs: readonly string[],
): { needsTranslation: boolean; label: string } {
  const src = sourceLang || "zh-CN";
  if (src === targetLang || passthroughLangs.includes(src)) {
    return {
      needsTranslation: false,
      label: `同语种免译（${formatLanguageLabel(src)}）`,
    };
  }
  return {
    needsTranslation: true,
    label: `跨语种译制（${formatLanguageLabel(src)} → ${formatLanguageLabel(targetLang)}）`,
  };
}

function useQualityPostCacheSync(params: {
  activePostId: string;
  targetLang: TargetLanguageCode;
  postLangKey: string;
  promptsStore: PromptsStoreResponse | null;
  updateDraft: (updater: (prev: ClientWorkspaceDraft) => ClientWorkspaceDraft) => void;
  onTtlHoursSynced: (hours: number) => void;
}) {
  const { activePostId, targetLang, postLangKey, promptsStore, updateDraft, onTtlHoursSynced } =
    params;

  useEffect(() => {
    if (!activePostId || !postLangKey) {
      return;
    }
    let cancelled = false;
    void apiFetchPostCacheAssociations(activePostId, targetLang)
      .then((assoc) => {
        if (cancelled) {
          return;
        }
        onTtlHoursSynced(assoc.translation_ttl_hours);
        updateDraft((prev) => {
          const prevSlots = prev.scriptSlotsByPostId[postLangKey] ?? [];
          const nextSlots = mergeCachedScriptsIntoSlots(prevSlots, promptsStore, assoc.scripts);
          const nextTransMap = assoc.translation
            ? { ...prev.translationResultsByPostId, [postLangKey]: assoc.translation }
            : prev.translationResultsByPostId;
          const nextSelectedId =
            prev.selectedSynthSlotIdByPostId[postLangKey] || nextSlots[0]?.slot_id || "";
          return {
            ...prev,
            translationResultsByPostId: nextTransMap,
            scriptSlotsByPostId: {
              ...prev.scriptSlotsByPostId,
              [postLangKey]: nextSlots,
            },
            selectedSynthSlotIdByPostId: {
              ...prev.selectedSynthSlotIdByPostId,
              [postLangKey]: nextSelectedId,
            },
          };
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activePostId, targetLang, postLangKey, promptsStore, updateDraft, onTtlHoursSynced]);
}

function useLegacySavedPostScriptSlotSync(params: {
  activePostId: string;
  targetLang: TargetLanguageCode;
  accountDefaultTargetLang: TargetLanguageCode;
  postLangKey: string;
  promptsStore: PromptsStoreResponse | null;
  matchedRealPost: UserPostRecord | undefined;
  updateDraft: (updater: (prev: ClientWorkspaceDraft) => ClientWorkspaceDraft) => void;
}) {
  const {
    activePostId,
    targetLang,
    accountDefaultTargetLang,
    postLangKey,
    promptsStore,
    matchedRealPost,
    updateDraft,
  } = params;

  useEffect(() => {
    if (
      !activePostId ||
      !postLangKey ||
      targetLang !== accountDefaultTargetLang ||
      !matchedRealPost ||
      matchedRealPost.script_lines.length === 0
    ) {
      return;
    }
    const savedLines = matchedRealPost.script_lines;
    const savedAtMs = matchedRealPost.updated_at_ms;
    updateDraft((prev) => {
      const prevSlots = prev.scriptSlotsByPostId[postLangKey] ?? [];
      if (prevSlots.some((slot) => slot.lines.length > 0)) {
        return prev;
      }
      const nextSlots = hydrateSlotsFromSavedScriptLines(
        prevSlots,
        promptsStore,
        savedLines,
        savedAtMs,
      );
      const nextSelectedId =
        prev.selectedSynthSlotIdByPostId[postLangKey] || nextSlots[0]?.slot_id || "";
      return {
        ...prev,
        scriptSlotsByPostId: {
          ...prev.scriptSlotsByPostId,
          [postLangKey]: nextSlots,
        },
        selectedSynthSlotIdByPostId: {
          ...prev.selectedSynthSlotIdByPostId,
          [postLangKey]: nextSelectedId,
        },
      };
    });
  }, [
    activePostId,
    targetLang,
    accountDefaultTargetLang,
    postLangKey,
    promptsStore,
    matchedRealPost,
    updateDraft,
  ]);
}

function QualityPostSwitcherBar(props: {
  activePost: QueuedPostDraft | null;
  postQueue: readonly QueuedPostDraft[];
  realPostIdSet: ReadonlySet<string>;
  loadingRealPosts: boolean;
  hasRealPosts: boolean;
  onSelectPost: (postId: string) => void;
  onRefreshRealPosts: () => void;
  onGoToAccounts: () => void;
}) {
  const activePostMeta = props.activePost
    ? resolvePostSourceLabel(props.activePost.postId, props.realPostIdSet)
    : null;

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-rule bg-surface px-3 py-1.5">
      <span className="text-xs font-medium text-ink-2">调试贴文</span>
      <Select value={props.activePost?.postId ?? ""} onValueChange={props.onSelectPost}>
        <SelectTrigger size="sm" className="min-w-[260px] max-w-[360px] text-xs">
          <SelectValue placeholder="选择调试贴文" />
        </SelectTrigger>
        <SelectContent position="popper">
          {props.postQueue.map((post) => {
            const meta = resolvePostSourceLabel(post.postId, props.realPostIdSet);
            return (
              <SelectItem key={post.postId} value={post.postId}>
                {meta.prefix}
                {formatPostHumanTitle(post.postId, props.postQueue)}（{post.cleanedUnits.length} 条
                · {CACHE_DOMAIN_LABELS[post.cacheDomain]}）
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>

      {props.activePost && activePostMeta && (
        <Badge variant={activePostMeta.isReal ? "ok" : "secondary"} className="text-[10px]">
          {activePostMeta.badgeText}
        </Badge>
      )}

      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={props.loadingRealPosts}
        title="刷新当前账号真实贴文"
        onClick={props.onRefreshRealPosts}
      >
        <RefreshCw
          aria-hidden="true"
          className={`size-3.5 ${props.loadingRealPosts ? "animate-spin" : ""}`}
        />
      </Button>

      {!props.hasRealPosts && (
        <Button type="button" variant="outline" size="xs" onClick={props.onGoToAccounts}>
          去采集真实贴文
        </Button>
      )}
    </div>
  );
}

function QualityAccountPrefsBar(props: {
  modeLabel: string;
  densityLabel: string;
  opMustRead: boolean;
  langRouteLabel: string;
  onGoToAccounts: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rule bg-paper-2/60 px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-ink-2">
        <SlidersHorizontal aria-hidden="true" className="size-3.5 text-ink-muted" />
        <span>当前账号导播偏好：</span>
        <Badge variant="outline">{props.modeLabel}</Badge>
        <Badge variant="outline">{props.densityLabel}</Badge>
        <Badge variant="outline">{props.opMustRead ? "帖主回复必读" : "帖主回复可选"}</Badge>
        <Badge variant="outline">{props.langRouteLabel}</Badge>
      </div>
      <Button type="button" variant="ghost" size="xs" onClick={props.onGoToAccounts}>
        修改账号偏好
      </Button>
    </div>
  );
}

function QualityIngestTabSection(props: {
  ingestMode: IngestVerifyMode;
  llmVendors: readonly LlmVendorInstance[];
  activeTranslatorBody: string;
  targetLang: TargetLanguageCode;
  postQueueLength: number;
  translating: boolean;
  translationError: string | null;
  advancedImportOpen: boolean;
  onIngestModeChange: (mode: IngestVerifyMode) => void;
  onTargetLangChange: (lang: TargetLanguageCode) => void;
  onGoToScript: () => void;
  onExecuteTranslate: (
    cacheKey: string,
    payload: Parameters<typeof apiRunTranslationTest>[0],
  ) => Promise<void>;
  onClearTranslationError: (cacheKey: string) => void;
  onOpenTranslatorPrompt: () => void;
  onAdvancedImportOpenChange: (open: boolean) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AppleSegmented
          layoutId="quality-ingest-submode"
          ariaLabel="清洗与跨语种译制核验切换"
          value={props.ingestMode}
          options={INGEST_VERIFY_OPTIONS}
          onValueChange={props.onIngestModeChange}
        />

        <Button type="button" size="sm" onClick={props.onGoToScript}>
          下一步：朗读脚本生成
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Button>
      </div>

      <div className={props.ingestMode === "clean" ? "" : "hidden"}>
        <CleaningTab />
      </div>
      <div className={props.ingestMode === "translate" ? "" : "hidden"}>
        <TranslationTab
          llmVendors={props.llmVendors}
          activeTranslatorPrompt={props.activeTranslatorBody}
          targetLang={props.targetLang}
          onTargetLangChange={props.onTargetLangChange}
          running={props.translating}
          externalErrMsg={props.translationError}
          onExecuteTranslate={props.onExecuteTranslate}
          onClearExternalError={props.onClearTranslationError}
          onOpenPromptSheet={props.onOpenTranslatorPrompt}
        />
      </div>

      <Collapsible
        open={props.advancedImportOpen}
        onOpenChange={props.onAdvancedImportOpenChange}
        className="apple-card-surface overflow-hidden"
      >
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-ink-2 transition-colors hover:bg-paper-2/70"
          >
            <span className="inline-flex items-center gap-2">
              <FileUp aria-hidden="true" className="size-3.5 text-ink-muted" />
              高级样本工具：导入本地文件 / 追加评论批次 / 队列维护（当前共{" "}
              <span className="measured">{props.postQueueLength}</span> 篇）
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`size-4 text-ink-muted transition-transform duration-150 ${
                props.advancedImportOpen ? "rotate-180" : ""
              }`}
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t border-rule p-4">
          <SampleBatchImporter />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function QualityStepHeaderBar(props: {
  qualityStep: "ingest" | "script" | "tts";
  unitCount: number;
  langRoute: { label: string; needsTranslation: boolean };
  selectedLineCount: number;
  cachePolicyOpen: boolean;
  cacheTtlHours: number;
  onQualityStepChange: (step: "ingest" | "script" | "tts") => void;
  onToggleCachePolicy: () => void;
}) {
  return (
    <div className="apple-card-surface flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <AppleSegmented
        layoutId="quality-lab-step-switch"
        ariaLabel="播客质量三步工作流切换"
        value={props.qualityStep}
        options={QUALITY_STEP_OPTIONS}
        onValueChange={props.onQualityStepChange}
      />

      <div className="measured flex flex-wrap items-center gap-3 text-xs text-ink-muted">
        <span>
          正文与评论 <strong className="text-ink">{props.unitCount}</strong> 条
        </span>
        <span aria-hidden="true" className="text-rule-2">
          ·
        </span>
        <span>
          <strong className={props.langRoute.needsTranslation ? "text-cool" : "text-ink"}>
            {props.langRoute.label}
          </strong>
        </span>
        <span aria-hidden="true" className="text-rule-2">
          ·
        </span>
        <span>
          待合成脚本 <strong className="text-ink">{props.selectedLineCount}</strong> 句
        </span>
        <Button
          type="button"
          variant={props.cachePolicyOpen ? "secondary" : "outline"}
          size="xs"
          onClick={props.onToggleCachePolicy}
        >
          <Clock aria-hidden="true" className="mr-1 size-3" />
          缓存有效期 {formatCacheTtlShortLabel(props.cacheTtlHours)}
        </Button>
      </div>
    </div>
  );
}

function resolveTranslatorPromptBody(promptsStore: PromptsStoreResponse | null): string {
  if (!promptsStore) {
    return "";
  }
  const active = promptsStore.translator.versions.find(
    (v) => v.version_id === promptsStore.translator.active_version_id,
  );
  return active?.system_prompt_body ?? "";
}

export function QualityLabView() {
  const {
    draft,
    updateDraft,
    activeAccount,
    activePost,
    accountRealPosts,
    loadingAccountRealPosts,
    refreshAccountRealPosts,
    qualityStep,
    setQualityStep,
    setActiveNav,
    adoptGeneratedScript,
  } = useWorkbench();
  const [ingestMode, setIngestMode] = useState<IngestVerifyMode>("clean");
  const [targetLang, setTargetLang] = useState<TargetLanguageCode>(
    activeAccount.iosPrefs.language_prefs.target_lang,
  );
  const [llmVendors, setLlmVendors] = useState<LlmVendorInstance[]>([]);
  const [promptsStore, setPromptsStore] = useState<PromptsStoreResponse | null>(null);
  const [selectedVendorId, setSelectedVendorId] = useState<string>("AUTO");
  const [promptSheetOpen, setPromptSheetOpen] = useState(
    () => readOptionalUrlParam("prompt_mgr") === "1",
  );
  const [promptSheetTarget, setPromptSheetTarget] = useState<"director" | "translator">("director");
  const [advancedImportOpen, setAdvancedImportOpen] = useState(false);
  const [cachePolicyOpen, setCachePolicyOpen] = useState(false);
  const [cacheTtlHours, setCacheTtlHours] = useState(168);
  const [translatingByKey, setTranslatingByKey] = useState<Record<string, boolean>>({});
  const [translationErrorByKey, setTranslationErrorByKey] = useState<Record<string, string | null>>(
    {},
  );

  useEffect(() => {
    setTargetLang(activeAccount.iosPrefs.language_prefs.target_lang);
  }, [activeAccount.iosPrefs.language_prefs.target_lang]);

  const executeTranslateForKey = useCallback(
    async (cacheKey: string, payload: Parameters<typeof apiRunTranslationTest>[0]) => {
      setTranslatingByKey((prev) => ({ ...prev, [cacheKey]: true }));
      setTranslationErrorByKey((prev) => ({ ...prev, [cacheKey]: null }));
      try {
        const res = await apiRunTranslationTest(payload);
        updateDraft((prev) => ({
          ...prev,
          translationResultsByPostId: {
            ...prev.translationResultsByPostId,
            [cacheKey]: res,
          },
        }));
      } catch (err) {
        setTranslationErrorByKey((prev) => ({
          ...prev,
          [cacheKey]: formatClientError(err, "跨语种译制请求失败"),
        }));
      } finally {
        setTranslatingByKey((prev) => ({ ...prev, [cacheKey]: false }));
      }
    },
    [updateDraft],
  );

  const handlePromptSheetOpenChange = useCallback((nextOpen: boolean) => {
    setPromptSheetOpen(nextOpen);
    writeUrlQueryParam("prompt_mgr", nextOpen ? "1" : null);
  }, []);

  const loadQualityDeps = useCallback(async () => {
    const [vendorsRes, promptsRes] = await Promise.allSettled([
      apiListLlmVendors(),
      apiFetchPromptsStore(),
    ]);
    if (vendorsRes.status === "fulfilled") {
      setLlmVendors(vendorsRes.value);
    }
    if (promptsRes.status === "fulfilled") {
      setPromptsStore(promptsRes.value);
    }
  }, []);

  useEffect(() => {
    void loadQualityDeps();
    void refreshAccountRealPosts();
  }, [loadQualityDeps, refreshAccountRealPosts]);

  const activePostId = activePost?.postId ?? "";
  const postLangKey = activePostId ? makePostTargetLangKey(activePostId, targetLang) : "";

  useQualityPostCacheSync({
    activePostId,
    targetLang,
    postLangKey,
    promptsStore,
    updateDraft,
    onTtlHoursSynced: setCacheTtlHours,
  });

  const matchedRealPost = accountRealPosts.find((p) => p.post_id === activePostId);
  useLegacySavedPostScriptSlotSync({
    activePostId,
    targetLang,
    accountDefaultTargetLang: activeAccount.iosPrefs.language_prefs.target_lang,
    postLangKey,
    promptsStore,
    matchedRealPost,
    updateDraft,
  });

  const persistedSlots = postLangKey ? draft.scriptSlotsByPostId[postLangKey] : undefined;

  useEffect(() => {
    if (!activePostId || !postLangKey || !promptsStore) {
      return;
    }
    if (persistedSlots && persistedSlots.length > 0) {
      return;
    }
    const initialSlots = buildInitialSlotsForPost(promptsStore);
    updateDraft((prev) => {
      if ((prev.scriptSlotsByPostId[postLangKey] ?? []).length > 0) {
        return prev;
      }
      return {
        ...prev,
        scriptSlotsByPostId: {
          ...prev.scriptSlotsByPostId,
          [postLangKey]: initialSlots,
        },
        selectedSynthSlotIdByPostId: {
          ...prev.selectedSynthSlotIdByPostId,
          [postLangKey]: initialSlots[0]?.slot_id ?? "",
        },
      };
    });
  }, [activePostId, postLangKey, promptsStore, persistedSlots, updateDraft]);

  const currentSlots = useMemo(() => {
    if (persistedSlots && persistedSlots.length > 0) {
      return persistedSlots;
    }
    return buildInitialSlotsForPost(promptsStore);
  }, [persistedSlots, promptsStore]);

  const selectedSynthSlotId =
    (postLangKey ? draft.selectedSynthSlotIdByPostId[postLangKey] : "") ||
    currentSlots[0]?.slot_id ||
    "";

  const selectedSlot =
    currentSlots.find((s) => s.slot_id === selectedSynthSlotId) ?? currentSlots[0];
  const selectedFinalLines: ScriptLine[] = useMemo(() => {
    if (selectedSlot && selectedSlot.lines.length > 0) {
      return selectedSlot.lines.map((line, i) => ({ ...line, line_seq: i + 1 }));
    }
    return [];
  }, [selectedSlot]);

  const handleSlotsChange = useCallback(
    (nextSlots: AiScriptSlot[]) => {
      if (!postLangKey) {
        return;
      }
      updateDraft((prev) => ({
        ...prev,
        scriptSlotsByPostId: {
          ...prev.scriptSlotsByPostId,
          [postLangKey]: nextSlots,
        },
      }));
    },
    [postLangKey, updateDraft],
  );

  const handleSelectSynthSlot = useCallback(
    (slotId: string) => {
      if (!postLangKey) {
        return;
      }
      updateDraft((prev) => ({
        ...prev,
        selectedSynthSlotIdByPostId: {
          ...prev.selectedSynthSlotIdByPostId,
          [postLangKey]: slotId,
        },
      }));
      const target = currentSlots.find((s) => s.slot_id === slotId);
      if (target?.generated_script) {
        adoptGeneratedScript(target.generated_script, toEditableLinesFromSlot(target.lines));
      }
    },
    [postLangKey, updateDraft, currentSlots, adoptGeneratedScript],
  );

  const realPostIdSet = new Set(accountRealPosts.map((p) => p.post_id));
  const langRoute = resolveLanguageRouteHint(
    activePost?.detectedSourceLang,
    targetLang,
    activeAccount.iosPrefs.language_prefs.passthrough_langs,
  );
  const activeTranslatorBody = resolveTranslatorPromptBody(promptsStore);
  const directorPrefs = activeAccount.iosPrefs.director_prefs;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-ink">播客质量与声学调优</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            单帖三步调试台：选定当前账号（{activeAccount.username}
            ）的一篇贴文，依次核验清洗译制、通过多提示词槽位由 AI
            生成脚本，并选定脚本进行分段连播合成。
          </p>
        </div>

        <QualityPostSwitcherBar
          activePost={activePost}
          postQueue={draft.postQueue}
          realPostIdSet={realPostIdSet}
          loadingRealPosts={loadingAccountRealPosts}
          hasRealPosts={accountRealPosts.length > 0}
          onSelectPost={(postId) => {
            updateDraft((prev) => ({ ...prev, activePostId: postId }));
          }}
          onRefreshRealPosts={() => {
            void refreshAccountRealPosts();
          }}
          onGoToAccounts={() => setActiveNav("accounts")}
        />
      </div>

      <QualityStepHeaderBar
        qualityStep={qualityStep}
        unitCount={activePost?.cleanedUnits.length ?? 0}
        langRoute={langRoute}
        selectedLineCount={selectedFinalLines.length}
        cachePolicyOpen={cachePolicyOpen}
        cacheTtlHours={cacheTtlHours}
        onQualityStepChange={setQualityStep}
        onToggleCachePolicy={() => setCachePolicyOpen((prev) => !prev)}
      />

      {cachePolicyOpen && (
        <TextCachePolicyCard
          compact
          onPolicySaved={(next) => setCacheTtlHours(next.translation_ttl_hours)}
        />
      )}

      {qualityStep === "ingest" && (
        <QualityIngestTabSection
          ingestMode={ingestMode}
          llmVendors={llmVendors}
          activeTranslatorBody={activeTranslatorBody}
          targetLang={targetLang}
          postQueueLength={draft.postQueue.length}
          translating={Boolean(translatingByKey[postLangKey])}
          translationError={translationErrorByKey[postLangKey] ?? null}
          advancedImportOpen={advancedImportOpen}
          onIngestModeChange={setIngestMode}
          onTargetLangChange={setTargetLang}
          onGoToScript={() => setQualityStep("script")}
          onExecuteTranslate={executeTranslateForKey}
          onClearTranslationError={(key) => {
            setTranslationErrorByKey((prev) => ({ ...prev, [key]: null }));
          }}
          onOpenTranslatorPrompt={() => {
            setPromptSheetTarget("translator");
            handlePromptSheetOpenChange(true);
          }}
          onAdvancedImportOpenChange={setAdvancedImportOpen}
        />
      )}

      {qualityStep === "script" && (
        <div className="space-y-4">
          <QualityAccountPrefsBar
            modeLabel={DIRECTOR_MODE_LABELS[directorPrefs.mode]}
            densityLabel={DENSITY_TIER_LABELS[directorPrefs.density_tier]}
            opMustRead={directorPrefs.op_must_read}
            langRouteLabel={langRoute.label}
            onGoToAccounts={() => setActiveNav("accounts")}
          />

          <AiScriptSlotsPanel
            llmVendors={llmVendors}
            selectedVendorId={selectedVendorId}
            targetLang={targetLang}
            promptsStore={promptsStore}
            slots={currentSlots}
            selectedSynthSlotId={selectedSynthSlotId}
            onSelectedVendorChange={setSelectedVendorId}
            onSlotsChange={handleSlotsChange}
            onSelectSynthSlot={handleSelectSynthSlot}
            onOpenPromptManager={() => {
              setPromptSheetTarget("director");
              handlePromptSheetOpenChange(true);
            }}
            onGoToSynthesis={() => setQualityStep("tts")}
          />
        </div>
      )}

      {qualityStep === "tts" && (
        <TtsStudioView
          embedded
          targetLang={targetLang}
          onBackToScript={() => setQualityStep("script")}
          scriptSlots={currentSlots}
          selectedSlotId={selectedSynthSlotId}
          onSelectSlot={handleSelectSynthSlot}
          onQuickExtractLines={(lines) => {
            if (!postLangKey) {
              return;
            }
            const nextSlots = applyQuickLinesToSlot(
              currentSlots,
              selectedSynthSlotId,
              promptsStore,
              lines,
            );
            handleSlotsChange(nextSlots);
          }}
        />
      )}

      <PromptManagerSheet
        open={promptSheetOpen}
        onOpenChange={handlePromptSheetOpenChange}
        initialTarget={promptSheetTarget}
        promptsStore={promptsStore}
        onPromptsUpdated={setPromptsStore}
        currentPostId={activePostId}
        currentUnits={activePost?.cleanedUnits ?? []}
        currentFinalLines={selectedFinalLines}
        currentHumanScore={draft.scriptHumanScore}
      />
    </div>
  );
}
