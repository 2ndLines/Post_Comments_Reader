import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableNumCell,
  TableNumHead,
  TableRow,
} from "@/components/ui/table";
import { useWorkbench } from "@/context/workbench-context";
import { apiFetchUserWorkspace, apiUpdateUser } from "@/lib/api-client";
import {
  CONCURRENCY_FALLBACK_PACK,
  CONCURRENCY_FALLBACK_PACK_ID,
  USER_POST_SAMPLE_PREFIX,
  executeMultiUserConcurrencyRun,
  sortRealPostsByPriority,
  toUserPostSampleId,
} from "@/lib/concurrency-runner";
import { computePercentileMs, formatDualCurrencyFromCny } from "@/lib/formatters";
import { recordConcurrencyLoadReport } from "@/lib/report-recorder";
import { REGION_LABELS, TIER_LABELS, WORKFLOW_HUMAN_LABELS } from "@/lib/ui-labels";
import {
  type ConcurrencyRunUserOutcome,
  MOUNTED_WORKFLOW_KINDS,
  type MountedTaskConfig,
  type MountedWorkflowKind,
  type UserPostRecord,
  type WorkbenchUserAccount,
} from "@/types/workbench";
import { ArrowRight, Flame, Layers, RefreshCw, Shuffle, Square, Trash2, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type LoadPresetKey = "smoke" | "standard" | "sustained";

function formatReadableDurationMs(quotaMs: number): string {
  if (quotaMs <= 0) {
    return "0 秒（已用完）";
  }
  if (quotaMs >= 3_600_000) {
    return `${(quotaMs / 3_600_000).toFixed(1)} 小时`;
  }
  if (quotaMs >= 60_000) {
    return `${(quotaMs / 60_000).toFixed(1)} 分钟`;
  }
  return `${(quotaMs / 1000).toFixed(1)} 秒`;
}

function pickRandomDifferent<T>(items: readonly T[], current: T): T {
  const candidates = items.filter((item) => item !== current);
  const pool = candidates.length > 0 ? candidates : items;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? current;
}

function resolveEffectiveSampleId(
  user: WorkbenchUserAccount,
  orderedRealPosts: readonly UserPostRecord[],
  manualFallbackAccounts: ReadonlySet<string>,
): string {
  const saved = user.mountedTask.sample_pack_id;
  if (saved.startsWith(USER_POST_SAMPLE_PREFIX)) {
    const postId = saved.slice(USER_POST_SAMPLE_PREFIX.length);
    if (orderedRealPosts.some((p) => p.post_id === postId)) {
      return saved;
    }
  }
  if (manualFallbackAccounts.has(user.accountId)) {
    return CONCURRENCY_FALLBACK_PACK_ID;
  }
  const topRealPost = orderedRealPosts[0];
  if (topRealPost) {
    return toUserPostSampleId(topRealPost.post_id);
  }
  return CONCURRENCY_FALLBACK_PACK_ID;
}

function formatRealPostOptionLabel(post: UserPostRecord): string {
  const unitCount = post.parsed_units?.length ?? 0;
  const titleText = post.title.length > 26 ? `${post.title.slice(0, 26)}…` : post.title;
  if (unitCount > 0) {
    return `真实贴文 · ${titleText}（${unitCount} 条）`;
  }
  if (post.script_lines.length > 0) {
    return `真实贴文 · ${titleText}（${post.script_lines.length} 句脚本）`;
  }
  return `真实贴文 · ${titleText}`;
}

function resolveLatencySloBadge(p95Ms: number): {
  label: string;
  variant: "ok" | "warn" | "destructive";
} {
  if (p95Ms <= 300) {
    return { label: "热缓存达标 ≤300 ms", variant: "ok" };
  }
  if (p95Ms <= 1500) {
    return { label: "冷启动达标 ≤1500 ms", variant: "ok" };
  }
  return { label: "超出冷启动红线 >1500 ms", variant: "destructive" };
}

interface AggregatedConcurrencyStats {
  total: number;
  okCount: number;
  errCount: number;
  successRatePct: string;
  rps: string;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  totalCacheHits: number;
  totalSlices: number;
  hitRatePct: string;
  totalCostCny: number;
  totalSavedCny: number;
}

function aggregateOutcomes(
  outcomes: readonly ConcurrencyRunUserOutcome[],
  elapsedMs: number,
): AggregatedConcurrencyStats {
  const sortedLatenciesMs = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  let okCount = 0;
  let totalCacheHits = 0;
  let totalSlices = 0;
  let totalCostCny = 0;
  let totalSavedCny = 0;

  for (const o of outcomes) {
    if (o.httpStatus === 200) {
      okCount += 1;
    }
    totalCacheHits += o.cacheHits;
    totalSlices += o.totalSlices;
    totalCostCny += o.costCny;
    totalSavedCny += o.savedCostCny;
  }

  const total = outcomes.length;
  const errCount = total - okCount;
  const successRatePct = total > 0 ? ((okCount / total) * 100).toFixed(1) : "0.0";
  const rps = elapsedMs > 0 ? (total / (elapsedMs / 1000)).toFixed(2) : "0.00";
  const hitRatePct = totalSlices > 0 ? ((totalCacheHits / totalSlices) * 100).toFixed(1) : "0.0";

  return {
    total,
    okCount,
    errCount,
    successRatePct,
    rps,
    p50Ms: computePercentileMs(sortedLatenciesMs, 50),
    p95Ms: computePercentileMs(sortedLatenciesMs, 95),
    p99Ms: computePercentileMs(sortedLatenciesMs, 99),
    totalCacheHits,
    totalSlices,
    hitRatePct,
    totalCostCny,
    totalSavedCny,
  };
}

function ConcurrencyPresetToolbar(props: {
  running: boolean;
  hasUsers: boolean;
  onApplyPreset: (preset: LoadPresetKey) => void;
  onApplyCoalescing: () => void;
  onRandomAssign: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rule bg-paper-2/50 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">强度预设</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("smoke")}
        >
          轻载冒烟（2人×1轮）
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("standard")}
        >
          标准并发（全员×1轮）
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={() => props.onApplyPreset("sustained")}
        >
          持续压测（全员×3轮）
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">场景编排</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={props.onApplyCoalescing}
        >
          <Layers aria-hidden="true" className="mr-1 size-3" />
          同帖公开缓存合流
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={props.running || !props.hasUsers}
          onClick={props.onRandomAssign}
        >
          <Shuffle aria-hidden="true" className="mr-1 size-3" />
          随机混合真实场景
        </Button>
      </div>
    </div>
  );
}

