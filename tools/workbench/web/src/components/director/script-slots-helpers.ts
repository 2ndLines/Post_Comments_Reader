import { WorkbenchApiError, type apiGenerateReadingScript } from "@/lib/api-client";
import type {
  AiScriptSlot,
  EditableScriptLine,
  GeneratedScriptResponse,
  PromptsStoreResponse,
  ScriptLine,
  UserPostScriptLine,
} from "@/types/workbench";

/**
 * Deterministic client cache key scoped strictly by `(postId, targetLang)`.
 */
export function makePostTargetLangKey(postId: string, targetLang: string): string {
  return `${postId}::${targetLang}`;
}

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
 * Initializes a post with a single default AI script generation slot (`槽位 A`).
 */
export function buildInitialSlotsForPost(
  promptsStore: PromptsStoreResponse | null,
  initialLines: readonly ScriptLine[] = [],
): AiScriptSlot[] {
  const versions = promptsStore?.director.versions ?? [];
  const activeId = promptsStore?.director.active_version_id ?? versions[0]?.version_id ?? "";

  return [
    {
      slot_id: "slot_a",
      slot_name: "槽位 A",
      prompt_version_id: activeId,
      prompt_label: resolvePromptVersionLabel(promptsStore, activeId),
      generated_at_ms: initialLines.length > 0 ? Date.now() : null,
      generated_script: null,
      lines: [...initialLines],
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

/**
 * Automatically associates server-cached reading scripts (filtered for target_lang)
 * into matching prompt slots without overwriting fresher local generations.
 */
export function mergeCachedScriptsIntoSlots(
  existingSlots: readonly AiScriptSlot[],
  promptsStore: PromptsStoreResponse | null,
  cachedScripts: readonly GeneratedScriptResponse[],
): AiScriptSlot[] {
  if (cachedScripts.length === 0) {
    return [...existingSlots];
  }
  const baseSlots =
    existingSlots.length > 0 ? [...existingSlots] : buildInitialSlotsForPost(promptsStore);
  const usedPromptIds = new Set<string>();

  const merged = baseSlots.map((slot) => {
    const match = cachedScripts.find((s) => s.prompt_version_id === slot.prompt_version_id);
    if (!match) {
      return slot;
    }
    usedPromptIds.add(match.prompt_version_id);
    const shouldHydrate =
      slot.lines.length === 0 || (match.cached_at_ms ?? 0) > (slot.generated_at_ms ?? 0);
    if (!shouldHydrate) {
      return slot;
    }
    return {
      ...slot,
      generated_at_ms: match.cached_at_ms ?? Date.now(),
      generated_script: match,
      lines: [...match.lines],
    };
  });

  for (const script of cachedScripts) {
    if (usedPromptIds.has(script.prompt_version_id)) {
      continue;
    }
    usedPromptIds.add(script.prompt_version_id);
    const nextIdx = merged.length + 1;
    const letter = nextIdx <= 26 ? String.fromCharCode(64 + nextIdx) : `S${String(nextIdx)}`;
    merged.push({
      slot_id: `slot_cached_${script.prompt_version_id}`,
      slot_name: `槽位 ${letter}`,
      prompt_version_id: script.prompt_version_id,
      prompt_label: resolvePromptVersionLabel(promptsStore, script.prompt_version_id),
      generated_at_ms: script.cached_at_ms ?? Date.now(),
      generated_script: script,
      lines: [...script.lines],
    });
  }

  return merged;
}

/**
 * Converts saved BFF user-post script lines into read-only ScriptLine entries and hydrates
 * the primary slot when orchestrator cache does not already have generated lines for the slot.
 */
export function hydrateSlotsFromSavedScriptLines(
  existingSlots: readonly AiScriptSlot[],
  promptsStore: PromptsStoreResponse | null,
  savedLines: readonly UserPostScriptLine[],
  updatedAtMs?: number,
): AiScriptSlot[] {
  if (savedLines.length === 0) {
    return [...existingSlots];
  }
  const hasAnyLines = existingSlots.some((slot) => slot.lines.length > 0);
  if (hasAnyLines) {
    return [...existingSlots];
  }
  const converted: ScriptLine[] = savedLines.map((line, idx) => {
    const isVerbatim = line.utterance_kind === "SAME_LANG_VERBATIM";
    return {
      line_seq: idx + 1,
      utterance_id: line.utterance_id,
      chapter_id: "ch_saved",
      chapter_title: line.chapter_title ?? (line.is_op ? "主帖核心内容" : "社区评论"),
      utterance_kind: line.utterance_kind,
      unit_id: line.unit_id ?? "",
      author_id: line.author_label ?? (line.is_op ? "op_author" : line.voice_slot),
      is_op: Boolean(line.is_op),
      voice_slot: line.voice_slot,
      emotion: line.emotion,
      pause_before_ms: line.pause_before_ms,
      display_text: line.display_text,
      source_clean_text: isVerbatim ? line.display_text : "",
      text_sha256: "",
      editable_text: !isVerbatim,
    };
  });
  if (existingSlots.length === 0) {
    return buildInitialSlotsForPost(promptsStore, converted);
  }
  const firstSlot = existingSlots[0];
  if (!firstSlot) {
    return buildInitialSlotsForPost(promptsStore, converted);
  }
  return [
    {
      ...firstSlot,
      generated_at_ms: updatedAtMs ?? Date.now(),
      lines: converted,
    },
    ...existingSlots.slice(1),
  ];
}

/**
 * Writes quick-extracted lines directly into the target slot so Step 2 and Step 3 stay synchronized.
 */
export function applyQuickLinesToSlot(
  existingSlots: readonly AiScriptSlot[],
  targetSlotId: string,
  promptsStore: PromptsStoreResponse | null,
  lines: readonly ScriptLine[],
): AiScriptSlot[] {
  const baseSlots =
    existingSlots.length > 0 ? [...existingSlots] : buildInitialSlotsForPost(promptsStore);
  const resolvedId = targetSlotId || baseSlots[0]?.slot_id || "";
  return baseSlots.map((slot) =>
    slot.slot_id === resolvedId
      ? {
          ...slot,
          generated_at_ms: Date.now(),
          generated_script: null,
          lines: lines.map((line, i) => ({ ...line, line_seq: i + 1 })),
        }
      : slot,
  );
}
