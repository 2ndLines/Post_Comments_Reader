import {
  buildDefaultQueuedPosts,
  collectSessionMap,
  createFallbackTestBenchAccount,
  hydrateEditableLinesFromUserPost,
  mergeAccountRealPostsIntoQueue,
  mergeBootstrapDraft,
  mergeUsersWithSessions,
  omitSessionKey,
  resolveNextActiveAccountId,
} from "@/context/workbench-helpers";
import {
  type ServiceHealthStatus,
  apiDeleteDirectorSession,
  apiFetchUserWorkspace,
  apiListUsers,
  apiLoginAccount,
  apiLogoutAccount,
  probeServicesHealth,
} from "@/lib/api-client";
import {
  type ClientWorkspaceDraft,
  loadWorkspaceDraft,
  saveWorkspaceDraft,
} from "@/lib/client-storage";
import {
  DEFAULT_FALLBACK_PACK,
  createQueuedPostFromPack,
  createQueuedPostFromUserPost,
  sortRealUserPosts,
} from "@/lib/sample-packs";
import { readOptionalUrlParam, updateUrlQueryParams } from "@/lib/url-state";
import type {
  EditableScriptLine,
  GeneratedScriptResponse,
  QualityLabStep,
  QueuedPostDraft,
  UserPostRecord,
  WorkbenchNavKey,
  WorkbenchUserAccount,
} from "@/types/workbench";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export interface WorkbenchContextValue {
  draft: ClientWorkspaceDraft;
  updateDraft: (updater: (prev: ClientWorkspaceDraft) => ClientWorkspaceDraft) => void;
  activeNav: WorkbenchNavKey;
  setActiveNav: (nav: WorkbenchNavKey) => void;
  qualityStep: QualityLabStep;
  setQualityStep: (step: QualityLabStep) => void;
  openQualityStep: (step: QualityLabStep) => void;
  focusedReportRunId: string | null;
  openReportCenter: (runId?: string) => void;
  health: ServiceHealthStatus;
  refreshHealth: () => Promise<void>;
  users: WorkbenchUserAccount[];
  activeAccount: WorkbenchUserAccount;
  setActiveAccountId: (accountId: string) => void;
  registerSessionForUser: (user: WorkbenchUserAccount) => void;
  logoutUserSession: (accountId: string) => Promise<void>;
  removeUserFromState: (accountId: string) => void;
  upsertUserInState: (user: WorkbenchUserAccount) => void;
  refreshUsers: () => Promise<void>;
  bootstrappingAuth: boolean;
  authError: string | null;
  accountRealPosts: UserPostRecord[];
  loadingAccountRealPosts: boolean;
  refreshAccountRealPosts: () => Promise<UserPostRecord[]>;
  activePost: QueuedPostDraft | null;
  upsertQueuedPost: (post: QueuedPostDraft) => void;
  removeQueuedPost: (postId: string) => void;
  resetPostQueueToDefaults: () => Promise<void>;
  adoptGeneratedScript: (script: GeneratedScriptResponse, lines?: EditableScriptLine[]) => void;
}

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

const VALID_NAV_KEYS: readonly WorkbenchNavKey[] = [
  "dashboard",
  "reports",
  "quality",
  "concurrency",
  "accounts",
  "infra",
];

function readNavOverrideFromUrl(): {
  activeNav: WorkbenchNavKey;
  qualityStep?: QualityLabStep;
} | null {
  const raw = readOptionalUrlParam("tab");
  const stepParam = readOptionalUrlParam("step");
  const validStep: QualityLabStep | undefined =
    stepParam === "ingest" || stepParam === "script" || stepParam === "tts" ? stepParam : undefined;
  if (!raw) {
    return validStep ? { activeNav: "quality", qualityStep: validStep } : null;
  }
  if (raw === "director") {
    return { activeNav: "quality", qualityStep: "ingest" };
  }
  if (raw === "tts") {
    return { activeNav: "quality", qualityStep: "tts" };
  }
  if (raw === "routing") {
    return { activeNav: "concurrency" };
  }
  if ((VALID_NAV_KEYS as readonly string[]).includes(raw)) {
    return { activeNav: raw as WorkbenchNavKey, qualityStep: validStep };
  }
  return null;
}