function ConcurrencyProgressBanner(props: {
  completed: number;
  planned: number;
  okCount: number;
  errCount: number;
  elapsedMs: number;
}) {
  const pct =
    props.planned > 0 ? Math.min(100, Math.round((props.completed / props.planned) * 100)) : 0;

  return (
    <div className="space-y-2 rounded-[8px] border border-cool/30 bg-cool-soft/40 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-ink">
          并发压测进行中：
          <span className="measured">
            {props.completed} / {props.planned}
          </span>{" "}
          个请求（<span className="measured">{pct}%</span>）
        </span>
        <div className="measured flex items-center gap-3 text-[11px] text-ink-2">
          <span className="text-ok">成功 {props.okCount}</span>
          {props.errCount > 0 && <span className="text-bad">异常 {props.errCount}</span>}
          <span>已耗时 {props.elapsedMs} ms</span>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-3">
        <div
          className="h-full rounded-full bg-cool transition-[width] duration-200"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function ConcurrencyKpiSummary(props: {
  stats: AggregatedConcurrencyStats;
  elapsedMs: number;
  circuitTripped: boolean;
}) {
  const { stats, elapsedMs, circuitTripped } = props;
  const sloBadge = resolveLatencySloBadge(stats.p95Ms);
  const allOk = stats.errCount === 0;

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>请求成功率与吞吐</span>
          <Badge variant={allOk ? "ok" : "destructive"} className="text-[10px]">
            {allOk ? "全部通过" : `异常 ${stats.errCount} 次`}
          </Badge>
        </div>
        <div className={`measured mt-1.5 text-lg font-semibold ${allOk ? "text-ok" : "text-bad"}`}>
          {stats.successRatePct}%
        </div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          {stats.okCount}/{stats.total} 成功 · {stats.rps} 次/秒（{elapsedMs} ms）
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>P95 响应延迟</span>
          <Badge variant={sloBadge.variant} className="text-[10px]">
            {sloBadge.label}
          </Badge>
        </div>
        <div className="measured mt-1.5 text-lg font-semibold text-ink">{stats.p95Ms} ms</div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          P50 {stats.p50Ms} ms · P99 {stats.p99Ms} ms
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="text-[11px] text-ink-muted">缓存命中与并发省流</div>
        <div className="measured mt-1.5 text-lg font-semibold text-cool">{stats.hitRatePct}%</div>
        <div className="measured mt-0.5 text-[11px] text-ok">
          命中 {stats.totalCacheHits}/{stats.totalSlices} · 省{" "}
          {formatDualCurrencyFromCny(stats.totalSavedCny)}
        </div>
      </div>

      <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>本轮实际计费支出</span>
          {circuitTripped && (
            <Badge variant="destructive" className="text-[10px]">
              触发熔断
            </Badge>
          )}
        </div>
        <div className="measured mt-1.5 text-sm font-semibold text-ink">
          {formatDualCurrencyFromCny(stats.totalCostCny)}
        </div>
        <div className="mt-0.5 text-[11px] text-ink-muted">仅统计实际扣费请求</div>
      </div>
    </div>
  );
}

function ConcurrencyMetricsAndOutcomes(props: {
  outcomes: readonly ConcurrencyRunUserOutcome[];
  elapsedMs: number;
  circuitTripped: boolean;
}) {
  const { outcomes, elapsedMs, circuitTripped } = props;
  const [onlyErrors, setOnlyErrors] = useState(false);
  const stats = aggregateOutcomes(outcomes, elapsedMs);
  const visibleOutcomes = onlyErrors ? outcomes.filter((o) => o.httpStatus !== 200) : outcomes;

  return (
    <div className="space-y-4 border-t border-rule pt-4">
      <ConcurrencyKpiSummary stats={stats} elapsedMs={elapsedMs} circuitTripped={circuitTripped} />

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-ink">
            单次请求明细（共 <span className="measured">{outcomes.length}</span> 条）
          </span>
          {stats.errCount > 0 && (
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant={onlyErrors ? "outline" : "secondary"}
                size="xs"
                onClick={() => setOnlyErrors(false)}
              >
                全部结果（{outcomes.length}）
              </Button>
              <Button
                type="button"
                variant={onlyErrors ? "destructive" : "outline"}
                size="xs"
                onClick={() => setOnlyErrors(true)}
              >
                仅看异常（{stats.errCount}）
              </Button>
            </div>
          )}
        </div>

        <div className="max-h-[360px] overflow-y-auto rounded-[8px] border border-rule">
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableNumHead className="w-12 px-2">序号</TableNumHead>
                <TableHead className="px-1.5">测试账号与区域档位</TableHead>
                <TableHead className="px-1.5">测试场景</TableHead>
                <TableHead className="px-1.5">请求结果与错误码</TableHead>
                <TableNumHead className="px-1.5">耗时</TableNumHead>
                <TableNumHead className="px-1.5">缓存命中</TableNumHead>
                <TableNumHead className="px-1.5">扣减时长与剩余额度</TableNumHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleOutcomes.map((o) => {
                const isFailed = o.httpStatus !== 200;
                return (
                  <TableRow key={o.runSeq} className={isFailed ? "bg-bad-soft/35" : ""}>
                    <TableNumCell className="px-2 py-1.5 text-[11px]">{o.runSeq}</TableNumCell>
                    <TableCell className="max-w-[200px] px-1.5 py-1.5 text-xs whitespace-normal">
                      <div className="font-medium text-ink break-all">{o.email}</div>
                      <div className="text-[11px] text-ink-muted">
                        {REGION_LABELS[o.regionCode]} · {TIER_LABELS[o.subscriptionTier]}
                      </div>
                    </TableCell>
                    <TableCell className="px-1.5 py-1.5 text-xs text-ink">
                      {WORKFLOW_HUMAN_LABELS[o.workflowKind]}
                    </TableCell>
                    <TableCell className="px-1.5 py-1.5 whitespace-normal">
                      <Badge variant={isFailed ? "destructive" : "ok"} className="text-[11px]">
                        <span className="measured">
                          {isFailed ? `异常 ${o.httpStatus}` : "成功"}
                        </span>
                      </Badge>
                      {o.errorCode && (
                        <div className="mt-1 font-mono text-[10px] text-bad break-all">
                          {o.errorCode}
                        </div>
                      )}
                    </TableCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px]">
                      {o.latencyMs} ms
                    </TableNumCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px]">
                      {o.cacheHits}/{o.totalSlices}
                    </TableNumCell>
                    <TableNumCell className="px-1.5 py-1.5 text-[11px] whitespace-normal">
                      <div>扣减 {(o.billedDurationMs / 1000).toFixed(1)} 秒</div>
                      <div className="text-ink-muted">
                        {o.remainingQuotaMsAfter !== null
                          ? `剩余 ${formatReadableDurationMs(o.remainingQuotaMsAfter)}`
                          : "未扣减"}
                      </div>
                    </TableNumCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

export function MultiUserConcurrencyPanel() {
  const {
    draft,
    updateDraft,
    users,
    activeAccount,
    upsertUserInState,
    refreshUsers,
    openReportCenter,
  } = useWorkbench();
  const [outcomes, setOutcomes] = useState<ConcurrencyRunUserOutcome[]>([]);
  const [running, setRunning] = useState(false);
  const [plannedTotal, setPlannedTotal] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [circuitTripped, setCircuitTripped] = useState(false);
  const [lastReportRunId, setLastReportRunId] = useState<string | null>(null);
  const [postsByAccount, setPostsByAccount] = useState<Map<string, UserPostRecord[]>>(new Map());
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [manualFallbackAccounts, setManualFallbackAccounts] = useState<Set<string>>(new Set());
  const abortRef = useRef<AbortController | null>(null);

  const conc = draft.concurrencyDraft;
  const selectedSet = new Set(conc.selectedAccountIds);
  const userIdsKey = useMemo(() => users.map((u) => u.accountId).join(","), [users]);
  const realPostAccountIds = useMemo(
    () =>
      users
        .filter((u) => (postsByAccount.get(u.accountId)?.length ?? 0) > 0)
        .map((u) => u.accountId),
    [users, postsByAccount],
  );

  const loadAllUserRealPosts = useCallback(async () => {
    const accountIds = userIdsKey ? userIdsKey.split(",") : [];
    if (accountIds.length === 0) {
      setPostsByAccount(new Map());
      return;
    }
    setLoadingPosts(true);
    try {
      const nextMap = new Map<string, UserPostRecord[]>();
      await Promise.allSettled(
        accountIds.map(async (accountId) => {
          try {
            const ws = await apiFetchUserWorkspace(accountId);
            nextMap.set(accountId, sortRealPostsByPriority(ws.posts));
          } catch {
            nextMap.set(accountId, []);
          }
        }),
      );
      setPostsByAccount(nextMap);
    } finally {
      setLoadingPosts(false);
    }
  }, [userIdsKey]);

  useEffect(() => {
    void loadAllUserRealPosts();
  }, [loadAllUserRealPosts]);

  const toggleUserChecked = (accountId: string, checked: boolean) => {
    updateDraft((prev) => {
      const next = new Set(prev.concurrencyDraft.selectedAccountIds);
      if (checked) {
        next.add(accountId);
      } else {
        next.delete(accountId);
      }
      return {
        ...prev,
        concurrencyDraft: {
          ...prev.concurrencyDraft,
          selectedAccountIds: Array.from(next),
        },
      };
    });
  };

  const updateUserMountedTask = async (
    user: WorkbenchUserAccount,
    patch: Partial<MountedTaskConfig>,
  ) => {
    const nextTask: MountedTaskConfig = {
      ...user.mountedTask,
      ...patch,
    };
    upsertUserInState({ ...user, mountedTask: nextTask });
    try {
      const saved = await apiUpdateUser(user.accountId, { mounted_task: nextTask });
      upsertUserInState(saved);
    } catch {
      // keep optimistic state if offline
    }
  };

  const handleApplyLoadPreset = (preset: LoadPresetKey) => {
    const allIds = users.map((u) => u.accountId);
    if (preset === "smoke") {
      updateDraft((p) => ({
        ...p,
        concurrencyDraft: {
          ...p.concurrencyDraft,
          selectedAccountIds: allIds.slice(0, 2),
          roundsPerUser: 1,
          mode: "BURST",
        },
      }));
      return;
    }
    if (preset === "standard") {
      updateDraft((p) => ({
        ...p,
        concurrencyDraft: {
          ...p.concurrencyDraft,
          selectedAccountIds: allIds,
          roundsPerUser: 1,
          mode: "BURST",
        },
      }));
      return;
    }
    updateDraft((p) => ({
      ...p,
      concurrencyDraft: {
        ...p.concurrencyDraft,
        selectedAccountIds: allIds,
        roundsPerUser: 3,
        mode: "RAMP_UP",
        rampIntervalMs: 120,
      },
    }));
  };

  const handleApplyCoalescingTemplate = async () => {
    const targets =
      selectedSet.size > 0 ? users.filter((u) => selectedSet.has(u.accountId)) : users;
    const nextFallbackSet = new Set(manualFallbackAccounts);
    for (const u of targets) {
      nextFallbackSet.add(u.accountId);
    }
    setManualFallbackAccounts(nextFallbackSet);
    updateDraft((p) => ({
      ...p,
      concurrencyDraft: {
        ...p.concurrencyDraft,
        selectedAccountIds: targets.map((u) => u.accountId),
        mode: "BURST",
      },
    }));
    await Promise.allSettled(
      targets.map((u) =>
        updateUserMountedTask(u, {
          workflow_kind: "TTS_SYNTHESIZE_PUBLIC",
          target_cache_domain: "PUBLIC",
          sample_pack_id: CONCURRENCY_FALLBACK_PACK_ID,
        }),
      ),
    );
  };

  const handleRandomAssignWorkflows = async () => {
    setManualFallbackAccounts(new Set());
    const updates = users.map((u) => {
      const wf = pickRandomDifferent(MOUNTED_WORKFLOW_KINDS, u.mountedTask.workflow_kind);
      const realPosts = postsByAccount.get(u.accountId) ?? [];
      const currentSampleId = resolveEffectiveSampleId(u, realPosts, new Set());
      const nextSampleId =
        realPosts.length > 0
          ? pickRandomDifferent(
              realPosts.map((p) => toUserPostSampleId(p.post_id)),
              currentSampleId,
            )
          : CONCURRENCY_FALLBACK_PACK_ID;
      return updateUserMountedTask(u, {
        workflow_kind: wf,
        sample_pack_id: nextSampleId,
        target_cache_domain: wf === "TTS_SYNTHESIZE_PRIVATE" ? "PRIVATE" : "PUBLIC",
      });
    });
    await Promise.allSettled(updates);
  };

  const handleFireConcurrency = async () => {
    const selectedUsers = users.filter((u) => selectedSet.has(u.accountId));
    if (selectedUsers.length === 0) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setPlannedTotal(selectedUsers.length * conc.roundsPerUser);
    setOutcomes([]);
    setCircuitTripped(false);
    setLastReportRunId(null);
    const runStartMs = performance.now();
    const collected: ConcurrencyRunUserOutcome[] = [];
    const selectedSampleIdByAccount = new Map<string, string>();
    for (const u of selectedUsers) {
      const realPosts = postsByAccount.get(u.accountId) ?? [];
      selectedSampleIdByAccount.set(
        u.accountId,
        resolveEffectiveSampleId(u, realPosts, manualFallbackAccounts),
      );
    }

    try {
      const summary = await executeMultiUserConcurrencyRun({
        selectedUsers,
        roundsPerUser: conc.roundsPerUser,
        mode: conc.mode,
        rampIntervalMs: conc.rampIntervalMs,
        maxBudgetCny: conc.maxBudgetCny,
        abortController: controller,
        postsByAccount,
        selectedSampleIdByAccount,
        onOutcome: (outcome, tripped) => {
          collected.push(outcome);
          setOutcomes((prev) => [...prev, outcome]);
          setElapsedMs(Math.max(1, Math.round(performance.now() - runStartMs)));
          if (tripped) {
            setCircuitTripped(true);
          }
        },
      });
      setElapsedMs(summary.elapsedMs);
      setCircuitTripped(summary.circuitTripped);
      await refreshUsers().catch(() => undefined);
      await loadAllUserRealPosts().catch(() => undefined);
      const recorded = await recordConcurrencyLoadReport({
        actorAccount: activeAccount,
        mode: conc.mode,
        outcomes: collected,
        elapsedMs: summary.elapsedMs,
        circuitTripped: summary.circuitTripped,
        maxBudgetCny: conc.maxBudgetCny,
      });
      if (recorded) {
        setLastReportRunId(recorded.run_id);
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleClearOutcomes = () => {
    setOutcomes([]);
    setElapsedMs(0);
    setPlannedTotal(0);
    setCircuitTripped(false);
    setLastReportRunId(null);
  };

  const liveOkCount = outcomes.filter((o) => o.httpStatus === 200).length;
  const liveErrCount = outcomes.length - liveOkCount;
  const totalRequestsPreview = selectedSet.size * conc.roundsPerUser;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Zap aria-hidden="true" className="size-4 text-primary" />
              多用户并发压测
            </CardTitle>
            <CardDescription>
              使用测试账号并行压测真实贴文或同帖公开缓存合流，实测吞吐、P95
              延迟、缓存省流与配额熔断。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={running || loadingPosts}
              onClick={() => {
                void loadAllUserRealPosts();
              }}
            >
              <RefreshCw
                aria-hidden="true"
                className={`mr-1.5 size-3.5 ${loadingPosts ? "animate-spin" : ""}`}
              />
              刷新真实贴文
            </Button>

            {outcomes.length > 0 && !running && (
              <Button type="button" variant="outline" size="sm" onClick={handleClearOutcomes}>
                <Trash2 aria-hidden="true" className="mr-1.5 size-3.5" />
                清空结果
              </Button>
            )}

            {running ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => abortRef.current?.abort()}
              >
                <Square aria-hidden="true" className="mr-1.5 size-3.5" />
                停止并发压测
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={selectedSet.size === 0}
                onClick={() => {
                  void handleFireConcurrency();
                }}
              >
                <Flame aria-hidden="true" className="mr-1.5 size-3.5" />
                开始压测（{totalRequestsPreview} 次请求）
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <ConcurrencyPresetToolbar
          running={running}
          hasUsers={users.length > 0}
          onApplyPreset={handleApplyLoadPreset}
          onApplyCoalescing={() => {
            void handleApplyCoalescingTemplate();
          }}
          onRandomAssign={() => {
            void handleRandomAssignWorkflows();
          }}
        />

        {running && (
          <ConcurrencyProgressBanner
            completed={outcomes.length}
            planned={plannedTotal}
            okCount={liveOkCount}
            errCount={liveErrCount}
            elapsedMs={elapsedMs}
          />
        )}

        {lastReportRunId && !running && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-ok/25 bg-ok-soft px-3.5 py-2 text-xs">
            <span className="text-ink">并发压测报告已保存至测试报告中心</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openReportCenter(lastReportRunId)}
            >
              查看压测报告
              <ArrowRight aria-hidden="true" className="size-3" />
            </Button>
          </div>
        )}

        {circuitTripped && (
          <Alert variant="destructive">
            <AlertTitle>已触发单轮费用上限保护</AlertTitle>
            <AlertDescription>
              本轮并发累计费用已达到预设上限 ¥{conc.maxBudgetCny.toFixed(2)}
              ，后续排队请求已自动停止。
            </AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 rounded-[8px] border border-rule bg-paper-2/60 p-3.5 sm:grid-cols-4">
          <div className="space-y-1">
            <Label className="text-xs">并发发起方式</Label>
            <Select
              value={conc.mode}
              onValueChange={(v) =>
                updateDraft((p) => ({
                  ...p,
                  concurrencyDraft: { ...p.concurrencyDraft, mode: v as "BURST" | "RAMP_UP" },
                }))
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="BURST">瞬时同时发起</SelectItem>
                <SelectItem value="RAMP_UP">按间隔逐步发起</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="conc-ramp-ms" className="text-xs">
              递增间隔（毫秒）
            </Label>
            <Input
              id="conc-ramp-ms"
              type="number"
              min={10}
              disabled={conc.mode !== "RAMP_UP"}
              value={conc.rampIntervalMs}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  concurrencyDraft: {
                    ...p.concurrencyDraft,
                    rampIntervalMs: Math.max(10, Number(e.target.value) || 120),
                  },
                }))
              }
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="conc-rounds" className="text-xs">
              每账号连续轮数（1 至 10）
            </Label>
            <Input
              id="conc-rounds"
              type="number"
              min={1}
              max={10}
              value={conc.roundsPerUser}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  concurrencyDraft: {
                    ...p.concurrencyDraft,
                    roundsPerUser: Math.min(10, Math.max(1, Number(e.target.value) || 1)),
                  },
                }))
              }
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="conc-budget" className="text-xs">
              单轮费用上限（元）
            </Label>
            <Input
              id="conc-budget"
              type="number"
              step="0.5"
              min={0.01}
              value={conc.maxBudgetCny}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  concurrencyDraft: {
                    ...p.concurrencyDraft,
                    maxBudgetCny: Math.max(0.01, Number(e.target.value) || 5.0),
                  },
                }))
              }
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="overflow-hidden rounded-[8px] border border-rule">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-2 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="conc-select-all"
                  checked={users.length > 0 && selectedSet.size === users.length}
                  onCheckedChange={(checked) => {
                    updateDraft((p) => ({
                      ...p,
                      concurrencyDraft: {
                        ...p.concurrencyDraft,
                        selectedAccountIds: checked === true ? users.map((u) => u.accountId) : [],
                      },
                    }));
                  }}
                />
                <Label htmlFor="conc-select-all" className="cursor-pointer text-xs font-semibold">
                  全选测试账号（
                  <span className="measured">
                    {selectedSet.size}/{users.length}
                  </span>
                  ）
                </Label>
              </div>
              {realPostAccountIds.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={running}
                  onClick={() => {
                    updateDraft((p) => ({
                      ...p,
                      concurrencyDraft: {
                        ...p.concurrencyDraft,
                        selectedAccountIds: realPostAccountIds,
                      },
                    }));
                  }}
                >
                  仅选含真实贴文账号（{realPostAccountIds.length}）
                </Button>
              )}
            </div>
            <span className="text-ink-muted">切换场景或压测数据将自动保存</span>
          </div>

          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 px-2">参与</TableHead>
                <TableHead className="px-1.5">测试账号与所属区域</TableHead>
                <TableNumHead className="px-1.5">可用时长</TableNumHead>
                <TableHead className="px-1.5">测试场景</TableHead>
                <TableHead className="px-1.5">压测数据（优先真实贴文）</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => {
                const checked = selectedSet.has(u.accountId);
                const realPosts = postsByAccount.get(u.accountId) ?? [];
                const effectiveSampleId = resolveEffectiveSampleId(
                  u,
                  realPosts,
                  manualFallbackAccounts,
                );
                const usingRealPost = effectiveSampleId.startsWith(USER_POST_SAMPLE_PREFIX);
                const isExhausted = u.remainingQuotaMs <= 0;

                return (
                  <TableRow
                    key={u.accountId}
                    data-state={checked ? "selected" : undefined}
                    className={checked ? "" : "opacity-60"}
                  >
                    <TableCell className="px-2 py-1.5">
                      <Checkbox
                        checked={checked}
                        aria-label={`勾选账号 ${u.email}`}
                        onCheckedChange={(c) => toggleUserChecked(u.accountId, c === true)}
                      />
                    </TableCell>
                    <TableCell className="max-w-[210px] px-1.5 py-1.5 whitespace-normal">
                      <div className="text-xs font-medium leading-snug text-ink">{u.username}</div>
                      <div className="text-[11px] text-ink-muted break-all">
                        {u.email} · {REGION_LABELS[u.homeRegion]} ·{" "}
                        {TIER_LABELS[u.subscriptionTier]}
                      </div>
                    </TableCell>
                    <TableNumCell
                      className={`px-1.5 py-1.5 text-[11px] ${
                        isExhausted ? "font-medium text-bad" : "text-ink-2"
                      }`}
                    >
                      {formatReadableDurationMs(u.remainingQuotaMs)}
                    </TableNumCell>
                    <TableCell className="px-1.5 py-1.5">
                      <Select
                        value={u.mountedTask.workflow_kind}
                        onValueChange={(v) => {
                          void updateUserMountedTask(u, {
                            workflow_kind: v as MountedWorkflowKind,
                          });
                        }}
                      >
                        <SelectTrigger size="sm" className="w-48 max-w-full text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper">
                          {MOUNTED_WORKFLOW_KINDS.map((k) => (
                            <SelectItem key={k} value={k}>
                              {WORKFLOW_HUMAN_LABELS[k]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="px-1.5 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <Select
                          value={effectiveSampleId}
                          onValueChange={(v) => {
                            setManualFallbackAccounts((prev) => {
                              const next = new Set(prev);
                              if (v === CONCURRENCY_FALLBACK_PACK_ID) {
                                next.add(u.accountId);
                              } else {
                                next.delete(u.accountId);
                              }
                              return next;
                            });
                            void updateUserMountedTask(u, { sample_pack_id: v });
                          }}
                        >
                          <SelectTrigger size="sm" className="w-60 max-w-full text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent position="popper">
                            {realPosts.map((post) => (
                              <SelectItem
                                key={post.post_id}
                                value={toUserPostSampleId(post.post_id)}
                              >
                                {formatRealPostOptionLabel(post)}
                              </SelectItem>
                            ))}
                            <SelectItem value={CONCURRENCY_FALLBACK_PACK_ID}>
                              兜底测试样本 · {CONCURRENCY_FALLBACK_PACK?.title ?? "中文技术讨论帖"}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        <Badge
                          variant={usingRealPost ? "ok" : "secondary"}
                          className="shrink-0 text-[10px]"
                        >
                          {usingRealPost ? "真实数据" : "兜底样本"}
                        </Badge>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        {outcomes.length > 0 && (
          <ConcurrencyMetricsAndOutcomes
            outcomes={outcomes}
            elapsedMs={elapsedMs}
            circuitTripped={circuitTripped}
          />
        )}
      </CardContent>
    </Card>
  );
}
