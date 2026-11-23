import {
  WorkbenchApiError,
  apiCreateDirectorSession,
  apiExecuteSignedOrchestrateSse,
  apiFetchUserWorkspace,
  apiGenerateReadingScript,
  apiRunCleaningTest,
  apiSaveUserPostScript,
  apiSynthesizeScript,
} from "@/lib/api-client";
import { BENCHMARK_SAMPLE_PACKS, buildCanonicalUnitsLocally } from "@/lib/sample-packs";
import type {
  CacheDomain,
  CanonicalUnit,
  ConcurrencyRunUserOutcome,
  MountedWorkflowKind,
  RawInputUnitItem,
  ScriptLine,
  UserPostRecord,
  WorkbenchUserAccount,
} from "@/types/workbench";

export const CONCURRENCY_FALLBACK_PACK = BENCHMARK_SAMPLE_PACKS[0];
export const CONCURRENCY_FALLBACK_PACK_ID = CONCURRENCY_FALLBACK_PACK?.packId ?? "pack_zh_espresso";
export const USER_POST_SAMPLE_PREFIX = "user_post:";
const BUILTIN_MOCK_POST_IDS = new Set(BENCHMARK_SAMPLE_PACKS.map((p) => p.postId));

export interface ResolvedConcurrencySample {
  readonly sampleId: string;
  readonly isRealUserPost: boolean;
  readonly postId: string;
  readonly title: string;
  readonly sourceDomain: string;
  readonly detectedSourceLang: string;
  readonly cacheDomain: CacheDomain;
  readonly rawUnits: readonly RawInputUnitItem[];
}

export function toUserPostSampleId(postId: string): string {
  return `${USER_POST_SAMPLE_PREFIX}${postId}`;
}

export function sortRealPostsByPriority(posts: readonly UserPostRecord[]): UserPostRecord[] {
  return posts
    .filter((p) => !BUILTIN_MOCK_POST_IDS.has(p.post_id))
    .sort((a, b) => {
      const scoreA = (a.parsed_units?.length ?? 0) > 0 ? 3 : a.script_lines.length > 0 ? 2 : 1;
      const scoreB = (b.parsed_units?.length ?? 0) > 0 ? 3 : b.script_lines.length > 0 ? 2 : 1;
      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }
      return b.updated_at_ms - a.updated_at_ms;
    });
}

function detectLanguageFromText(text: string): string {
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return cjkCount >= 6 || cjkCount * 5 >= text.length ? "zh-CN" : "en-US";
}

function buildRawUnitsFromUserPost(post: UserPostRecord): RawInputUnitItem[] {
  const parsedUnits = post.parsed_units ?? [];
  if (parsedUnits.length > 0) {
    return parsedUnits.slice(0, 60).map((u) => ({
      unit_id: u.unit_id,
      unit_kind: u.unit_kind,
      author_id: u.author_label || (u.is_op ? "op_author" : "commenter"),
      is_anonymous: false,
      parent_id: u.parent_id,
      dom_confidence: 0.99,
      has_image: u.has_image,
      upvotes: 0,
      published_offset_hours: u.published_offset_hours,
      raw_text: u.clean_text || u.raw_text || post.title,
    }));
  }

  if (post.script_lines.length > 0) {
    return post.script_lines.slice(0, 40).map((line, idx) => ({
      unit_id: line.utterance_id || `u_script_${idx + 1}`,
      unit_kind: idx === 0 || line.is_op ? "POST_BODY" : "COMMENT",
      author_id: line.is_op ? "op_author" : line.voice_slot,
      is_anonymous: false,
      parent_id: idx === 0 ? null : (post.script_lines[0]?.utterance_id ?? "u_script_1"),
      dom_confidence: 0.99,
      has_image: false,
      upvotes: 0,
      published_offset_hours: idx * 0.2,
      raw_text: line.display_text,
    }));
  }

  return [
    {
      unit_id: `u_${post.post_id.slice(-8)}_body`,
      unit_kind: "POST_BODY",
      author_id: "op_author",
      is_anonymous: false,
      parent_id: null,
      dom_confidence: 0.99,
      has_image: false,
      upvotes: 0,
      published_offset_hours: 0,
      raw_text: post.title || post.source_url || post.post_id,
    },
  ];
}

function buildSampleFromUserPost(post: UserPostRecord): ResolvedConcurrencySample {
  const rawUnits = buildRawUnitsFromUserPost(post);
  const sampleText = rawUnits
    .slice(0, 3)
    .map((u) => u.raw_text)
    .join(" ");
  return {
    sampleId: toUserPostSampleId(post.post_id),
    isRealUserPost: true,
    postId: post.post_id,
    title: post.title || post.post_id,
    sourceDomain: post.source_domain || "workbench.local",
    detectedSourceLang: detectLanguageFromText(sampleText),
    cacheDomain: post.cache_domain,
    rawUnits,
  };
}