function syncNavQueryParam(
  nav: WorkbenchNavKey,
  options?: { qualityStep?: QualityLabStep; reportRunId?: string },
): void {
  updateUrlQueryParams({
    tab: nav,
    step: nav === "quality" ? (options?.qualityStep ?? null) : null,
    report_kind: nav === "reports" ? undefined : null,
    report_tab: nav === "reports" ? undefined : null,
    run: nav === "reports" ? (options?.reportRunId ?? undefined) : null,
    conc_tab: nav === "concurrency" ? undefined : null,
    infra_tab: nav === "infra" ? undefined : null,
    prompt_mgr: nav === "quality" ? undefined : null,
  });
}

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<ClientWorkspaceDraft>(() => {
    const loaded = loadWorkspaceDraft();
    const urlOverride = readNavOverrideFromUrl();
    if (!urlOverride) {
      return loaded;
    }
    return {
      ...loaded,
      activeNav: urlOverride.activeNav,
      qualityStep: urlOverride.qualityStep ?? loaded.qualityStep,
    };
  });
  const [focusedReportRunId, setFocusedReportRunId] = useState<string | null>(null);
  const [users, setUsers] = useState<WorkbenchUserAccount[]>([createFallbackTestBenchAccount()]);
  const [bootstrappingAuth, setBootstrappingAuth] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [accountRealPosts, setAccountRealPosts] = useState<UserPostRecord[]>([]);
  const [loadingAccountRealPosts, setLoadingAccountRealPosts] = useState<boolean>(false);
  const [health, setHealth] = useState<ServiceHealthStatus>({
    bffOk: false,
    orchestratorOk: false,
    checkedAtMs: 0,
    detailMessage: "正在检测服务状态…",
  });

  const initialQueueSeededRef = useRef(draft.postQueue.length > 0);
  const postQueueRef = useRef(draft.postQueue);
  postQueueRef.current = draft.postQueue;
  const usersRef = useRef(users);
  usersRef.current = users;

  useEffect(() => {
    saveWorkspaceDraft(draft);
  }, [draft]);

  useEffect(() => {
    if (initialQueueSeededRef.current || draft.postQueue.length > 0) {
      initialQueueSeededRef.current = true;
      return;
    }
    initialQueueSeededRef.current = true;
    let cancelled = false;
    const seedInitialQueue = async () => {
      const initialPosts = await buildDefaultQueuedPosts();
      if (!cancelled) {
        setDraft((prev) =>
          prev.postQueue.length > 0
            ? prev
            : {
                ...prev,
                postQueue: initialPosts,
                activePostId: initialPosts[0]?.postId ?? prev.activePostId,
              },
        );
      }
    };
    void seedInitialQueue();
    return () => {
      cancelled = true;
    };
  }, [draft.postQueue.length]);

  const updateDraft = useCallback(
    (updater: (prev: ClientWorkspaceDraft) => ClientWorkspaceDraft) => {
      setDraft((prev) => updater(prev));
    },
    [],
  );

  const refreshHealth = useCallback(async () => {
    const status = await probeServicesHealth();
    setHealth(status);
  }, []);

  const refreshUsers = useCallback(async () => {
    const fetched = await apiListUsers();
    setDraft((prev) => {
      const nextSessions = collectSessionMap(prev.cachedSessionsByAccountId, fetched);
      setUsers(mergeUsersWithSessions(fetched, nextSessions));
      return { ...prev, cachedSessionsByAccountId: nextSessions };
    });
  }, []);

  const applyOnlineBootstrap = useCallback(async (isCancelled: () => boolean) => {
    try {
      const loggedInBench = await apiLoginAccount("test_bench@gmail.com", "test123456");
      const allUsers = await apiListUsers();
      if (isCancelled()) {
        return;
      }
      setDraft((prev) => {
        const { nextDraft, mergedUsers } = mergeBootstrapDraft(prev, loggedInBench, allUsers);
        setUsers(mergedUsers);
        return nextDraft;
      });
      setAuthError(null);
    } catch (err) {
      if (!isCancelled()) {
        setAuthError(err instanceof Error ? err.message : "自动登录 Test Bench 失败");
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    const bootstrap = async () => {
      setBootstrappingAuth(true);
      const status = await probeServicesHealth();
      if (cancelled) {
        return;
      }
      setHealth(status);
      if (!status.bffOk) {
        setAuthError("后端 BFF(127.0.0.1:8787) 暂未就绪，当前显示离线预置 Test Bench 账号视图。");
        setBootstrappingAuth(false);
        return;
      }
      await applyOnlineBootstrap(isCancelled);
      if (!cancelled) {
        setBootstrappingAuth(false);
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [applyOnlineBootstrap]);

  const setActiveNav = useCallback((nav: WorkbenchNavKey) => {
    setDraft((prev) => {
      syncNavQueryParam(nav, nav === "quality" ? { qualityStep: prev.qualityStep } : undefined);
      return { ...prev, activeNav: nav };
    });
  }, []);

  const setQualityStep = useCallback((step: QualityLabStep) => {
    setDraft((prev) => ({ ...prev, qualityStep: step }));
    syncNavQueryParam("quality", { qualityStep: step });
  }, []);

  const openQualityStep = useCallback((step: QualityLabStep) => {
    setDraft((prev) => ({ ...prev, activeNav: "quality", qualityStep: step }));
    syncNavQueryParam("quality", { qualityStep: step });
  }, []);

  const openReportCenter = useCallback((runId?: string) => {
    if (runId) {
      setFocusedReportRunId(runId);
    }
    setDraft((prev) => ({ ...prev, activeNav: "reports" }));
    syncNavQueryParam("reports", runId ? { reportRunId: runId } : undefined);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const onPopState = () => {
      const next = readNavOverrideFromUrl();
      if (next) {
        setDraft((prev) => ({
          ...prev,
          activeNav: next.activeNav,
          qualityStep: next.qualityStep ?? prev.qualityStep,
        }));
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const setActiveAccountId = useCallback((accountId: string) => {
    setDraft((prev) => ({ ...prev, activeAccountId: accountId }));
  }, []);

  const registerSessionForUser = useCallback((user: WorkbenchUserAccount) => {
    setUsers((prev) => {
      const idx = prev.findIndex((x) => x.accountId === user.accountId);
      if (idx < 0) {
        return [...prev, user];
      }
      const copy = [...prev];
      copy[idx] = user;
      return copy;
    });
    if (user.session) {
      const sess = user.session;
      setDraft((prev) => ({
        ...prev,
        activeAccountId: user.accountId,
        cachedSessionsByAccountId: {
          ...prev.cachedSessionsByAccountId,
          [user.accountId]: sess,
        },
      }));
    }
  }, []);

  const logoutUserSession = useCallback(async (accountId: string) => {
    await apiLogoutAccount(accountId).catch(() => undefined);
    setUsers((prev) => prev.map((u) => (u.accountId === accountId ? { ...u, session: null } : u)));
    setDraft((prev) => ({
      ...prev,
      cachedSessionsByAccountId: omitSessionKey(prev.cachedSessionsByAccountId, accountId),
    }));
  }, []);

  const removeUserFromState = useCallback((accountId: string) => {
    const remaining = usersRef.current.filter((u) => u.accountId !== accountId);
    setUsers(remaining);
    setDraft((prev) => ({
      ...prev,
      activeAccountId: resolveNextActiveAccountId(remaining, prev.activeAccountId, accountId),
      cachedSessionsByAccountId: omitSessionKey(prev.cachedSessionsByAccountId, accountId),
      concurrencyDraft: {
        ...prev.concurrencyDraft,
        selectedAccountIds: prev.concurrencyDraft.selectedAccountIds.filter(
          (id) => id !== accountId,
        ),
      },
    }));
  }, []);

  const upsertUserInState = useCallback((user: WorkbenchUserAccount) => {
    setUsers((prev) => {
      const idx = prev.findIndex((x) => x.accountId === user.accountId);
      if (idx < 0) {
        return [...prev, user];
      }
      const existingSession = prev[idx]?.session ?? null;
      const copy = [...prev];
      copy[idx] = { ...user, session: user.session ?? existingSession };
      return copy;
    });
  }, []);

  const upsertQueuedPost = useCallback((post: QueuedPostDraft) => {
    setDraft((prev) => {
      const idx = prev.postQueue.findIndex((p) => p.postId === post.postId);
      const nextQueue =
        idx < 0
          ? [...prev.postQueue, post]
          : prev.postQueue.map((item, i) => (i === idx ? post : item));
      return {
        ...prev,
        postQueue: nextQueue,
        activePostId: post.postId,
      };
    });
  }, []);

  const removeQueuedPost = useCallback((postId: string) => {
    const target = postQueueRef.current.find((p) => p.postId === postId);
    if (target?.sessionId) {
      void apiDeleteDirectorSession(target.sessionId).catch(() => undefined);
    }
    setDraft((prev) => {
      const nextQueue = prev.postQueue.filter((p) => p.postId !== postId);
      const nextActiveId =
        prev.activePostId === postId ? (nextQueue[0]?.postId ?? "") : prev.activePostId;
      return {
        ...prev,
        postQueue: nextQueue,
        activePostId: nextActiveId,
      };
    });
  }, []);

  const resetPostQueueToDefaults = useCallback(async () => {
    const freshPosts = await buildDefaultQueuedPosts();
    setDraft((prev) => ({
      ...prev,
      postQueue: freshPosts,
      activePostId: freshPosts[0]?.postId ?? "",
    }));
  }, []);

  const adoptGeneratedScript = useCallback(
    (script: GeneratedScriptResponse, customLines?: EditableScriptLine[]) => {
      const lines: EditableScriptLine[] =
        customLines ??
        script.lines.map((line) => ({
          ...line,
          included: true,
        }));
      setDraft((prev) => ({
        ...prev,
        scriptPostId: prev.activePostId || null,
        generatedScript: script,
        editableLines: lines,
      }));
    },
    [],
  );

  const activeAccount = useMemo(() => {
    const found = users.find((u) => u.accountId === draft.activeAccountId);
    return found ?? users[0] ?? createFallbackTestBenchAccount();
  }, [users, draft.activeAccountId]);

  const activeAccountRef = useRef(activeAccount);
  activeAccountRef.current = activeAccount;

  const refreshAccountRealPosts = useCallback(async (): Promise<UserPostRecord[]> => {
    const account = activeAccountRef.current;
    if (!account?.accountId) {
      setAccountRealPosts([]);
      return [];
    }
    setLoadingAccountRealPosts(true);
    try {
      const ws = await apiFetchUserWorkspace(account.accountId);
      const sortedReal = sortRealUserPosts(ws.posts);
      setAccountRealPosts(sortedReal);
      const tau = account.iosPrefs.tau_lineage;
      const realQueued = await Promise.all(
        sortedReal.map((post) => createQueuedPostFromUserPost(post, tau)),
      );
      const fallbackPost = DEFAULT_FALLBACK_PACK
        ? await createQueuedPostFromPack(DEFAULT_FALLBACK_PACK, tau)
        : null;
      setDraft((prev) => {
        const merged = mergeAccountRealPostsIntoQueue(
          prev.postQueue,
          prev.activePostId,
          realQueued,
          fallbackPost,
        );
        return {
          ...prev,
          postQueue: merged.postQueue,
          activePostId: merged.activePostId,
        };
      });
      return sortedReal;
    } catch {
      return [];
    } finally {
      setLoadingAccountRealPosts(false);
    }
  }, []);

  useEffect(() => {
    if (bootstrappingAuth || !activeAccount.accountId) {
      return;
    }
    void refreshAccountRealPosts();
  }, [bootstrappingAuth, activeAccount.accountId, refreshAccountRealPosts]);

  const activePost = useMemo(() => {
    const found = draft.postQueue.find((p) => p.postId === draft.activePostId);
    return found ?? draft.postQueue[0] ?? null;
  }, [draft.postQueue, draft.activePostId]);

  useEffect(() => {
    const targetPostId = activePost?.postId ?? "";
    if (!targetPostId || draft.scriptPostId === targetPostId) {
      return;
    }
    const matchedRealPost = accountRealPosts.find((p) => p.post_id === targetPostId);
    const savedLines =
      matchedRealPost && matchedRealPost.script_lines.length > 0
        ? hydrateEditableLinesFromUserPost(matchedRealPost)
        : [];
    setDraft((prev) => {
      if (prev.scriptPostId === targetPostId) {
        return prev;
      }
      return {
        ...prev,
        scriptPostId: targetPostId,
        generatedScript: null,
        editableLines: savedLines,
        evolutionResult: null,
      };
    });
  }, [activePost?.postId, draft.scriptPostId, accountRealPosts]);

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      draft,
      updateDraft,
      activeNav: draft.activeNav,
      setActiveNav,
      qualityStep: draft.qualityStep,
      setQualityStep,
      openQualityStep,
      focusedReportRunId,
      openReportCenter,
      health,
      refreshHealth,
      users,
      activeAccount,
      setActiveAccountId,
      registerSessionForUser,
      logoutUserSession,
      removeUserFromState,
      upsertUserInState,
      refreshUsers,
      bootstrappingAuth,
      authError,
      accountRealPosts,
      loadingAccountRealPosts,
      refreshAccountRealPosts,
      activePost,
      upsertQueuedPost,
      removeQueuedPost,
      resetPostQueueToDefaults,
      adoptGeneratedScript,
    }),
    [
      draft,
      updateDraft,
      setActiveNav,
      setQualityStep,
      openQualityStep,
      focusedReportRunId,
      openReportCenter,
      health,
      refreshHealth,
      users,
      activeAccount,
      setActiveAccountId,
      registerSessionForUser,
      logoutUserSession,
      removeUserFromState,
      upsertUserInState,
      refreshUsers,
      bootstrappingAuth,
      authError,
      accountRealPosts,
      loadingAccountRealPosts,
      refreshAccountRealPosts,
      activePost,
      upsertQueuedPost,
      removeQueuedPost,
      resetPostQueueToDefaults,
      adoptGeneratedScript,
    ],
  );

  return <WorkbenchContext.Provider value={value}>{children}</WorkbenchContext.Provider>;
}

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) {
    throw new Error("useWorkbench must be used inside WorkbenchProvider");
  }
  return ctx;
}
