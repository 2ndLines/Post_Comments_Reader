import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
  TableNumCell,
  TableNumHead,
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
  type RouteSimulationRow,
  type RoutingPolicyConfig,
  SUBSCRIPTION_TIERS,
  type SubscriptionTier,
} from "@/types/workbench";
import {
  ArrowRight,
  Calculator,
  ChevronDown,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

const DEFAULT_ROUTING_POLICY: RoutingPolicyConfig = {
  t_hedge_ms: 650,
  usd_to_cny_rate: 7.2,
  max_run_budget_cny: 5.0,
  free_tier_prefer_macos_offline: true,
  public_domain_whitelist: ["www.reddit.com", "news.ycombinator.com", "v2ex.com"],
};

interface SimulationPreset {
  readonly label: string;
  readonly charCount: number;
  readonly sliceCount: number;
  readonly hitRatePct: number;
}

const SIMULATION_PRESETS: readonly SimulationPreset[] = [
  { label: "短帖冷启动（0% 命中）", charCount: 600, sliceCount: 6, hitRatePct: 0 },
  { label: "标准热帖（50% 命中）", charCount: 1200, sliceCount: 10, hitRatePct: 50 },
  { label: "爆款复用（85% 命中）", charCount: 2400, sliceCount: 18, hitRatePct: 85 },
];

function resolveCandidateDisplayName(vendorId: string, displayName: string): string {
  const mapped = formatVendorHumanName(vendorId);
  return mapped !== vendorId ? mapped : displayName || mapped;
}

function findPrimaryCandidate(result: RouteSimulationResponse): RouteSimulationRow | null {
  return (
    result.candidates.find((c) => c.vendor_id === result.primary_vendor_id) ??
    result.candidates[0] ??
    null
  );
}

function getCandidateRowClass(row: RouteSimulationRow, primaryVendorId: string): string {
  if (row.vendor_id === primaryVendorId) {
    return "bg-cool-soft/35";
  }
  if (!row.eligible) {
    return "opacity-60";
  }
  return "";
}

function RoutingSimulationResultBlock({
  result,
  onClear,
}: {
  result: RouteSimulationResponse;
  onClear: () => void;
}) {
  const primaryRow = findPrimaryCandidate(result);
  const savingPct =
    primaryRow && primaryRow.single_post_raw_cost_cny > 0
      ? ((primaryRow.single_post_saved_cny / primaryRow.single_post_raw_cost_cny) * 100).toFixed(0)
      : "0";

  return (
    <div className="space-y-4 border-t border-rule pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-medium text-ink">
          测算结论（{REGION_LABELS[result.region_code]} · {TIER_LABELS[result.subscription_tier]}）
        </div>
        <Button type="button" variant="outline" size="xs" onClick={onClear}>
          <Trash2 aria-hidden="true" className="size-3" />
          清空测算结果
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
          <div className="text-[11px] text-ink-muted">推荐主 / 备线路</div>
          <div className="mt-1 text-xs font-semibold text-ink">
            {formatVendorHumanName(result.primary_vendor_id)}
          </div>
          <div className="mt-0.5 text-[11px] text-ink-muted">
            备：{formatVendorHumanName(result.secondary_vendor_id)}
          </div>
        </div>

        <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
          <div className="text-[11px] text-ink-muted">主线路单帖净成本</div>
          <div className="measured mt-1 text-base font-semibold text-ink">
            ¥{primaryRow ? primaryRow.single_post_net_cost_cny.toFixed(4) : "0.0000"}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ok">
            较原价省 {savingPct}%（¥{primaryRow ? primaryRow.single_post_saved_cny.toFixed(4) : "0"}
            ）
          </div>
        </div>

        <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
          <div className="text-[11px] text-ink-muted">万帖预估净成本</div>
          <div className="measured mt-1 text-base font-semibold text-cool">
            ¥{primaryRow ? primaryRow.ten_k_posts_net_cost_cny.toFixed(2) : "0.00"}
          </div>
          <div className="measured mt-0.5 text-[11px] text-ink-muted">
            约 ${primaryRow ? primaryRow.ten_k_posts_net_cost_usd.toFixed(2) : "0.00"}（汇率{" "}
            {result.usd_to_cny_rate}）
          </div>
        </div>

        <div className="rounded-[8px] border border-rule bg-paper-2/70 p-3">
          <div className="text-[11px] text-ink-muted">预期缓存命中率</div>
          <div className="measured mt-1 text-base font-semibold text-ink">
            {result.expected_cache_hit_rate_pct}%
          </div>
          <div className="mt-0.5 text-[11px] text-ink-muted">
            共评估 {result.candidates.length} 条候选线路
          </div>
        </div>
      </div>

      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="px-1.5">语音供应商</TableHead>
            <TableHead className="px-1.5">服务类型与区域</TableHead>
            <TableHead className="px-1.5">线路角色</TableHead>
            <TableNumHead className="px-1.5">单帖原价</TableNumHead>
            <TableNumHead className="px-1.5">单帖净成本与节省</TableNumHead>
            <TableNumHead className="px-1.5">万帖净成本</TableNumHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {result.candidates.map((row) => (
            <TableRow
              key={row.vendor_id}
              data-state={row.vendor_id === result.primary_vendor_id ? "selected" : undefined}
              className={getCandidateRowClass(row, result.primary_vendor_id)}
            >
              <TableCell className="px-1.5 py-2 text-xs font-medium whitespace-normal text-ink">
                {resolveCandidateDisplayName(row.vendor_id, row.display_name)}
              </TableCell>
              <TableCell className="px-1.5 py-2 text-[11px] text-ink-2">
                {(TTS_CATEGORY_LABELS as Readonly<Record<string, string>>)[row.vendor_category] ??
                  "本机离线语音"}{" "}
                · {REGION_LABELS[row.region]}
              </TableCell>
              <TableCell className="px-1.5 py-2">
                <Badge
                  variant={row.vendor_id === result.primary_vendor_id ? "cool" : "outline"}
                  className="text-[11px]"
                >
                  {formatRouteRoleLabel(row.role_in_chain)}
                </Badge>
              </TableCell>
              <TableNumCell className="px-1.5 py-2 text-[11px] text-ink-muted">
                ¥{row.single_post_raw_cost_cny.toFixed(4)}
              </TableNumCell>
              <TableNumCell className="px-1.5 py-2 text-[11px] whitespace-normal">
                <span className="font-medium text-ink">
                  ¥{row.single_post_net_cost_cny.toFixed(4)}
                </span>{" "}
                <span className="text-ok">（省 ¥{row.single_post_saved_cny.toFixed(4)}）</span>
              </TableNumCell>
              <TableNumCell className="px-1.5 py-2 text-[11px] text-ink">
                ¥{row.ten_k_posts_net_cost_cny.toFixed(2)} / $
                {row.ten_k_posts_net_cost_usd.toFixed(2)}
              </TableNumCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function GlobalRoutingPolicyDrawer(props: {
  policy: RoutingPolicyConfig;
  whitelistText: string;
  open: boolean;
  busy: boolean;
  onOpenChange: (next: boolean) => void;
  onPolicyChange: (updater: (prev: RoutingPolicyConfig) => RoutingPolicyConfig) => void;
  onWhitelistChange: (text: string) => void;
  onSave: () => void;
  onReset: () => void;
}) {
  const { policy, whitelistText, open, busy } = props;
  const domainCount = whitelistText
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean).length;

  return (
    <Card>
      <Collapsible open={open} onOpenChange={props.onOpenChange}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full flex-wrap items-center justify-between gap-2 px-5 py-3.5 text-left transition-colors hover:bg-paper-2/60"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <SlidersHorizontal aria-hidden="true" className="size-4 text-ink-muted" />
              <span className="font-semibold text-ink">全局路由与缓存策略配置</span>
              <Badge variant="outline" className="measured text-[11px]">
                切换等待 {policy.t_hedge_ms} ms
              </Badge>
              <Badge variant="outline" className="measured text-[11px]">
                汇率 1:{policy.usd_to_cny_rate}
              </Badge>
              <Badge variant="outline" className="text-[11px]">
                免费版：{policy.free_tier_prefer_macos_offline ? "优先本机语音" : "允许云端"}
              </Badge>
              <Badge variant="secondary" className="measured text-[11px]">
                公开白名单 {domainCount} 个域名
              </Badge>
            </div>
            <ChevronDown
              aria-hidden="true"
              className={`size-4 text-ink-muted transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <CardContent className="space-y-4 border-t border-rule pt-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1.5">
                <Label htmlFor="rt-hedge" className="text-xs">
                  备用线路切换等待（毫秒）
                </Label>
                <Input
                  id="rt-hedge"
                  type="number"
                  min={100}
                  value={policy.t_hedge_ms}
                  onChange={(e) =>
                    props.onPolicyChange((p) => ({
                      ...p,
                      t_hedge_ms: Math.max(100, Number(e.target.value) || 650),
                    }))
                  }
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="rt-rate" className="text-xs">
                  美元兑人民币汇率
                </Label>
                <Input
                  id="rt-rate"
                  type="number"
                  step="0.05"
                  value={policy.usd_to_cny_rate}
                  onChange={(e) =>
                    props.onPolicyChange((p) => ({
                      ...p,
                      usd_to_cny_rate: Number(e.target.value) || 7.2,
                    }))
                  }
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="rt-budget" className="text-xs">
                  单轮压测费用上限（元）
                </Label>
                <Input
                  id="rt-budget"
                  type="number"
                  step="0.5"
                  value={policy.max_run_budget_cny}
                  onChange={(e) =>
                    props.onPolicyChange((p) => ({
                      ...p,
                      max_run_budget_cny: Number(e.target.value) || 5.0,
                    }))
                  }
                  className="font-mono text-xs"
                />
              </div>

              <div className="flex items-center justify-between self-end rounded-md bg-paper-2 px-3 py-2">
                <Label htmlFor="rt-free-mac" className="text-xs">
                  免费版优先本机语音
                </Label>
                <Switch
                  id="rt-free-mac"
                  checked={policy.free_tier_prefer_macos_offline}
                  onCheckedChange={(v) =>
                    props.onPolicyChange((p) => ({ ...p, free_tier_prefer_macos_offline: v }))
                  }
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rt-whitelist" className="text-xs">
                公开共享缓存网站域名（逗号分隔）
              </Label>
              <Input
                id="rt-whitelist"
                value={whitelistText}
                onChange={(e) => props.onWhitelistChange(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-rule pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={props.onReset}
              >
                <RotateCcw aria-hidden="true" className="mr-1.5 size-3.5" />
                恢复默认策略
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={props.onSave}>
                <Save aria-hidden="true" className="mr-1.5 size-3.5" />
                保存路由策略
              </Button>
            </div>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

export function RoutingSimulatorPanel() {
  const { activeAccount, openReportCenter } = useWorkbench();
  const [policy, setPolicy] = useState<RoutingPolicyConfig>(DEFAULT_ROUTING_POLICY);
  const [whitelistText, setWhitelistText] = useState(
    DEFAULT_ROUTING_POLICY.public_domain_whitelist.join(", "),
  );
  const [policyOpen, setPolicyOpen] = useState(false);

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
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Calculator aria-hidden="true" className="size-4 text-primary" />
                线路选择与降本仿真测算
              </CardTitle>
              <CardDescription>
                按区域、会员档位与预期缓存命中率对比各候选语音厂商的单帖及万帖净成本。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {SIMULATION_PRESETS.map((preset) => (
                <Button
                  key={preset.label}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setSimCharCount(preset.charCount);
                    setSimSliceCount(preset.sliceCount);
                    setSimHitRatePct(preset.hitRatePct);
                  }}
                >
                  {preset.label}
                </Button>
              ))}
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

          <div className="grid gap-3 rounded-[8px] border border-rule bg-paper-2/60 p-3.5 sm:grid-cols-6">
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
                className="font-mono text-xs"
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
                className="font-mono text-xs"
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
                  setSimHitRatePct(Math.min(100, Math.max(0, Number(e.target.value) || 0)))
                }
                className="font-mono text-xs"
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
        </CardContent>
      </Card>

      <GlobalRoutingPolicyDrawer
        policy={policy}
        whitelistText={whitelistText}
        open={policyOpen}
        busy={busy !== null}
        onOpenChange={setPolicyOpen}
        onPolicyChange={setPolicy}
        onWhitelistChange={setWhitelistText}
        onSave={() => {
          void handleSavePolicy();
        }}
        onReset={() => {
          void handleResetDefaultPolicy();
        }}
      />
    </div>
  );
}
