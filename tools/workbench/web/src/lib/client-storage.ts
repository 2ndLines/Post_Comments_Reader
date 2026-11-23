import { detectSourceLangFromText, isBuiltinMockPostId } from "@/lib/sample-packs";
import type {
  AiScriptSlot,
  AuthSessionCredentials,
  CurrencyCode,
  EditableScriptLine,
  GeneratedScriptResponse,
  PromptEvolutionResponse,
  QualityLabStep,
  QueuedPostDraft,
  TranslationTestResponse,
  WorkbenchNavKey,
} from "@/types/workbench";

const WORKSPACE_STORAGE_KEY = "pcr_workbench_v4_workspace_draft";

const VALID_NAV_SET: ReadonlySet<string> = new Set<WorkbenchNavKey>([
  "dashboard",
  "reports",
  "quality",
  "concurrency",
  "accounts",
  "infra",
]);

export interface AcousticEvaluationDraft {
  loudnessScore: number;
  prosodyScore: number;
  pauseScore: number;
  voiceSeparationScore: number;
  notes: string;
}

export interface ConcurrencySettingsDraft {
  selectedAccountIds: string[];
  mode: "BURST" | "RAMP_UP";
  rampIntervalMs: number;
  roundsPerUser: number;
  maxBudgetCny: number;
}

export interface ClientWorkspaceDraft {
  activeNav: WorkbenchNavKey;
  qualityStep: QualityLabStep;
  activeAccountId: string;
  cachedSessionsByAccountId: Record<string, AuthSessionCredentials>;
  postQueue: QueuedPostDraft[];
  activePostId: string;
  cleaningHumanScore: number;
  cleaningNotes: string;
  translationEditsByUnitId: Record<string, string>;
  translationResultsByPostId: Record<string, TranslationTestResponse>;
  translationHumanScore: number;
  translationNotes: string;
  scriptPostId: string | null;
  generatedScript: GeneratedScriptResponse | null;
  editableLines: EditableScriptLine[];
  scriptSlotsByPostId: Record<string, AiScriptSlot[]>;
  selectedSynthSlotIdByPostId: Record<string, string>;
  scriptHumanScore: number;
  scriptCritiqueNotes: string;
  evolutionResult: PromptEvolutionResponse | null;
  ttsCurrencyDisplay: CurrencyCode;
  ttsAcousticEval: AcousticEvaluationDraft;
  concurrencyDraft: ConcurrencySettingsDraft;
}

export function normalizeLegacyOrCurrentNav(
  rawNav: unknown,
  fallbackStep: QualityLabStep = "ingest",
): { activeNav: WorkbenchNavKey; qualityStep: QualityLabStep } {
  if (rawNav === "director") {
    return { activeNav: "quality", qualityStep: "script" };
  }
  if (rawNav === "tts") {
    return { activeNav: "quality", qualityStep: "tts" };
  }
  if (rawNav === "routing") {
    return { activeNav: "concurrency", qualityStep: fallbackStep };
  }
  if (typeof rawNav === "string" && VALID_NAV_SET.has(rawNav)) {
    return { activeNav: rawNav as WorkbenchNavKey, qualityStep: fallbackStep };
  }
  return { activeNav: "dashboard", qualityStep: fallbackStep };
}

function parseQualityStep(val: unknown): QualityLabStep {
  if (val === "ingest" || val === "script" || val === "tts") {
    return val;
  }
  return "ingest";
}

export function createDefaultWorkspaceDraft(): ClientWorkspaceDraft {
  return {
    activeNav: "dashboard",
    qualityStep: "ingest",
    activeAccountId: "usr_test_bench",
    cachedSessionsByAccountId: {},
    postQueue: [],
    activePostId: "pub_espresso_maintenance_01",
    cleaningHumanScore: 5,
    cleaningNotes: "",
    translationEditsByUnitId: {},
    translationResultsByPostId: {},
    translationHumanScore: 4,
    translationNotes: "",
    scriptPostId: null,
    generatedScript: null,
    editableLines: [],
    scriptSlotsByPostId: {},
    selectedSynthSlotIdByPostId: {},
    scriptHumanScore: 4,
    scriptCritiqueNotes: "",
    evolutionResult: null,
    ttsCurrencyDisplay: "CNY",
    ttsAcousticEval: {
      loudnessScore: 5,
      prosodyScore: 5,
      pauseScore: 5,
      voiceSeparationScore: 5,
      notes: "",
    },
    concurrencyDraft: {
      selectedAccountIds: ["usr_test_bench"],
      mode: "BURST",
      rampIntervalMs: 120,
      roundsPerUser: 1,
      maxBudgetCny: 5.0,
    },
  };
}