function buildFallbackSample(): ResolvedConcurrencySample {
  const pack = CONCURRENCY_FALLBACK_PACK;
  return {
    sampleId: CONCURRENCY_FALLBACK_PACK_ID,
    isRealUserPost: false,
    postId: pack?.postId ?? "pub_espresso_maintenance_01",
    title: pack?.title ?? "中文技术讨论帖 · 商用咖啡机维护经验",
    sourceDomain: pack?.sourceDomain ?? "www.reddit.com",
    detectedSourceLang: pack?.detectedSourceLang ?? "zh-CN",
    cacheDomain: pack?.cacheDomain ?? "PUBLIC",
    rawUnits: pack ? pack.rawBatches.flat() : [],
  };
}

export function resolveConcurrencySample(
  requestedSampleId: string,
  accountPosts: readonly UserPostRecord[],
): ResolvedConcurrencySample {
  const orderedPosts = sortRealPostsByPriority(accountPosts);
  if (requestedSampleId.startsWith(USER_POST_SAMPLE_PREFIX)) {
    const targetPostId = requestedSampleId.slice(USER_POST_SAMPLE_PREFIX.length);
    const matched = orderedPosts.find((p) => p.post_id === targetPostId);
    if (matched) {
      return buildSampleFromUserPost(matched);
    }
  }
  if (requestedSampleId === CONCURRENCY_FALLBACK_PACK_ID) {
    return buildFallbackSample();
  }
  const topRealPost = orderedPosts[0];
  if (topRealPost) {
    return buildSampleFromUserPost(topRealPost);
  }
  return buildFallbackSample();
}

function buildScriptLinesFromUnits(postId: string, units: readonly CanonicalUnit[]): ScriptLine[] {
  return units.slice(0, 3).map((u, idx) => ({
    line_seq: idx + 1,
    utterance_id: `utt_conc_${postId}_${idx + 1}`,
    chapter_id: "ch_conc",
    chapter_title: idx === 0 ? "主帖核心观点" : "高价值跟帖",
    utterance_kind: "SAME_LANG_VERBATIM",
    unit_id: u.unit_id,
    author_id: u.author_id,
    is_op: u.unit_kind === "POST_BODY",
    voice_slot: u.unit_kind === "POST_BODY" ? "OP_DEDICATED" : `NETIZEN_SLOT_${idx % 4}`,
    emotion: "NEUTRAL",
    pause_before_ms: idx === 0 ? 550 : 350,
    display_text: u.clean_text || "图片内容播报",
    source_clean_text: u.clean_text,
    text_sha256: u.text_sha256,
    editable_text: false,
  }));
}

function buildBaseOutcome(
  runSeq: number,
  user: WorkbenchUserAccount,
  wf: MountedWorkflowKind,
): Omit<
  ConcurrencyRunUserOutcome,
  | "httpStatus"
  | "latencyMs"
  | "cacheHits"
  | "totalSlices"
  | "costCny"
  | "savedCostCny"
  | "billedDurationMs"
  | "remainingQuotaMsAfter"
  | "errorCode"
> {
  return {
    runSeq,
    accountId: user.accountId,
    email: user.email,
    regionCode: user.homeRegion,
    subscriptionTier: user.subscriptionTier,
    workflowKind: wf,
  };
}

async function runTtsWorkflow(
  runSeq: number,
  user: WorkbenchUserAccount,
  wf: "TTS_SYNTHESIZE_PUBLIC" | "TTS_SYNTHESIZE_PRIVATE",
  sample: ResolvedConcurrencySample,
  units: readonly CanonicalUnit[],
): Promise<ConcurrencyRunUserOutcome> {
  const domain: CacheDomain =
    wf === "TTS_SYNTHESIZE_PRIVATE" || sample.cacheDomain === "PRIVATE" ? "PRIVATE" : "PUBLIC";
  const sourceDomain =
    sample.isRealUserPost && sample.sourceDomain
      ? sample.sourceDomain
      : domain === "PRIVATE"
        ? "internal.private.local"
        : sample.sourceDomain;
  const { data, latencyMs } = await apiSynthesizeScript(user, {
    post_id: sample.postId,
    source_domain: sourceDomain,
    client_cache_domain: domain,
    target_lang: user.iosPrefs.language_prefs.target_lang,
    tts_mode: "auto_route",
    lines: buildScriptLinesFromUnits(sample.postId, units),
  });
  const b = data.billing_summary;
  return {
    ...buildBaseOutcome(runSeq, user, wf),
    httpStatus: 200,
    latencyMs,
    cacheHits: b.cache_hit_count,
    totalSlices: b.total_slices,
    costCny: b.synthesized_cost_cny,
    savedCostCny: b.cache_saved_cost_cny,
    billedDurationMs: b.billed_duration_ms,
    remainingQuotaMsAfter: b.remaining_quota_ms,
    errorCode: null,
  };
}

