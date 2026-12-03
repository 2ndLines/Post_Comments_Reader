import { GATE_FULL_NAMES, REGION_LABELS, SUITE_LABELS, useT } from "@pcr/ui";
import { EvidenceBadge } from "@/components/EvidenceBadge.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { formatMicrosRatio } from "@/lib/testbench-helpers.ts";
import type {
  BudgetTierDto,
  GateCheckDto,
  GateSuiteName,
  GatesReportDto,
  MustFailCanaryDto,
} from "@/lib/testbench-types.ts";

interface GatesReportViewProps {
  readonly report: GatesReportDto;
  readonly running: boolean;
  readonly selectedSuite: GateSuiteName;
  readonly onSelectSuite: (suite: GateSuiteName) => void;
  readonly onRunGates: () => void;
}

const LEGACY_GATE_LABELS: Readonly<Record<string, string>> = {
  integrity_hash_verbatim: GATE_FULL_NAMES.G1,
  prompt_injection_defense: GATE_FULL_NAMES.G3,
  adjacent_voice_anticollision: GATE_FULL_NAMES.G6,
  loudness_true_peak_ceiling: GATE_FULL_NAMES.G11,
  asr_cer_ceiling: GATE_FULL_NAMES.G1,
  must_fail_canary_100pct: "必败反例拦截校验",
};

function resolveGateLabel(gateId: string): string {
  if (gateId in GATE_FULL_NAMES) {
    return GATE_FULL_NAMES[gateId as keyof typeof GATE_FULL_NAMES];
  }
  return LEGACY_GATE_LABELS[gateId] ?? gateId;
}

function BudgetBar({ label, tier }: { readonly label: string; readonly tier: BudgetTierDto }) {
  const t = useT(COMMON_ZH_CN);
  const display = formatMicrosRatio(tier.used_micros, tier.cap_micros);
  return (
    <div className="space-y-1.5 rounded-lg border border-rule bg-paper p-3">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-ink">{label}</span>
        <span className="measured text-ink-muted">
          {display.usedLabel} / {display.capLabel}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-paper-2">
        <div
          className={`h-full rounded-full ${display.percent >= 90 ? "bg-bad" : "bg-signal"}`}
          style={{ width: `${display.percent}%` }}
        />
      </div>
      <div className="measured text-[11px] text-ink-muted">
        {t("gates.budget_remaining")}
        {display.remainingLabel}
      </div>
    </div>
  );
}

function GateRow({ gate }: { readonly gate: GateCheckDto }) {
  const t = useT(COMMON_ZH_CN);
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 text-xs font-medium text-ink">{resolveGateLabel(gate.gate_id)}</td>
      <td className="px-3 py-2 text-xs text-ink-2">{gate.detail}</td>
      <td className="num px-3 py-2 text-right font-mono text-xs tabular-nums">
        {gate.metric_value} / {gate.threshold}
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={gate.passed ? "ok" : "destructive"}>
          {gate.passed ? t("status.pass") : t("status.fail")}
        </Badge>
      </td>
    </tr>
  );
}

function CanaryRow({ canary }: { readonly canary: MustFailCanaryDto }) {
  const t = useT(COMMON_ZH_CN);
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{canary.fixture_id}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">{canary.expected_error_code}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">
        {canary.observed_error_code ?? t("status.none")}
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={canary.caught ? "ok" : "destructive"}>
          {canary.caught ? t("status.caught") : t("status.missed")}
        </Badge>
      </td>
    </tr>
  );
}

export function GatesReportView({
  report,
  running,
  selectedSuite,
  onSelectSuite,
  onRunGates,
}: GatesReportViewProps) {
  const t = useT(COMMON_ZH_CN);
  const catchPercent = Math.round(report.must_fail_catch_rate * 100);
  const attestationIssued = report.attestation_jws !== null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("gates.title")}</CardTitle>
            <CardDescription>
              {t("gates.suite")} <span className="font-mono">{SUITE_LABELS[report.suite_id]}</span>{" "}
              · {t("gates.region")}{" "}
              <span className="font-mono">{REGION_LABELS[report.region]}</span> ·{" "}
              {t("gates.report_hash")}{" "}
              <span className="measured">{report.report_sha256.slice(0, 16)}</span> ·{" "}
              {t("gates.duration")}{" "}
              <span className="measured">
                {report.duration_ms} {t("timeline.unit_ms")}
              </span>
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <EvidenceBadge level={report.evidence_level} />
            <select
              aria-label={t("gates.suite_select_label")}
              value={selectedSuite}
              onChange={(e) => onSelectSuite(e.target.value as GateSuiteName)}
              className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              <option value="smoke">{t("suite.smoke")}</option>
              <option value="nightly">{t("suite.nightly")}</option>
              <option value="release">{t("suite.release")}</option>
            </select>
            <Button size="sm" disabled={running} onClick={onRunGates}>
              {running ? t("gates.btn_running") : t("gates.btn_run")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("gates.canary_card")}</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-lg font-semibold text-ink">
                  {report.must_fail_caught_count} / {report.must_fail_canary_count}
                </span>
                <Badge variant={catchPercent === 100 ? "ok" : "destructive"}>{catchPercent}%</Badge>
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("gates.attestation_card")}</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-xs font-medium text-ink">
                  {report.attestation_sha256
                    ? `${t("term.sha256")}：${report.attestation_sha256.slice(0, 14)}`
                    : t("gates.unsigned")}
                </span>
                <Badge variant={attestationIssued ? "ok" : "secondary"}>
                  {attestationIssued ? t("gates.signed") : t("gates.no_key")}
                </Badge>
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("gates.verdict_card")}</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-xs font-medium text-ink">
                  {t("term.git_sha")}：{report.git_sha.slice(0, 10)}
                </span>
                <Badge variant={report.all_required_gates_passed ? "ok" : "destructive"}>
                  {report.all_required_gates_passed ? t("gates.all_passed") : t("gates.blocked")}
                </Badge>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <BudgetBar label={t("gates.budget_run")} tier={report.budget_snapshot.run} />
            <BudgetBar label={t("gates.budget_suite")} tier={report.budget_snapshot.suite} />
            <BudgetBar label={t("gates.budget_day")} tier={report.budget_snapshot.day} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
              <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                <thead className="bg-paper-2 text-[11px] text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t("gates.col_gate")}</th>
                    <th className="px-3 py-2 font-medium">{t("gates.col_detail")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("gates.col_metric")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("gates.col_status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.gates.map((gate) => (
                    <GateRow key={gate.gate_id} gate={gate} />
                  ))}
                </tbody>
              </table>
            </div>

            <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
              <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                <thead className="bg-paper-2 text-[11px] text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t("gates.col_canary")}</th>
                    <th className="px-3 py-2 font-medium">{t("gates.col_expected")}</th>
                    <th className="px-3 py-2 font-medium">{t("gates.col_observed")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("gates.col_result")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.canaries.map((canary) => (
                    <CanaryRow key={canary.fixture_id} canary={canary} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
