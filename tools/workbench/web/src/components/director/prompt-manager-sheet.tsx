import {
  computePromptLineDiff,
  summarizePromptLineDiff,
} from "@/components/director/prompt-manager-helpers";
import {
  PROMPT_TARGET_LABELS,
  PromptBenchmarkSidebar,
  PromptDiffComparisonPane,
  type PromptTargetKind,
  PromptVersionTimelineSidebar,
} from "@/components/director/prompt-manager-panels";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  WorkbenchApiError,
  apiDeletePromptBenchmark,
  apiDeletePromptVersion,
  apiMutatePromptsStore,
  apiSavePromptBenchmark,
} from "@/lib/api-client";
import { PROMPT_SOURCE_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type {
  CanonicalUnit,
  PromptDomainState,
  PromptVersionEntry,
  PromptsStoreResponse,
  ScriptLine,
} from "@/types/workbench";
import {
  ArrowLeft,
  History,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

export interface PromptManagerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTarget?: PromptTargetKind;
  promptsStore: PromptsStoreResponse | null;
  onPromptsUpdated: (next: PromptsStoreResponse) => void;
  currentPostId: string;
  currentUnits: readonly CanonicalUnit[];
  currentFinalLines: readonly ScriptLine[];
  currentHumanScore: number;
}

type CenterEditorMode = "diff" | "edit";

const CENTER_MODE_OPTIONS: ReadonlyArray<{ value: CenterEditorMode; label: string }> = [
  { value: "diff", label: "Diff 对照" },
  { value: "edit", label: "专注编辑" },
];

function PromptManagerHeader(props: { onClose: () => void }) {
  return (
    <header className="shrink-0 border-b border-rule bg-surface/95 backdrop-blur-md">
      <div className="flex items-center justify-between gap-4 px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={props.onClose}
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
              左侧切换历史版本时间线，中间编辑正文并实时对照行级差异，右侧管理高分标杆样本。
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭提示词版本管理"
          onClick={props.onClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </header>
  );
}

function PromptEditorToolbar(props: {
  selectedVersion: PromptVersionEntry | undefined;
  isSelectedActive: boolean;
  canDeleteSelectedVersion: boolean;
  draftLength: number;
  diffChangedCount: number;
  diffAddedCount: number;
  diffRemovedCount: number;
  centerMode: CenterEditorMode;
  showBenchmarkPane: boolean;
  benchmarkCount: number;
  busy: boolean;
  onCenterModeChange: (mode: CenterEditorMode) => void;
  onToggleBenchmarkPane: () => void;
  onActivateRollback: () => void;
  onDeleteSelectedVersion: () => void;
}) {
  const sourceText = props.selectedVersion
    ? (PROMPT_SOURCE_LABELS[props.selectedVersion.source] ?? props.selectedVersion.source)
    : "未选择版本";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-rule bg-surface/75 px-4 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="truncate text-xs font-semibold text-ink">
          {props.selectedVersion?.label ?? "当前草稿"}
        </span>
        <Badge variant={props.isSelectedActive ? "ok" : "outline"} className="text-[10px]">
          {props.isSelectedActive ? "生效中" : sourceText}
        </Badge>
        <Badge variant="outline" className="measured text-[10px]">
          {props.draftLength} 字
        </Badge>
        <Badge variant={props.diffChangedCount > 0 ? "warn" : "ok"} className="text-[10px]">
          {props.diffChangedCount > 0
            ? `+${props.diffAddedCount} / -${props.diffRemovedCount}`
            : "与参照一致"}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <AppleSegmented
          layoutId="prompt-manager-center-mode"
          ariaLabel="切换编辑与对照模式"
          value={props.centerMode}
          options={CENTER_MODE_OPTIONS}
          onValueChange={props.onCenterModeChange}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.busy || !props.selectedVersion || props.isSelectedActive}
          onClick={props.onActivateRollback}
        >
          <RotateCcw aria-hidden="true" className="mr-1 size-3" />
          切换启用
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.busy || !props.canDeleteSelectedVersion}
          title={
            props.canDeleteSelectedVersion
              ? "删除所选提示词版本"
              : "当前启用版本与系统默认版本不可删除"
          }
          onClick={props.onDeleteSelectedVersion}
        >
          <Trash2 aria-hidden="true" className="mr-1 size-3" />
          删除所选版本
        </Button>
        <Button
          type="button"
          variant={props.showBenchmarkPane ? "secondary" : "outline"}
          size="xs"
          onClick={props.onToggleBenchmarkPane}
        >
          {props.showBenchmarkPane ? (
            <PanelRightClose aria-hidden="true" className="mr-1 size-3" />
          ) : (
            <PanelRightOpen aria-hidden="true" className="mr-1 size-3" />
          )}
          标杆对照（{props.benchmarkCount}）
        </Button>
      </div>
    </div>
  );
}

