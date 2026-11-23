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
import { ArrowRight, Flame, RefreshCw, Shuffle, Square, Trash2, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

  const handleRandomAssignWorkflows = async () => {
    const updates = users.map((u) => {
      const wf = pickRandomDifferent(MOUNTED_WORKFLOW_KINDS, u.mountedTask.workflow_kind);
      const realPosts = postsByAccount.get(u.accountId) ?? [];
      const currentSampleId = resolveEffectiveSampleId(u, realPosts, manualFallbackAccounts);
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
    setCircuitTripped(false);
    setLastReportRunId(null);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Zap className="size-4 text-primary" />
              多用户并发压测
            </CardTitle>
            <CardDescription>
              勾选参与压测的测试账号并指定测试场景与压测数据（优先使用各账号已采集/解析的真实贴文，无真实贴文时自动回退至唯一内置兜底样本）。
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

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={running}
              onClick={() => {
                void handleRandomAssignWorkflows();
              }}
            >
              <Shuffle className="mr-1.5 size-3.5" />
              随机分配测试场景
            </Button>

            {outcomes.length > 0 && !running && (
              <Button type="button" variant="outline" size="sm" onClick={handleClearOutcomes}>
                <Trash2 className="mr-1.5 size-3.5" />
                清空压测结果
              </Button>
            )}

            {running ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => abortRef.current?.abort()}
              >
                <Square className="mr-1.5 size-3.5" />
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
                <Flame className="mr-1.5 size-3.5" />
                开始并发压测（{selectedSet.size} 人 × {conc.roundsPerUser} 轮）
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {lastReportRunId && (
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

        <div className="grid gap-3 rounded-md bg-paper-2 p-3.5 sm:grid-cols-4">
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
            />
          </div>
        </div>

        <div className="border-t border-rule">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-2 px-3 py-2 text-xs">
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
            <span className="text-ink-muted">切换测试场景或测试样本将自动保存</span>
          </div>

          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 px-2">参与</TableHead>
                <TableHead className="px-1.5">测试账号与所属区域</TableHead>
                <TableHead className="px-1.5">可用时长</TableHead>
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
                return (
                  <TableRow key={u.accountId}>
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
                    <TableCell className="measured px-1.5 py-1.5 text-[11px]">
                      {formatReadableDurationMs(u.remainingQuotaMs)}
                    </TableCell>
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
          <ConcurrencyMetricsAndOutcomes outcomes={outcomes} elapsedMs={elapsedMs} />
        )}
      </CardContent>
    </Card>
  );
}

function ConcurrencyMetricsAndOutcomes(props: {
  outcomes: readonly ConcurrencyRunUserOutcome[];
  elapsedMs: number;
}) {
  const { outcomes, elapsedMs } = props;
  const sortedLatenciesMs = outcomes.map((o) => o.latencyMs).sort((a, b) => a - b);
  const p50Ms = computePercentileMs(sortedLatenciesMs, 50);
  const p95Ms = computePercentileMs(sortedLatenciesMs, 95);
  const p99Ms = computePercentileMs(sortedLatenciesMs, 99);
  const rps = elapsedMs > 0 ? (outcomes.length / (elapsedMs / 1000)).toFixed(2) : "0.00";

  let totalCacheHits = 0;
  let totalSlices = 0;
  let totalCostCny = 0;
  let totalSavedCny = 0;
  const statusDist: Record<string, number> = {};

  for (const o of outcomes) {
    totalCacheHits += o.cacheHits;
    totalSlices += o.totalSlices;
    totalCostCny += o.costCny;
    totalSavedCny += o.savedCostCny;
    const key = String(o.httpStatus);
    statusDist[key] = (statusDist[key] ?? 0) + 1;
  }
  const hitRatePct = totalSlices > 0 ? ((totalCacheHits / totalSlices) * 100).toFixed(1) : "0.0";

  return (
    <div className="space-y-4 border-t border-rule pt-4">
      <div className="console-seams grid-cols-2 sm:grid-cols-6">
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">每秒完成请求</div>
          <div className="measured mt-1 text-sm font-semibold text-ink">
            {rps} 次/秒（{elapsedMs} ms）
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">P50 / P95 / P99 延迟</div>
          <div className="mt-1 text-xs font-semibold text-ink">
            <span className="measured">
              {p50Ms} / {p95Ms} / {p99Ms}
            </span>{" "}
            ms
          </div>
          <div className="mt-0.5 text-[10px] text-ink-muted">
            达标线：热缓存 300 ms，冷启动 1500 ms
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">请求结果统计</div>
          <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
            {Object.entries(statusDist).map(([code, cnt]) => (
              <Badge key={code} variant={code === "200" ? "ok" : "destructive"}>
                <span className="measured">
                  {code === "200" ? `成功 ${cnt} 次` : `异常 ${code}：${cnt} 次`}
                </span>
              </Badge>
            ))}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">音频缓存命中率</div>
          <div className="measured mt-1 text-sm font-semibold text-cool">
            {hitRatePct}%（{totalCacheHits}/{totalSlices}）
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">累计实际支出</div>
          <div className="measured mt-1 text-xs font-semibold text-ink">
            {formatDualCurrencyFromCny(totalCostCny)}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">并发合并节省费用</div>
          <div className="measured mt-1 text-xs font-semibold text-ok">
            {formatDualCurrencyFromCny(totalSavedCny)}
          </div>
        </div>
      </div>

      <div className="max-h-[340px] overflow-y-auto border-t border-rule">
        <Table className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 px-1.5">序号</TableHead>
              <TableHead className="px-1.5">测试账号与区域档位</TableHead>
              <TableHead className="px-1.5">测试场景</TableHead>
              <TableHead className="px-1.5">请求结果</TableHead>
              <TableHead className="px-1.5">耗时</TableHead>
              <TableHead className="px-1.5">缓存命中</TableHead>
              <TableHead className="px-1.5">扣减时长与剩余额度</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {outcomes.map((o) => (
              <TableRow key={o.runSeq}>
                <TableCell className="measured px-1.5 py-1.5 text-[11px]">{o.runSeq}</TableCell>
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
                  <Badge
                    variant={o.httpStatus === 200 ? "ok" : "destructive"}
                    className="text-[11px]"
                  >
                    <span className="measured">
                      {o.httpStatus === 200 ? "成功" : `异常 ${o.httpStatus}`}
                    </span>
                  </Badge>
                </TableCell>
                <TableCell className="px-1.5 py-1.5 text-[11px]">
                  <span className="measured">{o.latencyMs}</span> ms
                </TableCell>
                <TableCell className="measured px-1.5 py-1.5 text-[11px]">
                  {o.cacheHits}/{o.totalSlices}
                </TableCell>
                <TableCell className="px-1.5 py-1.5 text-[11px] whitespace-normal">
                  <div className="measured">扣减 {(o.billedDurationMs / 1000).toFixed(1)} 秒</div>
                  <div className="measured text-ink-muted">
                    {o.remainingQuotaMsAfter !== null
                      ? `剩余 ${formatReadableDurationMs(o.remainingQuotaMsAfter)}`
                      : "未扣减"}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
