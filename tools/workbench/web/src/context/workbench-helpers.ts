import { defaultMountedTask, defaultUserIosPrefs } from "@/lib/api-normalizers";
import type { ClientWorkspaceDraft } from "@/lib/client-storage";
import { DEFAULT_FALLBACK_PACK, createQueuedPostFromPack } from "@/lib/sample-packs";
import type {
  AuthSessionCredentials,
  EditableScriptLine,
  QueuedPostDraft,
  UserPostRecord,
  WorkbenchUserAccount,
} from "@/types/workbench";

export function createFallbackTestBenchAccount(): WorkbenchUserAccount {
  return {
    accountId: "usr_test_bench",
    email: "test_bench@gmail.com",
    username: "Test Bench",
    homeRegion: "Global-Region",
    subscriptionTier: "PRO",
    remainingQuotaMs: 144_000_000,
    dailyCallsUsed: 0,
    dailyLimit: 60,
    erased: false,
    iosPrefs: defaultUserIosPrefs("Global-Region"),
    mountedTask: defaultMountedTask(),
    session: null,
  };
}

export function mergeUsersWithSessions(
  fetchedUsers: readonly WorkbenchUserAccount[],
  sessionMap: Record<string, AuthSessionCredentials>,
): WorkbenchUserAccount[] {
  return fetchedUsers.map((u) => {
    const cached = sessionMap[u.accountId];
    if (u.session) {
      return u;
    }
    return cached ? { ...u, session: cached } : u;
  });
}

export function collectSessionMap(
  baseMap: Record<string, AuthSessionCredentials>,
  accounts: readonly WorkbenchUserAccount[],
): Record<string, AuthSessionCredentials> {
  const nextSessions: Record<string, AuthSessionCredentials> = { ...baseMap };
  for (const acc of accounts) {
    if (acc.session) {
      nextSessions[acc.accountId] = acc.session;
    }
  }
  return nextSessions;
}

export function mergeBootstrapDraft(
  prev: ClientWorkspaceDraft,
  loggedInBench: WorkbenchUserAccount,
  allUsers: readonly WorkbenchUserAccount[],
): { nextDraft: ClientWorkspaceDraft; mergedUsers: WorkbenchUserAccount[] } {
  const combined = allUsers.length > 0 ? [...allUsers] : [loggedInBench];
  const nextSessions = collectSessionMap(prev.cachedSessionsByAccountId, [
    loggedInBench,
    ...combined,
  ]);
  const mergedUsers = mergeUsersWithSessions(combined, nextSessions);
  const hasPrevActive = mergedUsers.some((u) => u.accountId === prev.activeAccountId);
  return {
    mergedUsers,
    nextDraft: {
      ...prev,
      activeAccountId: hasPrevActive ? prev.activeAccountId : loggedInBench.accountId,
      cachedSessionsByAccountId: nextSessions,
    },
  };
}

export function omitSessionKey(
  sessionMap: Record<string, AuthSessionCredentials>,
  accountId: string,
): Record<string, AuthSessionCredentials> {
  const next: Record<string, AuthSessionCredentials> = {};
  for (const [key, val] of Object.entries(sessionMap)) {
    if (key !== accountId) {
      next[key] = val;
    }
  }
  return next;
}

export function resolveNextActiveAccountId(
  remainingUsers: readonly WorkbenchUserAccount[],
  prevActiveId: string,
  removedId: string,
): string {
  if (prevActiveId !== removedId) {
    return prevActiveId;
  }
  const hasBench = remainingUsers.some((u) => u.accountId === "usr_test_bench");
  if (hasBench) {
    return "usr_test_bench";
  }
  return remainingUsers[0]?.accountId ?? "usr_test_bench";
}

export async function buildDefaultQueuedPosts(): Promise<QueuedPostDraft[]> {
  if (!DEFAULT_FALLBACK_PACK) {
    return [];
  }
  return [await createQueuedPostFromPack(DEFAULT_FALLBACK_PACK)];
}

function isCustomLocalQueuePost(postId: string): boolean {
  return postId.startsWith("imp_post_") || postId === "pub_distributed_storage_240";
}

export function mergeAccountRealPostsIntoQueue(
  prevQueue: readonly QueuedPostDraft[],
  prevActivePostId: string,
  realQueuedPosts: readonly QueuedPostDraft[],
  fallbackPost: QueuedPostDraft | null,
): { postQueue: QueuedPostDraft[]; activePostId: string } {
  const existingById = new Map(prevQueue.map((p) => [p.postId, p]));
  const mergedReal = realQueuedPosts.map((rp) => {
    const prev = existingById.get(rp.postId);
    const canReuseSession =
      prev?.sessionId &&
      prev.cleanedUnits.length === rp.cleanedUnits.length &&
      prev.detectedSourceLang === rp.detectedSourceLang;
    return canReuseSession ? { ...rp, sessionId: prev.sessionId } : rp;
  });
  const realIds = new Set(mergedReal.map((p) => p.postId));
  const preservedCustom = prevQueue.filter(
    (p) => !realIds.has(p.postId) && isCustomLocalQueuePost(p.postId),
  );
  const nextQueue: QueuedPostDraft[] = [...mergedReal, ...preservedCustom];
  if (fallbackPost && !realIds.has(fallbackPost.postId)) {
    nextQueue.push(existingById.get(fallbackPost.postId) ?? fallbackPost);
  }
  const keepPrevActive =
    realIds.has(prevActivePostId) ||
    preservedCustom.some((p) => p.postId === prevActivePostId) ||
    (mergedReal.length === 0 && nextQueue.some((p) => p.postId === prevActivePostId));
  const nextActivePostId = keepPrevActive ? prevActivePostId : (nextQueue[0]?.postId ?? "");
  return { postQueue: nextQueue, activePostId: nextActivePostId };
}

export function hydrateEditableLinesFromUserPost(post: UserPostRecord): EditableScriptLine[] {
  return post.script_lines.map((line) => {
    const isVerbatim = line.utterance_kind === "SAME_LANG_VERBATIM";
    return {
      line_seq: line.line_seq,
      utterance_id: line.utterance_id,
      chapter_id: "ch_saved",
      chapter_title: line.chapter_title ?? (line.is_op ? "主帖核心内容" : "社区评论"),
      utterance_kind: line.utterance_kind,
      unit_id: "",
      author_id: line.is_op ? "op_author" : line.voice_slot,
      is_op: Boolean(line.is_op),
      voice_slot: line.voice_slot,
      emotion: line.emotion,
      pause_before_ms: line.pause_before_ms,
      display_text: line.display_text,
      source_clean_text: isVerbatim ? line.display_text : "",
      text_sha256: "",
      editable_text: !isVerbatim,
      included: true,
    };
  });
}