function PromptProtocolSuffixSection(props: { readonlyText: string }) {
  if (!props.readonlyText) {
    return null;
  }
  return (
    <details className="rounded-lg border border-rule bg-paper-2/50 px-3.5 py-2.5">
      <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-muted select-none">
        <Lock aria-hidden="true" className="size-3 shrink-0" />
        <span>固定输出格式规则（只读，由服务端统一追加，不可编辑）</span>
      </summary>
      <div className="mt-2.5">
        <Textarea
          readOnly
          rows={4}
          value={props.readonlyText}
          aria-label="固定输出格式规则（只读）"
          className="bg-paper-3 font-mono text-[11px] text-ink-muted"
        />
      </div>
    </details>
  );
}

function PromptPublishBar(props: {
  newLabel: string;
  changeSummary: string;
  busy: boolean;
  canPublish: boolean;
  onNewLabelChange: (val: string) => void;
  onChangeSummaryChange: (val: string) => void;
  onCreateNewVersion: () => void;
}) {
  return (
    <div className="shrink-0 border-t border-rule bg-surface/90 px-4 py-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <Input
          value={props.newLabel}
          onChange={(e) => props.onNewLabelChange(e.target.value)}
          placeholder="新版本名称"
          aria-label="新版本名称"
          className="text-xs"
        />
        <Input
          value={props.changeSummary}
          onChange={(e) => props.onChangeSummaryChange(e.target.value)}
          placeholder="本次修改说明"
          aria-label="本次修改说明"
          className="text-xs"
        />
        <Button
          type="button"
          size="sm"
          disabled={props.busy || !props.canPublish}
          onClick={props.onCreateNewVersion}
        >
          <Save aria-hidden="true" className="mr-1.5 size-3.5" />
          保存并启用新版本
        </Button>
      </div>
    </div>
  );
}