function pruneLegacyEmptySlotB(
  rawMap: Record<string, AiScriptSlot[]> | undefined,
): Record<string, AiScriptSlot[]> {
  if (!rawMap) {
    return {};
  }
  const next: Record<string, AiScriptSlot[]> = {};
  for (const [postId, slots] of Object.entries(rawMap)) {
    const filtered = slots.filter(
      (slot) =>
        !(slot.slot_id === "slot_b" && slot.generated_at_ms === null && slot.lines.length === 0),
    );
    next[postId] = filtered;
  }
  return next;
}

function refreshQueuedPostLanguages(
  queue: readonly QueuedPostDraft[] | undefined,
): QueuedPostDraft[] {
  if (!queue) {
    return [];
  }
  return queue.map((post) => {
    if (isBuiltinMockPostId(post.postId)) {
      return post;
    }
    const sampleText = [post.title, ...post.cleanedUnits.slice(0, 5).map((u) => u.clean_text)]
      .filter(Boolean)
      .join(" ");
    if (!sampleText) {
      return post;
    }
    const nextLang = detectSourceLangFromText(sampleText);
    return nextLang === post.detectedSourceLang
      ? post
      : { ...post, detectedSourceLang: nextLang, sessionId: null };
  });
}

function mergeParsedWorkspaceDraft(
  defaults: ClientWorkspaceDraft,
  parsed: Record<string, unknown>,
): ClientWorkspaceDraft {
  const parsedStep = parseQualityStep(parsed.qualityStep);
  const navAndStep = normalizeLegacyOrCurrentNav(parsed.activeNav, parsedStep);
  const partial = parsed as Partial<ClientWorkspaceDraft>;
  const resolvedActivePostId =
    typeof partial.activePostId === "string" ? partial.activePostId : defaults.activePostId;
  const scriptMatchesActivePost =
    typeof partial.scriptPostId === "string" &&
    partial.scriptPostId.length > 0 &&
    partial.scriptPostId === resolvedActivePostId;
  return {
    ...defaults,
    ...partial,
    activeNav: navAndStep.activeNav,
    qualityStep: navAndStep.qualityStep,
    postQueue: refreshQueuedPostLanguages(partial.postQueue),
    translationResultsByPostId:
      partial.translationResultsByPostId ?? defaults.translationResultsByPostId,
    scriptPostId: scriptMatchesActivePost ? (partial.scriptPostId ?? null) : null,
    generatedScript: scriptMatchesActivePost ? (partial.generatedScript ?? null) : null,
    editableLines: scriptMatchesActivePost ? (partial.editableLines ?? []) : [],
    scriptSlotsByPostId: pruneLegacyEmptySlotB(partial.scriptSlotsByPostId),
    selectedSynthSlotIdByPostId:
      partial.selectedSynthSlotIdByPostId ?? defaults.selectedSynthSlotIdByPostId,
    evolutionResult: scriptMatchesActivePost ? (partial.evolutionResult ?? null) : null,
    ttsAcousticEval: { ...defaults.ttsAcousticEval, ...(partial.ttsAcousticEval ?? {}) },
    concurrencyDraft: { ...defaults.concurrencyDraft, ...(partial.concurrencyDraft ?? {}) },
  };
}

export function loadWorkspaceDraft(): ClientWorkspaceDraft {
  const defaults = createDefaultWorkspaceDraft();
  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) {
      return defaults;
    }
    return mergeParsedWorkspaceDraft(defaults, JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return defaults;
  }
}

export function saveWorkspaceDraft(draft: ClientWorkspaceDraft): void {
  try {
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // ignore storage quota errors
  }
}
