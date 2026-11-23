import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useWorkbench } from "@/context/workbench-context";
import {
  apiFetchRoutingConfig,
  apiSimulateRouting,
  apiUpdateRoutingConfig,
} from "@/lib/api-client";
import { formatClientError } from "@/lib/formatters";
import { recordCostSimulationReport } from "@/lib/report-recorder";
import {
  REGION_LABELS,
  TIER_LABELS,
  TTS_CATEGORY_LABELS,
  formatRouteRoleLabel,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import {
  REGION_CODES,
  type RegionCode,
  type RouteSimulationResponse,
  type RoutingPolicyConfig,
  SUBSCRIPTION_TIERS,
  type SubscriptionTier,
} from "@/types/workbench";
import { ArrowRight, Calculator, RotateCcw, Save, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

const DEFAULT_ROUTING_POLICY: RoutingPolicyConfig = {
  t_hedge_ms: 650,
  usd_to_cny_rate: 7.2,
  max_run_budget_cny: 5.0,
  free_tier_prefer_macos_offline: true,
  public_domain_whitelist: ["www.reddit.com", "news.ycombinator.com", "v2ex.com"],
};

function resolveCandidateDisplayName(vendorId: string, displayName: string): string {
  const mapped = formatVendorHumanName(vendorId);
  return mapped !== vendorId ? mapped : displayName || mapped;
}

function RoutingSimulationResultBlock({
  result,
  onClear,
}: {
  result: RouteSimulationResponse;
  onClear: () => void;
}) {
  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="default">
            主用线路：{formatVendorHumanName(result.primary_vendor_id)}
          </Badge>
          <Badge variant="secondary">
            备用线路：{formatVendorHumanName(result.secondary_vendor_id)}
          </Badge>
          <Badge variant="outline">预期缓存命中率：{result.expected_cache_hit_rate_pct}%</Badge>
        </div>
        <Button type="button" variant="outline" size="xs" onClick={onClear}>
          <Trash2 aria-hidden="true" className="size-3" />
          清空测算结果
        </Button>
      </div>
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="px-1.5">语音供应商</TableHead>
            <TableHead className="px-1.5">服务类型与区域</TableHead>
            <TableHead className="px-1.5">线路角色</TableHead>
            <TableHead className="px-1.5">单帖原价</TableHead>
            <TableHead className="px-1.5">单帖净成本与节省</TableHead>
            <TableHead className="px-1.5">万帖净成本</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {result.candidates.map((row) => (
            <TableRow key={row.vendor_id}>
              <TableCell className="px-1.5 py-2 text-xs font-medium whitespace-normal">
                {resolveCandidateDisplayName(row.vendor_id, row.display_name)}
              </TableCell>
              <TableCell className="px-1.5 py-2 text-[11px]">
                {(TTS_CATEGORY_LABELS as Readonly<Record<string, string>>)[row.vendor_category] ??
                  "本机离线语音"}{" "}
                · {REGION_LABELS[row.region]}
              </TableCell>
              <TableCell className="px-1.5 py-2">
                <Badge variant={row.eligible ? "cool" : "outline"} className="text-[11px]">
                  {formatRouteRoleLabel(row.role_in_chain)}
                </Badge>
              </TableCell>
              <TableCell className="measured px-1.5 py-2 text-[11px]">
                ¥{row.single_post_raw_cost_cny.toFixed(4)}
              </TableCell>
              <TableCell className="measured px-1.5 py-2 text-[11px] whitespace-normal">
                ¥{row.single_post_net_cost_cny.toFixed(4)}{" "}
                <span className="text-ok">（省 ¥{row.single_post_saved_cny.toFixed(4)}）</span>
              </TableCell>
              <TableCell className="measured px-1.5 py-2 text-[11px]">
                ¥{row.ten_k_posts_net_cost_cny.toFixed(2)} / $
                {row.ten_k_posts_net_cost_usd.toFixed(2)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function RoutingSimulatorPanel() {
  const { activeAccount, openReportCenter } = useWorkbench();
  const [policy, setPolicy] = useState<RoutingPolicyConfig>({
    t_hedge_ms: 650,
    usd_to_cny_rate: 7.2,
    max_run_budget_cny: 5.0,
    free_tier_prefer_macos_offline: true,
    public_domain_whitelist: ["www.reddit.com", "news.ycombinator.com", "v2ex.com"],
  });
  const [whitelistText, setWhitelistText] = useState(
    "www.reddit.com, news.ycombinator.com, v2ex.com",
  );

  const [simRegion, setSimRegion] = useState<RegionCode>("CN-Region");
  const [simTier, setSimTier] = useState<SubscriptionTier>("PRO");
  const [simCharCount, setSimCharCount] = useState(1200);
  const [simSliceCount, setSimSliceCount] = useState(10);
  const [simHitRatePct, setSimHitRatePct] = useState(50);
  const [simResult, setSimResult] = useState<RouteSimulationResponse | null>(null);
  const [lastReportRunId, setLastReportRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "sim" | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await apiFetchRoutingConfig();
      setPolicy(cfg);
      setWhitelistText(cfg.public_domain_whitelist.join(", "));
    } catch {
      // keep local defaults when offline
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSavePolicy = async () => {
    setBusy("save");
    setFeedback(null);
    try {
      const domains = whitelistText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const saved = await apiUpdateRoutingConfig({
        ...policy,
        public_domain_whitelist: domains,
      });
      setPolicy(saved);
      setFeedback({ kind: "ok", text: "路由切换策略、汇率与单轮费用上限已保存。" });
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "保存路由策略失败") });
    } finally {
      setBusy(null);
    }
  };

  const handleResetDefaultPolicy = async () => {
    setBusy("save");
    setFeedback(null);
    const defaults: RoutingPolicyConfig = {
      ...DEFAULT_ROUTING_POLICY,
      public_domain_whitelist: [...DEFAULT_ROUTING_POLICY.public_domain_whitelist],
    };
    setPolicy(defaults);
    setWhitelistText(defaults.public_domain_whitelist.join(", "));
    try {
      const saved = await apiUpdateRoutingConfig(defaults);
      setPolicy(saved);
      setWhitelistText(saved.public_domain_whitelist.join(", "));
      setFeedback({ kind: "ok", text: "已恢复默认路由策略、汇率与公开共享缓存域名列表。" });
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "恢复默认路由策略失败") });
    } finally {
      setBusy(null);
    }
  };

  const handleClearSimResult = () => {
    setSimResult(null);
    setLastReportRunId(null);
  };

  const handleSimulate = async () => {
    setBusy("sim");
    setFeedback(null);
    try {
      const res = await apiSimulateRouting({
        region_code: simRegion,
        subscription_tier: simTier,
        char_count: simCharCount,
        slice_count: simSliceCount,
        expected_cache_hit_rate_pct: simHitRatePct,
      });
      setSimResult(res);
      const recorded = await recordCostSimulationReport({
        actorAccount: activeAccount,
        charCount: simCharCount,
        sliceCount: simSliceCount,
        simulation: res,
      });
      if (recorded) {
        setLastReportRunId(recorded.run_id);
      }
    } catch (err) {
      setFeedback({ kind: "err", text: formatClientError(err, "路由成本测算失败") });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calculator className="size-4 text-primary" />
              路由策略与降本仿真
            </CardTitle>
            <CardDescription>
              设置备用线路切换等待时间、折算汇率与公开共享缓存域名范围，测算单帖与万帖语音成本。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => {
                void handleResetDefaultPolicy();
              }}
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              恢复默认策略
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => {
                void handleSavePolicy();
              }}
            >
              <Save className="mr-1.5 size-3.5" />
              保存路由策略
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {lastReportRunId && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-ok/25 bg-ok-soft px-3.5 py-2 text-xs">
            <span className="text-ink">成本测算报告已保存至测试报告中心</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openReportCenter(lastReportRunId)}
            >
              前往经营预算测算
              <ArrowRight aria-hidden="true" className="size-3" />
            </Button>
          </div>
        )}

        {feedback && (
          <Alert variant={feedback.kind === "err" ? "destructive" : "default"}>
            <AlertTitle>{feedback.kind === "err" ? "策略或测算异常" : "策略已保存"}</AlertTitle>
            <AlertDescription>{feedback.text}</AlertDescription>
          </Alert>
        )}

        <div className="grid gap-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="rt-hedge">备用线路切换等待（毫秒）</Label>
            <Input
              id="rt-hedge"
              type="number"
              min={100}
              value={policy.t_hedge_ms}
              onChange={(e) =>
                setPolicy((p) => ({
                  ...p,
                  t_hedge_ms: Math.max(100, Number(e.target.value) || 650),
                }))
              }
              className="font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rt-rate">美元兑人民币汇率</Label>
            <Input
              id="rt-rate"
              type="number"
              step="0.05"
              value={policy.usd_to_cny_rate}
              onChange={(e) =>
                setPolicy((p) => ({ ...p, usd_to_cny_rate: Number(e.target.value) || 7.2 }))
              }
              className="font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rt-budget">单轮压测费用上限（元）</Label>
            <Input
              id="rt-budget"
              type="number"
              step="0.5"
              value={policy.max_run_budget_cny}
              onChange={(e) =>
                setPolicy((p) => ({ ...p, max_run_budget_cny: Number(e.target.value) || 5.0 }))
              }
              className="font-mono text-xs"
            />
          </div>
          <div className="flex items-center justify-between self-end rounded-md bg-paper-2 px-3 py-2">
            <Label htmlFor="rt-free-mac" className="text-xs">
              免费版优先使用本机语音
            </Label>
            <Switch
              id="rt-free-mac"
              checked={policy.free_tier_prefer_macos_offline}
              onCheckedChange={(v) =>
                setPolicy((p) => ({ ...p, free_tier_prefer_macos_offline: v }))
              }
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="rt-whitelist">公开共享缓存网站域名（逗号分隔）</Label>
          <Input
            id="rt-whitelist"
            value={whitelistText}
            onChange={(e) => setWhitelistText(e.target.value)}
            className="font-mono text-xs"
          />
        </div>

        <div className="space-y-3 rounded-md bg-paper-2 p-3.5">
          <div className="grid gap-3 sm:grid-cols-6">
            <div className="space-y-1">
              <Label className="text-xs">测算区域</Label>
              <Select value={simRegion} onValueChange={(v) => setSimRegion(v as RegionCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {REGION_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {REGION_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">会员档位</Label>
              <Select value={simTier} onValueChange={(v) => setSimTier(v as SubscriptionTier)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {SUBSCRIPTION_TIERS.map((t) => (
                    <SelectItem key={t} value={t}>
                      {TIER_LABELS[t]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-chars" className="text-xs">
                单帖总字数
              </Label>
              <Input
                id="sim-chars"
                type="number"
                value={simCharCount}
                onChange={(e) => setSimCharCount(Math.max(50, Number(e.target.value) || 1200))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-slices" className="text-xs">
                单帖分句数
              </Label>
              <Input
                id="sim-slices"
                type="number"
                min={1}
                value={simSliceCount}
                onChange={(e) => setSimSliceCount(Math.max(1, Number(e.target.value) || 10))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="sim-hit" className="text-xs">
                预期缓存命中率（%）
              </Label>
              <Input
                id="sim-hit"
                type="number"
                min={0}
                max={100}
                value={simHitRatePct}
                onChange={(e) =>
                  setSimHitRatePct(Math.min(100, Math.max(0, Number(e.target.value) || 50)))
                }
              />
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                className="w-full"
                disabled={busy !== null}
                onClick={() => {
                  void handleSimulate();
                }}
              >
                {busy === "sim" ? "测算中…" : "开始成本测算"}
              </Button>
            </div>
          </div>

          {simResult && (
            <RoutingSimulationResultBlock result={simResult} onClear={handleClearSimResult} />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
