import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Textarea } from "@/components/ui/textarea";
import {
  WorkbenchApiError,
  apiDeletePromptBenchmark,
  apiDeletePromptVersion,
  apiMutatePromptsStore,
  apiSavePromptBenchmark,
} from "@/lib/api-client";
import { PROMPT_SOURCE_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type { CanonicalUnit, PromptsStoreResponse, ScriptLine } from "@/types/workbench";
import { ArrowLeft, BookmarkPlus, History, Lock, RotateCcw, Save, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export interface PromptManagerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTarget?: "director" | "translator";
  promptsStore: PromptsStoreResponse | null;
  onPromptsUpdated: (next: PromptsStoreResponse) => void;
  currentPostId: string;
  currentUnits: readonly CanonicalUnit[];
  currentFinalLines: readonly ScriptLine[];
  currentHumanScore: number;
}

const PROMPT_TARGET_LABELS: Readonly<Record<"director" | "translator", string>> = {
  director: "编导选片与串场",
  translator: "跨语种译制",
};

function BenchmarkCasesCard({
  cases,
  benchmarkTitle,
  busy,
  onBenchmarkTitleChange,
  onSaveBenchmark,
  onDeleteBenchmark,
}: {
  cases: PromptsStoreResponse["benchmark_cases"];
  benchmarkTitle: string;
  busy: boolean;
  onBenchmarkTitleChange: (val: string) => void;
  onSaveBenchmark: () => void;
  onDeleteBenchmark: (caseId: string, title: string) => void;
}) {
  return (
    <section className="apple-card-surface min-w-0 space-y-3.5 p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-ink">高分标杆样本集（{cases.length}）</h3>
      </div>
      <div className="flex gap-2">
        <Input
          value={benchmarkTitle}
          onChange={(e) => onBenchmarkTitleChange(e.target.value)}
          placeholder="标杆样本名称"
          className="flex-1 text-xs"
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={onSaveBenchmark}
        >
          <BookmarkPlus className="mr-1.5 size-3.5" />
          保存当前脚本为标杆
        </Button>
      </div>

      {cases.length === 0 ? (
        <div className="rounded-[8px] bg-paper-2 py-8 text-center text-xs text-ink-muted">
          暂未保存高分标杆样本
        </div>
      ) : (
        <div className="space-y-2">
          {cases.map((b) => (
            <div
              key={b.case_id}
              className="flex items-center justify-between gap-2 rounded-[8px] border border-rule bg-surface px-3 py-2.5 text-xs"
            >
              <div className="min-w-0">
                <div className="truncate font-medium text-ink">{b.title}</div>
                <div className="mt-0.5 text-[11px] text-ink-muted">
                  {formatPostHumanTitle(b.post_id)} · {b.reference_script.length} 句
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge variant="outline">评分 {b.human_score}/5</Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={busy}
                  aria-label={`删除标杆 ${b.title}`}
                  title="删除标杆"
                  className="text-ink-muted hover:text-destructive"
                  onClick={() => onDeleteBenchmark(b.case_id, b.title)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function PromptManagerSheet({
  open,
  onOpenChange,
  initialTarget = "director",
  promptsStore,
  onPromptsUpdated,
  currentPostId,
  currentUnits,
  currentFinalLines,
  currentHumanScore,
}: PromptManagerSheetProps) {
  const [target, setTarget] = useState<"director" | "translator">(initialTarget);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [newLabel, setNewLabel] = useState("人工调优版本");
  const [bodyDraft, setBodyDraft] = useState("");
  const [changeSummary, setChangeSummary] = useState("");
  const [benchmarkTitle, setBenchmarkTitle] = useState("标杆朗读脚本样本");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setTarget(initialTarget);
  }, [initialTarget]);

  const domainState = promptsStore ? promptsStore[target] : null;
  const activeVersionLabel =
    domainState?.versions.find((v) => v.version_id === domainState.active_version_id)?.label ??
    "默认版本";
  const selectedVersionRecord = domainState?.versions.find(
    (v) => v.version_id === selectedVersionId,
  );
  const canDeleteSelectedVersion = Boolean(
    selectedVersionId &&
      domainState &&
      selectedVersionId !== domainState.active_version_id &&
      selectedVersionRecord?.source !== "seed",
  );

  useEffect(() => {
    if (!domainState) {
      return;
    }
    const activeId = domainState.active_version_id;
    setSelectedVersionId(activeId);
    const activeVer = domainState.versions.find((v) => v.version_id === activeId);
    if (activeVer) {
      setBodyDraft(activeVer.system_prompt_body);
    }
  }, [domainState]);

  const handleSelectVersion = (verId: string) => {
    setSelectedVersionId(verId);
    const ver = domainState?.versions.find((v) => v.version_id === verId);
    if (ver) {
      setBodyDraft(ver.system_prompt_body);
    }
  };

  const handleActivateRollback = async () => {
    if (!selectedVersionId) {
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const updated = await apiMutatePromptsStore({
        target,
        action: "activate",
        version_id: selectedVersionId,
      });
      onPromptsUpdated(updated);
      const switchedLabel =
        updated[target].versions.find((v) => v.version_id === selectedVersionId)?.label ??
        selectedVersionId;
      setMsg({
        kind: "ok",
        text: `已将「${PROMPT_TARGET_LABELS[target]}」启用版本切换至「${switchedLabel}」。`,
      });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof WorkbenchApiError ? err.message : "切换版本失败",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNewVersion = async () => {
    if (!bodyDraft.trim()) {
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const updated = await apiMutatePromptsStore({
        target,
        action: "create",
        label: newLabel.trim() || "人工保存版本",
        system_prompt_body: bodyDraft,
        change_summary: changeSummary.trim() || "工作台人工保存",
        activate: true,
      });
      onPromptsUpdated(updated);
      setMsg({
        kind: "ok",
        text: `已保存并启用「${PROMPT_TARGET_LABELS[target]}」新提示词版本。`,
      });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof WorkbenchApiError ? err.message : "创建提示词版本失败",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveBenchmark = async () => {
    if (currentFinalLines.length === 0) {
      setMsg({ kind: "err", text: "当前尚无已生成的朗读脚本，请先生成脚本后再存为标杆样本。" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const postTitle = formatPostHumanTitle(currentPostId);
      const updated = await apiSavePromptBenchmark({
        title: benchmarkTitle.trim() || `标杆样本 · ${postTitle}`,
        post_id: currentPostId,
        units: [...currentUnits],
        reference_script: [...currentFinalLines],
        human_score: currentHumanScore,
        notes: "高分朗读脚本回归标杆",
      });
      onPromptsUpdated(updated);
      setMsg({ kind: "ok", text: "已将当前朗读脚本存入高分标杆样本集。" });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof WorkbenchApiError ? err.message : "保存标杆样本失败",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSelectedVersion = async () => {
    if (!canDeleteSelectedVersion || !selectedVersionId) {
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const removedLabel = selectedVersionRecord?.label ?? selectedVersionId;
      const updated = await apiDeletePromptVersion(target, selectedVersionId);
      onPromptsUpdated(updated);
      setMsg({
        kind: "ok",
        text: `已删除「${PROMPT_TARGET_LABELS[target]}」历史版本「${removedLabel}」。`,
      });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof WorkbenchApiError ? err.message : "删除提示词版本失败",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBenchmark = async (caseId: string, title: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const updated = await apiDeletePromptBenchmark(caseId);
      onPromptsUpdated(updated);
      setMsg({ kind: "ok", text: `已删除标杆样本「${title}」。` });
    } catch (err) {
      setMsg({
        kind: "err",
        text: err instanceof WorkbenchApiError ? err.message : "删除标杆样本失败",
      });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  if (!open) {
    return null;
  }

  return createPortal(
    <dialog
      open
      aria-modal="true"
      aria-label="提示词版本与标杆样本管理"
      className="fixed inset-0 z-40 m-0 flex h-full max-h-none w-full max-w-none flex-col border-0 bg-paper p-0 text-ink"
    >
      <header className="shrink-0 border-b border-rule bg-surface/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-6 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => onOpenChange(false)}
            >
              <ArrowLeft aria-hidden="true" className="mr-1.5 size-3.5" />
              返回播客质量与声学调优
            </Button>
            <div className="h-5 w-px shrink-0 bg-rule" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 truncate text-base font-medium tracking-tight text-ink">
                <History aria-hidden="true" className="size-4 shrink-0 text-primary" />
                提示词版本与标杆样本管理
              </h2>
              <p className="truncate text-xs text-ink-muted">
                管理编导与译制提示词的历史版本、随时切换回滚，或将高分朗读脚本存为回归标杆样本。
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="关闭提示词版本管理"
            onClick={() => onOpenChange(false)}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1440px] space-y-5 px-6 py-6">
          {msg && (
            <Alert variant={msg.kind === "err" ? "destructive" : "default"}>
              <AlertTitle>{msg.kind === "err" ? "操作提示" : "版本已更新"}</AlertTitle>
              <AlertDescription>{msg.text}</AlertDescription>
            </Alert>
          )}

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <section className="apple-card-surface min-w-0 space-y-4 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>适用环节</Label>
                  <Select
                    value={target}
                    onValueChange={(v) => setTarget(v as "director" | "translator")}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="director">编导选片与串场</SelectItem>
                      <SelectItem value="translator">跨语种译制</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label>历史版本（当前启用：{activeVersionLabel}）</Label>
                  <div className="flex flex-wrap gap-2">
                    <Select value={selectedVersionId} onValueChange={handleSelectVersion}>
                      <SelectTrigger className="min-w-[160px] flex-1">
                        <SelectValue placeholder="选择历史版本" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {(domainState?.versions ?? []).map((v) => (
                          <SelectItem key={v.version_id} value={v.version_id}>
                            [{PROMPT_SOURCE_LABELS[v.source] ?? v.source}] {v.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy || !selectedVersionId}
                      onClick={() => {
                        void handleActivateRollback();
                      }}
                    >
                      <RotateCcw className="mr-1 size-3.5" />
                      切换启用
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy || !canDeleteSelectedVersion}
                      title={
                        canDeleteSelectedVersion
                          ? "删除所选提示词版本"
                          : "当前启用版本与系统默认版本不可删除"
                      }
                      onClick={() => {
                        void handleDeleteSelectedVersion();
                      }}
                    >
                      <Trash2 className="mr-1 size-3.5" />
                      删除所选版本
                    </Button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sp-body">提示词正文</Label>
                <Textarea
                  id="sp-body"
                  rows={14}
                  value={bodyDraft}
                  onChange={(e) => setBodyDraft(e.target.value)}
                  className="text-xs leading-relaxed"
                  placeholder="输入编导选片或跨语种译制提示词正文…"
                />
              </div>

              {domainState?.protocol_suffix_readonly && (
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-1.5 text-xs text-ink-muted">
                    <Lock aria-hidden="true" className="size-3" />
                    固定输出格式规则（只读）
                  </Label>
                  <Textarea
                    readOnly
                    rows={4}
                    value={domainState.protocol_suffix_readonly}
                    className="bg-paper-3 font-mono text-[11px] text-ink-muted"
                  />
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-3">
                <Input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="新版本名称"
                  className="text-xs"
                />
                <Input
                  value={changeSummary}
                  onChange={(e) => setChangeSummary(e.target.value)}
                  placeholder="本次修改说明"
                  className="text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !bodyDraft.trim()}
                  onClick={() => {
                    void handleCreateNewVersion();
                  }}
                >
                  <Save className="mr-1.5 size-3.5" />
                  保存并启用新版本
                </Button>
              </div>
            </section>

            <BenchmarkCasesCard
              cases={promptsStore?.benchmark_cases ?? []}
              benchmarkTitle={benchmarkTitle}
              busy={busy}
              onBenchmarkTitleChange={setBenchmarkTitle}
              onSaveBenchmark={() => {
                void handleSaveBenchmark();
              }}
              onDeleteBenchmark={(caseId, title) => {
                void handleDeleteBenchmark(caseId, title);
              }}
            />
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
