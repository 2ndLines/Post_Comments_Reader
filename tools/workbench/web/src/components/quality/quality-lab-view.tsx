import { CleaningTab } from "@/components/director/cleaning-tab";
import { PromptEvolutionPanel } from "@/components/director/prompt-evolution-panel";
import { PromptManagerSheet } from "@/components/director/prompt-manager-sheet";
import { SampleBatchImporter } from "@/components/director/sample-batch-importer";
import { ScriptLineEditor } from "@/components/director/script-line-editor";
import { TranslationTab } from "@/components/director/translation-tab";
import { AppleSegmented } from "@/components/shared/apple-segmented";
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
import { apiFetchPromptsStore, apiListLlmVendors } from "@/lib/api-client";
import { isBuiltinMockPostId } from "@/lib/sample-packs";
import { CACHE_DOMAIN_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type {
  EditableScriptLine,
  LlmVendorInstance,
  PromptsStoreResponse,
  QualityLabStep,
  ScriptLine,
} from "@/types/workbench";
import { ArrowRight, ChevronDown, History, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type IngestVerifyMode = "clean" | "translate";

const QUALITY_STEP_OPTIONS: ReadonlyArray<{ value: QualityLabStep; label: string }> = [
  { value: "ingest", label: "1. 样本与清洗译制" },
  { value: "script", label: "2. 脚本编导与进化" },
  { value: "tts", label: "3. 语音合成与声学波形" },
];

const INGEST_VERIFY_OPTIONS: ReadonlyArray<{ value: IngestVerifyMode; label: string }> = [
  { value: "clean", label: "正文清洗核验" },
  { value: "translate", label: "跨语种译制核验" },
];

function selectActiveFinalLines(
  activePostId: string | undefined,
  scriptPostId: string | null,
  editableLines: readonly EditableScriptLine[],
): ScriptLine[] {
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
  return { prefix: "", badgeText: "自定义样本", isReal: false };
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
  } = useWorkbench();
  const [ingestMode, setIngestMode] = useState<IngestVerifyMode>("clean");
  const [llmVendors, setLlmVendors] = useState<LlmVendorInstance[]>([]);
  const [promptsStore, setPromptsStore] = useState<PromptsStoreResponse | null>(null);
  const [selectedVendorId, setSelectedVendorId] = useState<string>("AUTO");
  const [promptSheetOpen, setPromptSheetOpen] = useState(false);
  const [promptSheetTarget, setPromptSheetTarget] = useState<"director" | "translator">("director");
  const [evolutionDrawerOpen, setEvolutionDrawerOpen] = useState(false);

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

  const realPostIdSet = new Set(accountRealPosts.map((p) => p.post_id));
  const activePostMeta = activePost
    ? resolvePostSourceLabel(activePost.postId, realPostIdSet)
    : null;

  const activeDirectorVersion = promptsStore?.director.versions.find(
    (v) => v.version_id === promptsStore.director.active_version_id,
  );
  const activeDirectorBody = activeDirectorVersion?.system_prompt_body ?? "";

  const activeTranslatorBody =
    promptsStore?.translator.versions.find(
      (v) => v.version_id === promptsStore.translator.active_version_id,
    )?.system_prompt_body ?? "";

  const includedFinalLines = selectActiveFinalLines(
    activePost?.postId,
    draft.scriptPostId,
    draft.editableLines,
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium tracking-tight text-ink">播客质量与声学调优</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            优先使用当前账号（{activeAccount.username}
            ）已采集/解析的真实贴文，按步骤完成清洗译制、脚本编导与多角色语音试听验收。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-rule bg-surface px-3 py-1.5">
          <span className="text-xs font-medium text-ink-2">当前测试帖</span>
          <Select
            value={activePost?.postId ?? ""}
            onValueChange={(postId) => {
              updateDraft((prev) => ({ ...prev, activePostId: postId }));
            }}
          >
            <SelectTrigger size="sm" className="min-w-[260px] text-xs">
              <SelectValue placeholder="选择测试帖子" />
            </SelectTrigger>
            <SelectContent position="popper">
              {draft.postQueue.map((post) => {
                const meta = resolvePostSourceLabel(post.postId, realPostIdSet);
                return (
                  <SelectItem key={post.postId} value={post.postId}>
                    {meta.prefix}
                    {formatPostHumanTitle(post.postId, draft.postQueue)}（{post.cleanedUnits.length}{" "}
                    条 · {CACHE_DOMAIN_LABELS[post.cacheDomain]}）
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>

          {activePost && activePostMeta && (
            <>
              <Badge variant={activePostMeta.isReal ? "ok" : "secondary"} className="text-[10px]">
                {activePostMeta.badgeText}
              </Badge>
              <Badge variant="secondary" className="measured text-[11px]">
                {activePost.rawBatches.length} 批 · {activePost.cleanedUnits.length} 条
              </Badge>
            </>
          )}

          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loadingAccountRealPosts}
            title="刷新当前账号真实贴文"
            onClick={() => {
              void refreshAccountRealPosts();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-3.5 ${loadingAccountRealPosts ? "animate-spin" : ""}`}
            />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <AppleSegmented
          layoutId="quality-lab-step-switch"
          ariaLabel="播客质量三步工作流切换"
          value={qualityStep}
          options={QUALITY_STEP_OPTIONS}
          onValueChange={setQualityStep}
        />

        <div className="measured text-xs text-ink-muted">
          已启用语句: <strong className="text-ink">{includedFinalLines.length}</strong> 句
        </div>
      </div>

      {qualityStep === "ingest" && (
        <div className="space-y-4">
          <SampleBatchImporter />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <AppleSegmented
              layoutId="quality-ingest-submode"
              ariaLabel="清洗与跨语种译制核验切换"
              value={ingestMode}
              options={INGEST_VERIFY_OPTIONS}
              onValueChange={setIngestMode}
            />

            <Button type="button" size="sm" onClick={() => setQualityStep("script")}>
              进入脚本编导
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Button>
          </div>

          {ingestMode === "clean" ? (
            <CleaningTab />
          ) : (
            <TranslationTab
              llmVendors={llmVendors}
              activeTranslatorPrompt={activeTranslatorBody}
              onOpenPromptSheet={() => {
                setPromptSheetTarget("translator");
                setPromptSheetOpen(true);
              }}
            />
          )}
        </div>
      )}

      {qualityStep === "script" && (
        <div className="space-y-4">
          <ScriptLineEditor
            llmVendors={llmVendors}
            selectedVendorId={selectedVendorId}
            onSelectedVendorChange={setSelectedVendorId}
            onOpenPromptSheet={() => {
              setPromptSheetTarget("director");
              setPromptSheetOpen(true);
            }}
          />

          <div className="apple-card-surface flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
              <span>当前编导提示词：{activeDirectorVersion?.label ?? "内置默认版本"}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  setPromptSheetTarget("director");
                  setPromptSheetOpen(true);
                }}
              >
                <History aria-hidden="true" className="size-3" />
                提示词版本管理
              </Button>
            </div>

            <Button type="button" size="sm" onClick={() => setQualityStep("tts")}>
              定稿并进入语音合成（{includedFinalLines.length} 句）
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Button>
          </div>

          <Collapsible
            open={evolutionDrawerOpen}
            onOpenChange={setEvolutionDrawerOpen}
            className="apple-card-surface overflow-hidden"
          >
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-ink transition-colors hover:bg-paper-2/70"
              >
                <span>
                  人工评分与提示词对比优化，当前评分{" "}
                  <span className="measured">{draft.scriptHumanScore}/5</span>
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 text-ink-muted transition-transform duration-150 ${
                    evolutionDrawerOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="border-t border-rule p-3">
              <PromptEvolutionPanel
                selectedVendorId={selectedVendorId}
                activeDirectorPromptBody={activeDirectorBody}
                onPromptsUpdated={setPromptsStore}
              />
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}

      {qualityStep === "tts" && (
        <TtsStudioView embedded onBackToScript={() => setQualityStep("script")} />
      )}

      <PromptManagerSheet
        open={promptSheetOpen}
        onOpenChange={setPromptSheetOpen}
        initialTarget={promptSheetTarget}
        promptsStore={promptsStore}
        onPromptsUpdated={setPromptsStore}
        currentPostId={activePost?.postId ?? "pub_espresso_maintenance_01"}
        currentUnits={activePost?.cleanedUnits ?? []}
        currentFinalLines={includedFinalLines}
        currentHumanScore={draft.scriptHumanScore}
      />
    </div>
  );
}
