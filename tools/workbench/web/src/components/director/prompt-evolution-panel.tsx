import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiEvolveDirectorPrompt,
  apiGenerateReadingScript,
  apiMutatePromptsStore,
} from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import { formatVendorHumanName } from "@/lib/ui-labels";
import type {
  GeneratedScriptResponse,
  LlmInferenceParams,
  PromptsStoreResponse,
  ScriptLine,
} from "@/types/workbench";
import { CheckCircle2, GitCompareArrows, RefreshCcw, WandSparkles } from "lucide-react";
import { useEffect, useState } from "react";

const DEFAULT_INFERENCE_PARAMS: LlmInferenceParams = {
  temperature: 0.2,
  top_p: 0.95,
  max_tokens: 2048,
  thinking_mode: "disabled",
  thinking_budget_tokens: 0,
  seed: null,
};

export interface PromptEvolutionPanelProps {
  selectedVendorId: string;
  activeDirectorPromptBody: string;
  onPromptsUpdated: (next: PromptsStoreResponse) => void;
}

export function PromptEvolutionPanel({
  selectedVendorId,
  activeDirectorPromptBody,
  onPromptsUpdated,
}: PromptEvolutionPanelProps) {
  const { draft, updateDraft, activeAccount, activePost, adoptGeneratedScript } = useWorkbench();
  const [candidateDraft, setCandidateDraft] = useState<string>(
    draft.evolutionResult?.candidate_system_prompt ?? "",
  );
  const [abScriptResult, setAbScriptResult] = useState<GeneratedScriptResponse | null>(null);
  const [busyAction, setBusyAction] = useState<"evolve" | "adopt" | "ab" | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (draft.evolutionResult?.candidate_system_prompt) {
      setCandidateDraft(draft.evolutionResult.candidate_system_prompt);
    }
  }, [draft.evolutionResult]);

  const stripIncludedFlag = (lines: typeof draft.editableLines): ScriptLine[] =>
    lines
      .filter((l) => l.included)
      .map(({ included: _inc, ...rest }, idx) => ({
        ...rest,
        line_seq: idx + 1,
      }));

  const handleRunEvolution = async () => {
    if (!draft.generatedScript || draft.editableLines.length === 0) {
      setStatusMsg({ kind: "err", text: "请先生成朗读脚本并完成人工修改评分后再执行对比优化。" });
      return;
    }
    setBusyAction("evolve");
    setStatusMsg(null);
    try {
      const payload: Parameters<typeof apiEvolveDirectorPrompt>[0] = {
        region_code: activeAccount.homeRegion,
        current_system_prompt: activeDirectorPromptBody || "默认编导提示词",
        current_inference_params: DEFAULT_INFERENCE_PARAMS,
        original_lines: draft.generatedScript.lines,
        revised_lines: stripIncludedFlag(draft.editableLines),
        human_score: draft.scriptHumanScore,
        critique_notes: draft.scriptCritiqueNotes,
      };
      if (selectedVendorId !== "AUTO") {
        payload.vendor_id = selectedVendorId;
      }
      const evolved = await apiEvolveDirectorPrompt(payload);
      updateDraft((prev) => ({ ...prev, evolutionResult: evolved }));
      setCandidateDraft(evolved.candidate_system_prompt);
      setStatusMsg({
        kind: "ok",
        text: `对比分析完成（耗时 ${evolved.latency_ms} ms），已生成候选提示词与推荐参数。`,
      });
    } catch (err) {
      setStatusMsg({ kind: "err", text: formatClientError(err, "提示词对比优化请求失败") });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAdoptCandidate = async () => {
    if (!candidateDraft.trim()) {
      return;
    }
    setBusyAction("adopt");
    setStatusMsg(null);
    try {
      const updated = await apiMutatePromptsStore({
        target: "director",
        action: "create",
        label: `对比优化版本 (${new Date().toLocaleTimeString()})`,
        system_prompt_body: candidateDraft,
        change_summary: draft.evolutionResult?.analysis_summary.slice(0, 80) ?? "人工对比优化采纳",
        activate: true,
      });
      onPromptsUpdated(updated);
      const activeLabel =
        updated.director.versions.find((v) => v.version_id === updated.director.active_version_id)
          ?.label ?? "新版本";
      setStatusMsg({
        kind: "ok",
        text: `已采纳并启用候选提示词「${activeLabel}」。`,
      });
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text: err instanceof Error ? err.message : "启用提示词版本失败",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAbRerun = async () => {
    if (!activePost?.sessionId || !candidateDraft.trim()) {
      setStatusMsg({ kind: "err", text: "请先生成当前帖子的朗读脚本，并填写候选提示词。" });
      return;
    }
    setBusyAction("ab");
    setStatusMsg(null);
    try {
      const prefs = activeAccount.iosPrefs;
      const rerunRes = await apiGenerateReadingScript(activePost.sessionId, {
        region_code: activeAccount.homeRegion,
        ...(selectedVendorId !== "AUTO" ? { vendor_id: selectedVendorId } : {}),
        target_lang: prefs.language_prefs.target_lang,
        passthrough_langs: prefs.language_prefs.passthrough_langs,
        per_post_override: prefs.language_prefs.per_post_override,
        director_prefs: prefs.director_prefs,
        system_prompt_override: candidateDraft,
        inference_params_override: draft.evolutionResult?.recommended_inference_params,
      });
      setAbScriptResult(rerunRes);
      setStatusMsg({
        kind: "ok",
        text: `对比重跑完成：候选版本共生成 ${rerunRes.lines.length} 句（耗时 ${rerunRes.latency_ms} ms），可一键载入脚本编辑器。`,
      });
    } catch (err) {
      setStatusMsg({
        kind: "err",
        text: err instanceof Error ? err.message : "对比重跑失败",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const evo = draft.evolutionResult;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <WandSparkles className="size-4 text-primary" />
              人工评分与提示词对比优化
            </CardTitle>
            <CardDescription>
              对比原始生成稿与人工修改稿的差异，自动提炼候选提示词并支持同帖重跑验证。
            </CardDescription>
          </div>
          <Button
            type="button"
            disabled={busyAction !== null || !draft.generatedScript}
            onClick={() => {
              void handleRunEvolution();
            }}
          >
            <GitCompareArrows className="mr-1.5 size-4" />
            {busyAction === "evolve" ? "正在对比分析…" : "对比修改差异并生成候选提示词"}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {statusMsg && (
          <Alert variant={statusMsg.kind === "err" ? "destructive" : "default"}>
            <AlertTitle>{statusMsg.kind === "err" ? "操作提示" : "执行结果"}</AlertTitle>
            <AlertDescription>{statusMsg.text}</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="script-score">朗读脚本人工评分（1 至 5 分）</Label>
            <Input
              id="script-score"
              type="number"
              min={1}
              max={5}
              value={draft.scriptHumanScore}
              onChange={(e) =>
                updateDraft((prev) => ({
                  ...prev,
                  scriptHumanScore: Math.min(5, Math.max(1, Number(e.target.value) || 4)),
                }))
              }
            />
          </div>
          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="script-critique">人工评审修改说明</Label>
            <Textarea
              id="script-critique"
              rows={2}
              value={draft.scriptCritiqueNotes}
              onChange={(e) =>
                updateDraft((prev) => ({ ...prev, scriptCritiqueNotes: e.target.value }))
              }
              placeholder="例如：主持人开场偏长，避坑提醒评论应提前播报，串场词需更简短自然…"
            />
          </div>
        </div>

        {evo && (
          <div className="space-y-3 rounded-md bg-paper-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-ink">修改差异分析总结</div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="cool">分析模型 {formatVendorHumanName(evo.vendor_used)}</Badge>
                <Badge variant="secondary">
                  推荐参数：随机度{" "}
                  <span className="measured">{evo.recommended_inference_params.temperature}</span> ·
                  采样范围{" "}
                  <span className="measured">{evo.recommended_inference_params.top_p}</span>
                </Badge>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-ink-2">{evo.analysis_summary}</p>

            {evo.detected_deltas.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {evo.detected_deltas.map((delta) => (
                  <Badge key={delta} variant="outline" className="text-[11px]">
                    {delta}
                  </Badge>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="evo-candidate">候选提示词正文（可在启用前微调）</Label>
              <Textarea
                id="evo-candidate"
                rows={6}
                value={candidateDraft}
                onChange={(e) => setCandidateDraft(e.target.value)}
                className="text-xs leading-relaxed"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => {
                  void handleAbRerun();
                }}
              >
                <RefreshCcw aria-hidden="true" className="size-3.5" />
                {busyAction === "ab" ? "正在重跑对比…" : "用候选提示词重跑对比"}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => {
                  void handleAdoptCandidate();
                }}
              >
                <CheckCircle2 aria-hidden="true" className="size-3.5" />
                {busyAction === "adopt" ? "正在启用…" : "采纳并设为当前提示词"}
              </Button>
            </div>
          </div>
        )}

        {abScriptResult && draft.generatedScript && (
          <div className="space-y-2.5 border-t border-rule pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink">新旧版本重跑对比结果</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  adoptGeneratedScript(abScriptResult);
                }}
              >
                将候选版脚本载入编辑器
              </Button>
            </div>
            <div className="console-seams text-xs sm:grid-cols-2">
              <div className="bg-paper-2 p-3">
                <div className="font-medium text-ink">原版本脚本</div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-muted">
                  <span>
                    总句数{" "}
                    <span className="measured text-ink">{draft.generatedScript.lines.length}</span>
                  </span>
                  <span>
                    主持人串场{" "}
                    <span className="measured text-ink">
                      {
                        draft.generatedScript.lines.filter(
                          (l) => l.utterance_kind === "HOST_TRANSITION",
                        ).length
                      }
                    </span>
                  </span>
                  <span>
                    耗时{" "}
                    <span className="measured text-ink">{draft.generatedScript.latency_ms} ms</span>
                  </span>
                </div>
              </div>
              <div className="bg-ok-soft p-3">
                <div className="font-medium text-ok">候选提示词版本</div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-2">
                  <span>
                    总句数 <span className="measured text-ink">{abScriptResult.lines.length}</span>
                  </span>
                  <span>
                    主持人串场{" "}
                    <span className="measured text-ink">
                      {
                        abScriptResult.lines.filter((l) => l.utterance_kind === "HOST_TRANSITION")
                          .length
                      }
                    </span>
                  </span>
                  <span>
                    耗时 <span className="measured text-ink">{abScriptResult.latency_ms} ms</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