function PromptEditorCenterPane(props: {
  domainState: PromptDomainState | null;
  selectedVersionId: string;
  baselineVersionId: string;
  bodyDraft: string;
  centerMode: CenterEditorMode;
  showBenchmarkPane: boolean;
  benchmarkCount: number;
  newLabel: string;
  changeSummary: string;
  busy: boolean;
  onBodyDraftChange: (val: string) => void;
  onSelectBaselineVersion: (versionId: string) => void;
  onCenterModeChange: (mode: CenterEditorMode) => void;
  onToggleBenchmarkPane: () => void;
  onNewLabelChange: (val: string) => void;
  onChangeSummaryChange: (val: string) => void;
  onActivateRollback: () => void;
  onDeleteSelectedVersion: () => void;
  onCreateNewVersion: () => void;
}) {
  const versions = props.domainState?.versions ?? [];
  const selectedVersion = versions.find((v) => v.version_id === props.selectedVersionId);
  const isSelectedActive = Boolean(
    props.selectedVersionId && props.selectedVersionId === props.domainState?.active_version_id,
  );
  const canDeleteSelectedVersion = Boolean(
    props.selectedVersionId && !isSelectedActive && selectedVersion?.source !== "seed",
  );
  const baselineVer =
    versions.find((v) => v.version_id === props.baselineVersionId) ?? versions[0] ?? null;

  const diffSummary = useMemo(() => {
    const items = computePromptLineDiff(baselineVer?.system_prompt_body ?? "", props.bodyDraft);
    return summarizePromptLineDiff(items);
  }, [baselineVer?.system_prompt_body, props.bodyDraft]);

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-paper">
      <PromptEditorToolbar
        selectedVersion={selectedVersion}
        isSelectedActive={isSelectedActive}
        canDeleteSelectedVersion={canDeleteSelectedVersion}
        draftLength={props.bodyDraft.length}
        diffChangedCount={diffSummary.changed}
        diffAddedCount={diffSummary.added}
        diffRemovedCount={diffSummary.removed}
        centerMode={props.centerMode}
        showBenchmarkPane={props.showBenchmarkPane}
        benchmarkCount={props.benchmarkCount}
        busy={props.busy}
        onCenterModeChange={props.onCenterModeChange}
        onToggleBenchmarkPane={props.onToggleBenchmarkPane}
        onActivateRollback={props.onActivateRollback}
        onDeleteSelectedVersion={props.onDeleteSelectedVersion}
      />

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
        <div
          className={
            props.centerMode === "diff"
              ? "grid min-h-0 gap-4 xl:grid-cols-2"
              : "flex min-h-0 flex-col gap-3"
          }
        >
          <div className="flex min-w-0 flex-col space-y-1.5">
            <Label htmlFor="sp-body" className="text-xs font-semibold text-ink">
              提示词正文（实时草稿）
            </Label>
            <Textarea
              id="sp-body"
              rows={props.centerMode === "diff" ? 18 : 20}
              value={props.bodyDraft}
              onChange={(e) => props.onBodyDraftChange(e.target.value)}
              className="min-h-[340px] flex-1 font-mono text-xs leading-relaxed"
              placeholder="输入编导选片或跨语种译制提示词正文…"
            />
          </div>

          {props.centerMode === "diff" && (
            <PromptDiffComparisonPane
              domainState={props.domainState}
              baselineVersionId={baselineVer?.version_id ?? ""}
              draftBody={props.bodyDraft}
              onSelectBaselineVersion={props.onSelectBaselineVersion}
            />
          )}
        </div>

        <PromptProtocolSuffixSection
          readonlyText={props.domainState?.protocol_suffix_readonly ?? ""}
        />
      </div>

      <PromptPublishBar
        newLabel={props.newLabel}
        changeSummary={props.changeSummary}
        busy={props.busy}
        canPublish={Boolean(props.bodyDraft.trim())}
        onNewLabelChange={props.onNewLabelChange}
        onChangeSummaryChange={props.onChangeSummaryChange}
        onCreateNewVersion={props.onCreateNewVersion}
      />
    </main>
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
  const [target, setTarget] = useState<PromptTargetKind>(initialTarget);
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [baselineVersionId, setBaselineVersionId] = useState("");
  const [selectedBenchmarkId, setSelectedBenchmarkId] = useState("");
  const [centerMode, setCenterMode] = useState<CenterEditorMode>("diff");
  const [showBenchmarkPane, setShowBenchmarkPane] = useState(true);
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
  const benchmarkCases = promptsStore?.benchmark_cases ?? [];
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
    setBaselineVersionId(activeId);
    const activeVer = domainState.versions.find((v) => v.version_id === activeId);
    if (activeVer) {
      setBodyDraft(activeVer.system_prompt_body);
    }
  }, [domainState]);

  useEffect(() => {
    if (benchmarkCases.length === 0) {
      setSelectedBenchmarkId("");
      return;
    }
    const exists = benchmarkCases.some((c) => c.case_id === selectedBenchmarkId);
    if (!exists) {
      setSelectedBenchmarkId(benchmarkCases[0].case_id);
    }
  }, [benchmarkCases, selectedBenchmarkId]);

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
      <PromptManagerHeader onClose={() => onOpenChange(false)} />

      {msg && (
        <div className="shrink-0 border-b border-rule bg-paper-2/60 px-5 py-2.5">
          <Alert variant={msg.kind === "err" ? "destructive" : "default"}>
            <AlertTitle>{msg.kind === "err" ? "操作失败" : "操作已生效"}</AlertTitle>
            <AlertDescription>{msg.text}</AlertDescription>
          </Alert>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <PromptVersionTimelineSidebar
          target={target}
          versions={domainState?.versions ?? []}
          activeVersionId={domainState?.active_version_id ?? ""}
          selectedVersionId={selectedVersionId}
          onChangeTarget={(nextTarget) => {
            setTarget(nextTarget);
            setMsg(null);
          }}
          onSelectVersion={handleSelectVersion}
        />

        <PromptEditorCenterPane
          domainState={domainState}
          selectedVersionId={selectedVersionId}
          baselineVersionId={baselineVersionId}
          bodyDraft={bodyDraft}
          centerMode={centerMode}
          showBenchmarkPane={showBenchmarkPane}
          benchmarkCount={benchmarkCases.length}
          newLabel={newLabel}
          changeSummary={changeSummary}
          busy={busy}
          onBodyDraftChange={setBodyDraft}
          onSelectBaselineVersion={setBaselineVersionId}
          onCenterModeChange={setCenterMode}
          onToggleBenchmarkPane={() => setShowBenchmarkPane((prev) => !prev)}
          onNewLabelChange={setNewLabel}
          onChangeSummaryChange={setChangeSummary}
          onActivateRollback={() => {
            void handleActivateRollback();
          }}
          onDeleteSelectedVersion={() => {
            void handleDeleteSelectedVersion();
          }}
          onCreateNewVersion={() => {
            void handleCreateNewVersion();
          }}
        />

        {showBenchmarkPane && (
          <PromptBenchmarkSidebar
            cases={benchmarkCases}
            selectedCaseId={selectedBenchmarkId}
            benchmarkTitle={benchmarkTitle}
            busy={busy}
            onSelectCase={setSelectedBenchmarkId}
            onBenchmarkTitleChange={setBenchmarkTitle}
            onSaveBenchmark={() => {
              void handleSaveBenchmark();
            }}
            onDeleteBenchmark={(caseId, title) => {
              void handleDeleteBenchmark(caseId, title);
            }}
          />
        )}
      </div>
    </dialog>,
    document.body,
  );
}
