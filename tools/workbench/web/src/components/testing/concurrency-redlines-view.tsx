import { MultiUserConcurrencyPanel } from "@/components/routing/multi-user-concurrency-panel";
import { RoutingSimulatorPanel } from "@/components/routing/routing-simulator-panel";
import { AppleSegmented } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useWorkbench } from "@/context/workbench-context";
import { apiListReportRuns, apiRunSecurityRedlinesSuite } from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import { VERDICT_LABELS } from "@/lib/report-recorder";
import { formatCheckHumanLabel } from "@/lib/ui-labels";
import { useUrlQueryParam } from "@/lib/url-state";
import type { GateCheckItem, GateVerdict, TestRunRecord } from "@/types/workbench";
import { ArrowRight, Play, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type TestingSubTab = "concurrency" | "redlines" | "routing";

const SUBTAB_OPTIONS: ReadonlyArray<{ value: TestingSubTab; label: string }> = [
  { value: "concurrency", label: "多用户并发压测" },
  { value: "redlines", label: "安全与合规红线套件" },
  { value: "routing", label: "路由策略与降本仿真" },
];

const REDLINE_SPEC_PREVIEW: ReadonlyArray<{
  title: string;
  detail: string;
  expectedStandard: string;
}> = [
  {
    title: "私密音频跨账号访问拦截",
    detail: "其他账号尝试读取私密帖子音频时拒绝访问",
    expectedStandard: "跨账号读取被拦截",
  },
  {
    title: "跨区域登录凭证隔离拦截",
    detail: "中国内地与海外通用账号凭证互不混用，跨区请求予以拦截",
    expectedStandard: "跨区域访问被拦截",
  },
  {
    title: "同语种原文防改写保护",
    detail: "同语种原帖与评论正文被改动时拒绝合成",
    expectedStandard: "正文改动被拦截",
  },
  {
    title: "配额耗尽自动转离线续播",
    detail: "可用时长不足时停止云端扣费，剩余句子转交本机语音续播",
    expectedStandard: "零超支并切换离线语音",
  },
  {
    title: "账号注销后私密数据清零",
    detail: "测试账号注销后，名下私密音频缓存与配额记录全部清空",
    expectedStandard: "私密缓存与账本无残留",
  },
];

const VERDICT_BADGE_MAP: Readonly<Record<GateVerdict, "ok" | "warn" | "destructive">> = {
  PASS: "ok",
  WARN: "warn",
  FAIL: "destructive",
};

const VERDICT_SORT_WEIGHT: Readonly<Record<GateVerdict, number>> = {
  FAIL: 0,
  WARN: 1,
  PASS: 2,
};

function sortChecksBySeverity(checks: readonly GateCheckItem[]): GateCheckItem[] {
  return [...checks].sort((a, b) => VERDICT_SORT_WEIGHT[a.status] - VERDICT_SORT_WEIGHT[b.status]);
}

function getVerdictAccentBar(status: GateVerdict): string {
  if (status === "FAIL") {
    return "bg-bad";
  }
  if (status === "WARN") {
    return "bg-warn";
  }
  return "bg-ok";
}

function getCheckRowTone(status: GateVerdict): string {
  if (status === "FAIL") {
    return "bg-bad-soft/45";
  }
  if (status === "WARN") {
    return "bg-warn-soft/35";
  }
  return "";
}

function formatRunTimeMs(tsMs: number): string {
  return new Date(tsMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function RedlineVerdictHero({ latestRun }: { latestRun: TestRunRecord }) {
  const passedCount = latestRun.gate_checks.filter((c) => c.status === "PASS").length;
  const totalCount = latestRun.gate_checks.length;
  const failedCount = latestRun.gate_checks.filter((c) => c.status === "FAIL").length;

  return (
    <div className="overflow-hidden rounded-[8px] border border-rule bg-paper-2/70">
      <div className={`h-1 w-full ${getVerdictAccentBar(latestRun.gate_status)}`} />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={VERDICT_BADGE_MAP[latestRun.gate_status]}>
              红线门禁：{VERDICT_LABELS[latestRun.gate_status]}
            </Badge>
            <span className="measured font-semibold text-ink">
              {passedCount} / {totalCount} 项通过
              {failedCount > 0 ? ` · ${failedCount} 项阻断` : ""}
            </span>
          </div>
          <p className="text-ink-2">{latestRun.summary_note}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-ink-muted">
          <div>
            <span>P95 延迟 </span>
            <span className="measured font-medium text-ink">
              {latestRun.metrics.p95_latency_ms} ms
            </span>
          </div>
          <div>
            <span>最近运行 </span>
            <span className="measured text-ink-2">{formatRunTimeMs(latestRun.created_at_ms)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SecurityRedlinesSuitePanel() {
  const { activeAccount, openReportCenter, refreshUsers } = useWorkbench();
  const activeAccountId = activeAccount.accountId;
  const [latestRun, setLatestRun] = useState<TestRunRecord | null>(null);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadLatestRedlineRun = useCallback(async () => {
    try {
      const list = await apiListReportRuns({
        kind: "SECURITY_REDLINES",
        actorAccountId: activeAccountId,
        limit: 1,
      });
      setLatestRun(list[0] ?? null);
    } catch {
      // ignore offline
    }
  }, [activeAccountId]);

  useEffect(() => {
    void loadLatestRedlineRun();
  }, [loadLatestRedlineRun]);

  const handleRunSuite = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const executed = await apiRunSecurityRedlinesSuite({ actorAccountId: activeAccountId });
      setLatestRun(executed);
      void refreshUsers().catch(() => undefined);
    } catch (err) {
      setErrorMsg(formatClientError(err, "安全红线套件执行失败"));
    } finally {
      setRunning(false);
    }
  };

  const orderedChecks = latestRun ? sortChecksBySeverity(latestRun.gate_checks) : [];

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck aria-hidden="true" className="size-4 text-signal" />
              安全与合规红线套件
            </CardTitle>
            <CardDescription>
              使用独立临时测试账号自动核验私密音频隔离、跨区访问拦截、同语种原文保护、配额熔断与账号注销清理。
            </CardDescription>
          </div>

          <div className="flex items-center gap-2">
            {latestRun && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openReportCenter(latestRun.run_id)}
              >
                在报告中心查看
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              disabled={running}
              onClick={() => {
                void handleRunSuite();
              }}
            >
              <Play aria-hidden="true" className="size-3.5" />
              {running ? "正在核验安全红线…" : "立即执行红线验证"}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorMsg && (
          <Alert variant="destructive">
            <AlertTitle>安全红线套件执行异常</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        )}

        {latestRun ? (
          <div className="space-y-4">
            <RedlineVerdictHero latestRun={latestRun} />

            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>检查项</TableHead>
                  <TableHead>实测结果</TableHead>
                  <TableHead>通过标准</TableHead>
                  <TableHead className="text-right">裁决</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orderedChecks.map((chk) => (
                  <TableRow key={chk.check_id} className={getCheckRowTone(chk.status)}>
                    <TableCell className="font-medium whitespace-normal text-ink">
                      {formatCheckHumanLabel(chk.check_id, chk.label)}
                    </TableCell>
                    <TableCell className="measured whitespace-normal text-ink-2">
                      {chk.observed}
                    </TableCell>
                    <TableCell className="measured whitespace-normal text-ink-muted">
                      {chk.threshold}
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant={VERDICT_BADGE_MAP[chk.status]}>
                        {VERDICT_LABELS[chk.status]}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-[8px] border border-rule bg-paper-2/60 px-4 py-3 text-xs text-ink-2">
              当前账号尚未执行安全红线套件。点击右上角「立即执行红线验证」开始全项自动核验。
            </div>
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>检查项</TableHead>
                  <TableHead>验证内容</TableHead>
                  <TableHead>通过标准</TableHead>
                  <TableHead className="text-right">状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {REDLINE_SPEC_PREVIEW.map((spec) => (
                  <TableRow key={spec.title}>
                    <TableCell className="font-medium whitespace-normal text-ink">
                      {spec.title}
                    </TableCell>
                    <TableCell className="whitespace-normal text-ink-2">{spec.detail}</TableCell>
                    <TableCell className="whitespace-normal text-ink-muted">
                      {spec.expectedStandard}
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant="secondary">待执行</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const VALID_SUBTABS: readonly TestingSubTab[] = ["concurrency", "redlines", "routing"];

export function ConcurrencyRedlinesView() {
  const [activeSubTab, setActiveSubTab] = useUrlQueryParam(
    "conc_tab",
    VALID_SUBTABS,
    "concurrency",
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium tracking-tight text-ink">并发压测与红线验证</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            批量并发压力测试、自动化安全合规门禁与多厂商成本仿真，所有执行结果自动归档至测试报告中心。
          </p>
        </div>

        <AppleSegmented
          layoutId="testing-subtab-switch"
          ariaLabel="并发压测与红线验证工具切换"
          value={activeSubTab}
          options={SUBTAB_OPTIONS}
          onValueChange={setActiveSubTab}
        />
      </div>

      {activeSubTab === "concurrency" && <MultiUserConcurrencyPanel />}
      {activeSubTab === "redlines" && <SecurityRedlinesSuitePanel />}
      {activeSubTab === "routing" && <RoutingSimulatorPanel />}
    </div>
  );
}
