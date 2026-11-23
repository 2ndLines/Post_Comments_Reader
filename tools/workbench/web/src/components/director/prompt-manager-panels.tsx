import {
  computePromptLineDiff,
  formatPromptVersionTime,
  summarizePromptLineDiff,
} from "@/components/director/prompt-manager-helpers";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PROMPT_SOURCE_LABELS, formatPostHumanTitle } from "@/lib/ui-labels";
import type { BenchmarkCaseEntry, PromptDomainState, PromptVersionEntry } from "@/types/workbench";
import { BookmarkPlus, Check, GitCompare, Trash2 } from "lucide-react";
import { useMemo } from "react";

export type PromptTargetKind = "director" | "translator";

export const PROMPT_TARGET_LABELS: Readonly<Record<PromptTargetKind, string>> = {
  director: "编导选片与串场",
  translator: "跨语种译制",
};

const TARGET_OPTIONS: ReadonlyArray<{ value: PromptTargetKind; label: string }> = [
  { value: "director", label: "编导选片" },
  { value: "translator", label: "跨语种译制" },
];

export function PromptVersionTimelineSidebar(props: {
  target: PromptTargetKind;
  versions: readonly PromptVersionEntry[];
  activeVersionId: string;
  selectedVersionId: string;
  onChangeTarget: (nextTarget: PromptTargetKind) => void;
  onSelectVersion: (versionId: string) => void;
}) {
  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-rule bg-paper-2/45 lg:w-[260px] lg:border-r lg:border-b-0">
      <div className="border-b border-rule p-3">
        <AppleSegmented
          layoutId="prompt-manager-target-switch"
          ariaLabel="切换提示词适用环节"
          value={props.target}
          options={TARGET_OPTIONS}
          onValueChange={props.onChangeTarget}
        />
      </div>

      <div className="flex items-center justify-between px-3.5 py-2 text-[11px] font-semibold text-ink-muted">
        <span>版本时间线（{props.versions.length}）</span>
        <span>{PROMPT_TARGET_LABELS[props.target]}</span>
      </div>

      {props.versions.length === 0 ? (
        <div className="px-3.5 py-8 text-center text-xs text-ink-muted">当前环节暂无历史版本</div>
      ) : (
        <div className="max-h-[260px] flex-1 space-y-1 overflow-y-auto px-2 pb-3 lg:max-h-none">
          {props.versions.map((ver) => {
            const isActive = ver.version_id === props.activeVersionId;
            const isSelected = ver.version_id === props.selectedVersionId;
            return (
              <button
                key={ver.version_id}
                type="button"
                onClick={() => props.onSelectVersion(ver.version_id)}
                className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  isSelected
                    ? "border-primary/40 bg-signal-soft/75"
                    : "border-transparent hover:bg-paper-2"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="truncate text-xs font-medium text-ink">{ver.label}</span>
                  {isActive && (
                    <Badge variant="ok" className="shrink-0 text-[10px]">
                      <Check aria-hidden="true" className="mr-0.5 size-2.5" />
                      生效中
                    </Badge>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-ink-muted">
                  <span>{PROMPT_SOURCE_LABELS[ver.source] ?? ver.source}</span>
                  <span className="measured">{formatPromptVersionTime(ver.created_at_ms)}</span>
                </div>
                {ver.change_summary && (
                  <p className="mt-1 truncate text-[11px] text-ink-2">{ver.change_summary}</p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
}

export function PromptDiffComparisonPane(props: {
  domainState: PromptDomainState | null;
  baselineVersionId: string;
  draftBody: string;
  onSelectBaselineVersion: (versionId: string) => void;
}) {
  const versions = props.domainState?.versions ?? [];
  const baselineVer =
    versions.find((v) => v.version_id === props.baselineVersionId) ?? versions[0] ?? null;
  const diffItems = useMemo(
    () => computePromptLineDiff(baselineVer?.system_prompt_body ?? "", props.draftBody),
    [baselineVer?.system_prompt_body, props.draftBody],
  );
  const summary = useMemo(() => summarizePromptLineDiff(diffItems), [diffItems]);

  return (
    <section
      aria-label="提示词版本行级 Diff 对照"
      className="flex min-w-0 flex-col rounded-xl border border-rule bg-paper-2/40"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
          <GitCompare aria-hidden="true" className="size-3.5 text-cool" />
          <span>对比参照版本</span>
        </div>
        <Badge variant={summary.changed > 0 ? "warn" : "ok"} className="text-[10px]">
          {summary.changed > 0 ? `+${summary.added} / -${summary.removed}` : "与参照一致"}
        </Badge>
      </div>

      <div className="border-b border-rule px-3.5 py-2">
        <Select value={baselineVer?.version_id ?? ""} onValueChange={props.onSelectBaselineVersion}>
          <SelectTrigger size="sm" className="w-full text-xs" aria-label="选择对照基准版本">
            <SelectValue placeholder="选择对照版本" />
          </SelectTrigger>
          <SelectContent position="popper">
            {versions.map((v) => (
              <SelectItem key={v.version_id} value={v.version_id}>
                {v.version_id === props.domainState?.active_version_id ? "[当前生效] " : ""}
                {v.label}（{PROMPT_SOURCE_LABELS[v.source] ?? v.source}）
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="max-h-[360px] flex-1 space-y-0.5 overflow-y-auto p-3 font-mono text-xs leading-relaxed">
        {diffItems.map((item, idx) => (
          <div
            key={`${item.kind}-${idx}`}
            className={`rounded px-2 py-0.5 whitespace-pre-wrap break-words ${
              item.kind === "added"
                ? "bg-ok-soft/65 text-ok"
                : item.kind === "removed"
                  ? "bg-bad-soft/65 text-bad line-through"
                  : "text-ink-2"
            }`}
          >
            <span className="mr-2 select-none opacity-65">
              {item.kind === "added" ? "+" : item.kind === "removed" ? "-" : " "}
            </span>
            {item.text || " "}
          </div>
        ))}
      </div>
    </section>
  );
}

export function PromptBenchmarkSidebar(props: {
  cases: readonly BenchmarkCaseEntry[];
  selectedCaseId: string;
  benchmarkTitle: string;
  busy: boolean;
  onSelectCase: (caseId: string) => void;
  onBenchmarkTitleChange: (val: string) => void;
  onSaveBenchmark: () => void;
  onDeleteBenchmark: (caseId: string, title: string) => void;
}) {
  const activeBenchmark =
    props.cases.find((c) => c.case_id === props.selectedCaseId) ?? props.cases[0] ?? null;

  return (
    <aside className="flex w-full shrink-0 flex-col border-t border-rule bg-paper-2/35 lg:w-[328px] lg:border-t-0 lg:border-l">
      <div className="space-y-2 border-b border-rule p-3.5">
        <div className="flex items-center justify-between text-xs font-semibold text-ink">
          <span>高分标杆样本库（{props.cases.length}）</span>
        </div>
        <div className="flex gap-1.5">
          <Input
            value={props.benchmarkTitle}
            onChange={(e) => props.onBenchmarkTitleChange(e.target.value)}
            placeholder="标杆样本名称"
            aria-label="标杆样本名称"
            className="h-7 flex-1 text-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={props.busy}
            onClick={props.onSaveBenchmark}
          >
            <BookmarkPlus aria-hidden="true" className="mr-1 size-3" />
            保存当前脚本
          </Button>
        </div>
      </div>

      {props.cases.length === 0 ? (
        <div className="px-4 py-10 text-center text-xs text-ink-muted">
          暂未保存高分标杆样本，生成高分脚本后可归档至此作为对照基准。
        </div>
      ) : (
        <>
          <div className="max-h-[190px] space-y-1 overflow-y-auto border-b border-rule p-2">
            {props.cases.map((bm) => {
              const selected = activeBenchmark?.case_id === bm.case_id;
              return (
                <div
                  key={bm.case_id}
                  className={`flex items-center justify-between gap-1.5 rounded-md px-2.5 py-2 text-xs transition-colors ${
                    selected ? "bg-signal-soft/75 text-ink" : "hover:bg-paper-2"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => props.onSelectCase(bm.case_id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate font-medium">{bm.title}</div>
                    <div className="measured mt-0.5 text-[10px] text-ink-muted">
                      {formatPostHumanTitle(bm.post_id)} · {bm.human_score}/5 分 ·{" "}
                      {bm.reference_script.length} 句
                    </div>
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={props.busy}
                    aria-label={`删除标杆 ${bm.title}`}
                    title="删除标杆"
                    onClick={() => props.onDeleteBenchmark(bm.case_id, bm.title)}
                  >
                    <Trash2 aria-hidden="true" className="size-3 text-ink-muted hover:text-bad" />
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="max-h-[320px] flex-1 overflow-y-auto p-3.5 lg:max-h-none">
            {activeBenchmark && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span className="font-medium text-ink">参考逐句脚本预览</span>
                  <span className="measured">{activeBenchmark.reference_script.length} 句</span>
                </div>
                {activeBenchmark.reference_script.map((line) => (
                  <div
                    key={line.utterance_id}
                    className="rounded-lg border border-rule bg-surface p-2.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2 text-ink-muted">
                      <span className="measured truncate font-semibold">
                        #{line.line_seq} {line.chapter_title}
                      </span>
                      {!line.editable_text && <Badge variant="outline">原文只读</Badge>}
                    </div>
                    <p className="mt-1 leading-relaxed text-ink">{line.display_text}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
