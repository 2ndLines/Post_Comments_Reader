import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  EMOTION_LABELS,
  formatUtteranceKindLabel,
  resolveCommentSpeakerLabel,
} from "@/lib/ui-labels";
import type { AiScriptSlot, CanonicalUnit, ScriptLine } from "@/types/workbench";
import { FileText, Lock, Volume2 } from "lucide-react";
import { useEffect, useRef } from "react";

export function TtsSlotSourceSelector(props: {
  slots: readonly AiScriptSlot[];
  selectedSlotId: string;
  onSelectSlot: (slotId: string) => void;
}) {
  if (props.slots.length === 0) {
    return null;
  }
  const activeSlot = props.slots.find((s) => s.slot_id === props.selectedSlotId);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-rule bg-paper-2/60 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <FileText aria-hidden="true" className="size-3.5 text-cool" />
        <span className="font-medium text-ink">选择上阶段脚本槽位</span>
        <Select value={props.selectedSlotId} onValueChange={props.onSelectSlot}>
          <SelectTrigger
            size="sm"
            className="min-w-[260px] max-w-[360px] text-xs"
            aria-label="选择上阶段生成脚本"
          >
            <SelectValue placeholder="选择已生成的脚本槽位" />
          </SelectTrigger>
          <SelectContent position="popper">
            {props.slots.map((slot) => (
              <SelectItem
                key={slot.slot_id}
                value={slot.slot_id}
                disabled={slot.lines.length === 0}
              >
                {slot.slot_name} · {slot.prompt_label}（
                {slot.lines.length > 0 ? `${slot.lines.length} 句` : "尚未生成"}）
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {activeSlot && (
        <span className="text-[11px] text-ink-muted">
          绑定提示词：<strong className="font-medium text-ink">{activeSlot.prompt_label}</strong>
        </span>
      )}
    </div>
  );
}

function FollowScriptLineRow(props: {
  line: ScriptLine;
  isActive: boolean;
  progressRatio: number;
  canJumpPlay: boolean;
  cleanedUnits: readonly CanonicalUnit[];
  buttonRef: (el: HTMLButtonElement | null) => void;
  onJump: () => void;
}) {
  const { line, isActive } = props;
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
    parsedUnits: props.cleanedUnits.map((u) => ({
      unit_id: u.unit_id,
      unit_kind: u.unit_kind,
      author_label: u.author_id,
      is_op: u.unit_kind === "POST_BODY",
      clean_text: u.clean_text,
      raw_text: u.clean_text,
    })),
  });

  return (
    <button
      ref={props.buttonRef}
      type="button"
      disabled={!props.canJumpPlay}
      onClick={props.onJump}
      className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-all ${
        isActive
          ? "border-primary bg-signal-soft/90 shadow-xs ring-1 ring-primary/30"
          : "border-rule bg-surface opacity-85 hover:opacity-100 disabled:cursor-default"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`measured font-semibold ${isActive ? "text-primary" : "text-cool"}`}>
            #{line.line_seq}
          </span>
          <span className="font-medium text-ink">{speakerLabel}</span>
          <Badge variant={isVerbatimLocked ? "secondary" : "outline"} className="text-[10px]">
            {formatUtteranceKindLabel(line.utterance_kind)}
          </Badge>
          {isVerbatimLocked && <Lock aria-hidden="true" className="size-3 text-ink-muted" />}
        </div>

        <span
          className={
            isActive ? "text-[10px] font-semibold text-primary" : "text-[10px] text-ink-muted"
          }
        >
          {isActive ? "朗读中…" : EMOTION_LABELS[line.emotion]}
        </span>
      </div>

      <p
        className={`mt-1.5 text-xs leading-relaxed ${isActive ? "font-medium text-ink" : "text-ink-2"}`}
      >
        {line.display_text}
      </p>

      {isActive && (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-paper-3">
          <div
            className="h-full bg-primary transition-all duration-100"
            style={{ width: `${Math.min(100, Math.round(props.progressRatio * 100))}%` }}
          />
        </div>
      )}
    </button>
  );
}

export function TtsScriptFollowPanel(props: {
  lines: readonly ScriptLine[];
  activeSlotLabel?: string;
  activePlayingIdx: number | null;
  progressRatio: number;
  canJumpPlay: boolean;
  cleanedUnits: readonly CanonicalUnit[];
  onJumpToLine: (idx: number) => void;
}) {
  const lineRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (props.activePlayingIdx === null) {
      return;
    }
    lineRefs.current[props.activePlayingIdx]?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [props.activePlayingIdx]);

  const activeLine =
    props.activePlayingIdx !== null ? props.lines[props.activePlayingIdx] : undefined;

  return (
    <aside
      aria-label="朗读脚本同步高亮视口"
      className="apple-card-surface flex min-w-0 flex-col overflow-hidden border border-rule"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-2/50 px-4 py-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-ink">
          <Volume2 aria-hidden="true" className="size-3.5 text-primary" />
          <span>朗读脚本同步高亮视口</span>
          {props.activeSlotLabel && (
            <Badge variant="outline" className="text-[10px]">
              {props.activeSlotLabel}
            </Badge>
          )}
        </div>

        {activeLine ? (
          <Badge variant="ok" className="text-[10px]">
            正在朗读 #{activeLine.line_seq}
          </Badge>
        ) : (
          <span className="measured text-[11px] text-ink-muted">共 {props.lines.length} 句</span>
        )}
      </div>

      {props.lines.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-ink-muted">
          请先在上一步生成脚本或从当前贴文快速提取朗读句。
        </div>
      ) : (
        <div className="max-h-[560px] space-y-2 overflow-y-auto p-3">
          {props.lines.map((line, idx) => (
            <FollowScriptLineRow
              key={`${line.utterance_id}-${line.line_seq}`}
              line={line}
              isActive={props.activePlayingIdx === idx}
              progressRatio={props.progressRatio}
              canJumpPlay={props.canJumpPlay}
              cleanedUnits={props.cleanedUnits}
              buttonRef={(el) => {
                lineRefs.current[idx] = el;
              }}
              onJump={() => props.onJumpToLine(idx)}
            />
          ))}
        </div>
      )}
    </aside>
  );
}