async function runSseWorkflow(
  runSeq: number,
  user: WorkbenchUserAccount,
  wf: "SSE_ORCHESTRATE_SAME_LANG" | "SSE_ORCHESTRATE_CROSS_LANG",
  sample: ResolvedConcurrencySample,
  units: readonly CanonicalUnit[],
  signal: AbortSignal,
): Promise<ConcurrencyRunUserOutcome> {
  const clientCacheDomain: CacheDomain =
    sample.cacheDomain === "PRIVATE" ? "PRIVATE" : user.mountedTask.target_cache_domain;
  const sseSummary = await apiExecuteSignedOrchestrateSse({
    account: user,
    postId: sample.postId,
    sourceDomain: sample.sourceDomain,
    clientCacheDomain,
    languagePrefs: user.iosPrefs.language_prefs,
    directorPrefs: user.iosPrefs.director_prefs,
    videoChapter: user.iosPrefs.video_chapter,
    resumeCursor: user.iosPrefs.resume_cursor,
    units: [...units],
    signal,
  });
  return {
    ...buildBaseOutcome(runSeq, user, wf),
    httpStatus: sseSummary.httpStatus,
    latencyMs: sseSummary.latencyMs,
    cacheHits: 0,
    totalSlices: sseSummary.utteranceCount,
    costCny: 0,
    savedCostCny: 0,
    billedDurationMs: sseSummary.billedDurationMs,
    remainingQuotaMsAfter: sseSummary.remainingQuotaMs,
    errorCode: sseSummary.errorCode,
  };
}

async function runCleanAndScriptWorkflow(
  runSeq: number,
  user: WorkbenchUserAccount,
  sample: ResolvedConcurrencySample,
  startedMs: number,
): Promise<ConcurrencyRunUserOutcome> {
  const rawFlat = [...sample.rawUnits];
  await apiRunCleaningTest({ raw_items: rawFlat, tau_lineage: user.iosPrefs.tau_lineage });
  const session = await apiCreateDirectorSession({
    post_id: sample.postId,
    source_domain: sample.sourceDomain,
    detected_source_lang: sample.detectedSourceLang,
    initial_units: rawFlat,
    tau_lineage: user.iosPrefs.tau_lineage,
  });
  const script = await apiGenerateReadingScript(session.session_id, {
    region_code: user.homeRegion,
    target_lang: user.iosPrefs.language_prefs.target_lang,
    passthrough_langs: user.iosPrefs.language_prefs.passthrough_langs,
    per_post_override: user.iosPrefs.language_prefs.per_post_override,
    director_prefs: user.iosPrefs.director_prefs,
  });
  const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
  if (script.lines.length > 0) {
    await apiSaveUserPostScript(user.accountId, sample.postId, {
      title: sample.title,
      source_domain: sample.sourceDomain,
      cache_domain:
        sample.cacheDomain === "PRIVATE" ? "PRIVATE" : user.mountedTask.target_cache_domain,
      lines: script.lines.map((line) => ({
        line_seq: line.line_seq,
        utterance_id: line.utterance_id,
        utterance_kind: line.utterance_kind,
        voice_slot: line.voice_slot,
        emotion: line.emotion,
        pause_before_ms: line.pause_before_ms,
        display_text: line.display_text,
        ...(line.is_op !== undefined ? { is_op: line.is_op } : {}),
        ...(line.chapter_title ? { chapter_title: line.chapter_title } : {}),
      })),
    }).catch(() => undefined);
  }
  const costCny = script.cost.currency === "USD" ? script.cost.amount * 7.2 : script.cost.amount;
  return {
    ...buildBaseOutcome(runSeq, user, "CLEAN_AND_SCRIPT_GEN"),
    httpStatus: 200,
    latencyMs,
    cacheHits: 0,
    totalSlices: script.lines.length,
    costCny,
    savedCostCny: 0,
    billedDurationMs: 0,
    remainingQuotaMsAfter: user.remainingQuotaMs,
    errorCode: null,
  };
}

