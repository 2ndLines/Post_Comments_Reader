import { WorkbenchApiError, type apiGenerateReadingScript } from "@/lib/api-client";
import type {
  AiScriptSlot,
  EditableScriptLine,
  PromptsStoreResponse,
  ScriptLine,
} from "@/types/workbench";

/**
 * Resolves display label for a prompt version ID against promptsStore.
 */
export function resolvePromptVersionLabel(
  promptsStore: PromptsStoreResponse | null,
  versionId: string,
): string {
  const matched = promptsStore?.director.versions.find((v) => v.version_id === versionId);
  return matched?.label ?? (versionId || "系统默认提示词");
}

/**
 * Converts read-only AI slot lines into EditableScriptLine[] (always read-only in QualityLab)
 * so WorkbenchContext & PromptManagerSheet stay synchronized with the selected slot.
 */
export function toEditableLinesFromSlot(lines: readonly ScriptLine[]): EditableScriptLine[] {
  return lines.map((line, idx) => ({
    ...line,
    line_seq: idx + 1,
    included: true,
  }));
}

/**
 * Estimates total duration in milliseconds from word/char count + pre-utterance pauses.
 */
export function estimateScriptDurationMs(lines: readonly ScriptLine[]): number {
  let totalMs = 0;
  for (const line of lines) {
    const charMs = Math.max(1200, line.display_text.trim().length * 145);
    totalMs += charMs + Math.max(0, line.pause_before_ms);
  }
  return totalMs;
}

/**
 * Ensures a post always starts with 2 ready-to-configure AI generation slots.
 */
export function buildInitialSlotsForPost(
  promptsStore: PromptsStoreResponse | null,
  initialLines: readonly ScriptLine[] = [],
): AiScriptSlot[] {
  const versions = promptsStore?.director.versions ?? [];
  const activeId = promptsStore?.director.active_version_id ?? versions[0]?.version_id ?? "";
  const secondVer = versions.find((v) => v.version_id !== activeId) ?? versions[0];
  const slot1PromptId = activeId;
  const slot2PromptId = secondVer?.version_id ?? activeId;

  return [
    {
      slot_id: "slot_a",
      slot_name: "槽位 A",
      prompt_version_id: slot1PromptId,
      prompt_label: resolvePromptVersionLabel(promptsStore, slot1PromptId),
      generated_at_ms: initialLines.length > 0 ? Date.now() : null,
      generated_script: null,
      lines: [...initialLines],
    },
    {
      slot_id: "slot_b",
      slot_name: "槽位 B",
      prompt_version_id: slot2PromptId,
      prompt_label: resolvePromptVersionLabel(promptsStore, slot2PromptId),
      generated_at_ms: null,
      generated_script: null,
      lines: [],
    },
  ];
}

/**
 * Appends a new empty generation slot rotating across available director prompt versions.
 */
export function createNextScriptSlot(
  existingSlots: readonly AiScriptSlot[],
  promptsStore: PromptsStoreResponse | null,
): AiScriptSlot {
  const nextIndex = existingSlots.length + 1;
  const versions = promptsStore?.director.versions ?? [];
  const pickedVersion =
    versions[(nextIndex - 1) % Math.max(1, versions.length)] ?? versions[0] ?? null;
  const promptVersionId =
    pickedVersion?.version_id ?? promptsStore?.director.active_version_id ?? "";
  const letter = nextIndex <= 26 ? String.fromCharCode(64 + nextIndex) : `S${String(nextIndex)}`;
  return {
    slot_id: `slot_${Date.now().toString(36)}_${nextIndex}`,
    slot_name: `槽位 ${letter}`,
    prompt_version_id: promptVersionId,
    prompt_label: resolvePromptVersionLabel(promptsStore, promptVersionId),
    generated_at_ms: null,
    generated_script: null,
    lines: [],
  };
}

export function formatSlotGenError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "生成朗读脚本失败";
}

export function toSavedUserScriptLines(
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
