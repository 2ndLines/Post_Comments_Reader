import { CleaningTab } from "@/components/director/cleaning-tab";
import { PromptEvolutionPanel } from "@/components/director/prompt-evolution-panel";
import { PromptManagerSheet } from "@/components/director/prompt-manager-sheet";
import { SampleBatchImporter } from "@/components/director/sample-batch-importer";
import { ScriptLineEditor } from "@/components/director/script-line-editor";
import { TranslationTab } from "@/components/director/translation-tab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkbench } from "@/context/workbench-context";
import { apiFetchPromptsStore, apiListLlmVendors } from "@/lib/api-client";
import type { LlmVendorInstance, PromptsStoreResponse, ScriptLine } from "@/types/workbench";
import { useCallback, useEffect, useState } from "react";

export function DirectorStudioView() {
  const { draft, activePost } = useWorkbench();
  const [llmVendors, setLlmVendors] = useState<LlmVendorInstance[]>([]);
  const [promptsStore, setPromptsStore] = useState<PromptsStoreResponse | null>(null);
  const [selectedVendorId, setSelectedVendorId] = useState<string>("AUTO");
  const [promptSheetOpen, setPromptSheetOpen] = useState(false);
  const [promptSheetTarget, setPromptSheetTarget] = useState<"director" | "translator">("director");

  const loadDirectorDeps = useCallback(async () => {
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
    void loadDirectorDeps();
  }, [loadDirectorDeps]);

  const activeDirectorBody =
    promptsStore?.director.versions.find(
      (v) => v.version_id === promptsStore.director.active_version_id,
    )?.system_prompt_body ?? "";

  const activeTranslatorBody =
    promptsStore?.translator.versions.find(
      (v) => v.version_id === promptsStore.translator.active_version_id,
    )?.system_prompt_body ?? "";

  const includedFinalLines: ScriptLine[] = draft.editableLines
    .filter((l) => l.included)
    .map(({ included: _inc, ...rest }, i) => ({
      ...rest,
      line_seq: i + 1,
    }));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-medium tracking-tight text-ink">
          帖子清洗、跨语种译制与朗读脚本编导
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-ink-muted">
          按批次导入帖子与评论，核验正文清洗结果、跨语种口语译文、朗读脚本与提示词对比优化效果。
        </p>
      </div>

      <SampleBatchImporter />

      <Tabs defaultValue="script" className="space-y-4">
        <TabsList>
          <TabsTrigger value="clean">1. 正文清洗核验</TabsTrigger>
          <TabsTrigger value="translate">2. 跨语种译制校订</TabsTrigger>
          <TabsTrigger value="script">3. 朗读脚本编导与优化</TabsTrigger>
        </TabsList>

        <TabsContent value="clean">
          <CleaningTab />
        </TabsContent>

        <TabsContent value="translate">
          <TranslationTab
            llmVendors={llmVendors}
            activeTranslatorPrompt={activeTranslatorBody}
            onOpenPromptSheet={() => {
              setPromptSheetTarget("translator");
              setPromptSheetOpen(true);
            }}
          />
        </TabsContent>

        <TabsContent value="script" className="space-y-4">
          <ScriptLineEditor
            llmVendors={llmVendors}
            selectedVendorId={selectedVendorId}
            onSelectedVendorChange={setSelectedVendorId}
            onOpenPromptSheet={() => {
              setPromptSheetTarget("director");
              setPromptSheetOpen(true);
            }}
          />
          <PromptEvolutionPanel
            selectedVendorId={selectedVendorId}
            activeDirectorPromptBody={activeDirectorBody}
            onPromptsUpdated={setPromptsStore}
          />
        </TabsContent>
      </Tabs>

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