async function runSingleMountedTask(params: {
  runSeq: number;
  user: WorkbenchUserAccount;
  sample: ResolvedConcurrencySample;
  signal: AbortSignal;
}): Promise<ConcurrencyRunUserOutcome> {
  const { runSeq, user, sample, signal } = params;
  const wf = user.mountedTask.workflow_kind;
  const units = await buildCanonicalUnitsLocally(sample.rawUnits, user.iosPrefs.tau_lineage);
  const startedMs = performance.now();

  try {
    if (wf === "TTS_SYNTHESIZE_PUBLIC" || wf === "TTS_SYNTHESIZE_PRIVATE") {
      return await runTtsWorkflow(runSeq, user, wf, sample, units);
    }
    if (wf === "SSE_ORCHESTRATE_SAME_LANG" || wf === "SSE_ORCHESTRATE_CROSS_LANG") {
      return await runSseWorkflow(runSeq, user, wf, sample, units, signal);
    }
    return await runCleanAndScriptWorkflow(runSeq, user, sample, startedMs);
  } catch (err) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
    const status = err instanceof WorkbenchApiError ? err.httpStatus : 500;
    const code = err instanceof WorkbenchApiError ? err.errorCode : "NETWORK_OR_ABORT";
    return {
      ...buildBaseOutcome(runSeq, user, wf),
      httpStatus: status,
      latencyMs,
      cacheHits: 0,
      totalSlices: 0,
      costCny: 0,
      savedCostCny: 0,
      billedDurationMs: 0,
      remainingQuotaMsAfter: null,
      errorCode: code,
    };
  }
}

function delayMs(waitMs: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, waitMs);
  });
}

async function ensureWorkspacePostsMap(
  selectedUsers: readonly WorkbenchUserAccount[],
  provided?: ReadonlyMap<string, readonly UserPostRecord[]>,
): Promise<Map<string, readonly UserPostRecord[]>> {
  const result = new Map<string, readonly UserPostRecord[]>();
  const missing: WorkbenchUserAccount[] = [];
  for (const u of selectedUsers) {
    const existing = provided?.get(u.accountId);
    if (existing !== undefined) {
      result.set(u.accountId, existing);
    } else {
      missing.push(u);
    }
  }
  if (missing.length > 0) {
    await Promise.allSettled(
      missing.map(async (u) => {
        try {
          const ws = await apiFetchUserWorkspace(u.accountId);
          result.set(u.accountId, ws.posts);
        } catch {
          result.set(u.accountId, []);
        }
      }),
    );
  }
  return result;
}

export async function executeMultiUserConcurrencyRun(params: {
  selectedUsers: readonly WorkbenchUserAccount[];
  roundsPerUser: number;
  mode: "BURST" | "RAMP_UP";
  rampIntervalMs: number;
  maxBudgetCny: number;
  abortController: AbortController;
  postsByAccount?: ReadonlyMap<string, readonly UserPostRecord[]>;
  selectedSampleIdByAccount?: ReadonlyMap<string, string>;
  onOutcome: (outcome: ConcurrencyRunUserOutcome, budgetTripped: boolean) => void;
}): Promise<{ circuitTripped: boolean; elapsedMs: number }> {
  const postsMap = await ensureWorkspacePostsMap(params.selectedUsers, params.postsByAccount);
  const resolvedByAccount = new Map<string, ResolvedConcurrencySample>();
  for (const user of params.selectedUsers) {
    const requestedId =
      params.selectedSampleIdByAccount?.get(user.accountId) ?? user.mountedTask.sample_pack_id;
    resolvedByAccount.set(
      user.accountId,
      resolveConcurrencySample(requestedId, postsMap.get(user.accountId) ?? []),
    );
  }

  const queue: Array<{ seq: number; user: WorkbenchUserAccount }> = [];
  let seq = 1;
  for (let round = 0; round < params.roundsPerUser; round++) {
    for (const user of params.selectedUsers) {
      queue.push({ seq, user });
      seq += 1;
    }
  }

  let cumulativeCostCny = 0;
  let circuitTripped = false;
  const startedAtMs = performance.now();

  const tasks = queue.map(async (item, index) => {
    if (params.mode === "RAMP_UP" && index > 0) {
      await delayMs(index * params.rampIntervalMs);
    }
    if (params.abortController.signal.aborted || circuitTripped) {
      return;
    }
    const sample = resolvedByAccount.get(item.user.accountId) ?? buildFallbackSample();
    const outcome = await runSingleMountedTask({
      runSeq: item.seq,
      user: item.user,
      sample,
      signal: params.abortController.signal,
    });
    cumulativeCostCny += outcome.costCny;
    if (params.maxBudgetCny > 0 && cumulativeCostCny >= params.maxBudgetCny) {
      circuitTripped = true;
      params.abortController.abort();
    }
    params.onOutcome(outcome, circuitTripped);
  });

  await Promise.all(tasks);
  return {
    circuitTripped,
    elapsedMs: Math.max(1, Math.round(performance.now() - startedAtMs)),
  };
}
