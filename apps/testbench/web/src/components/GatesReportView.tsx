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

function BudgetBar({ label, tier }: { readonly label: string; readonly tier: BudgetTierDto }) {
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
      <div className="measured text-[11px] text-ink-muted">Remaining: {display.remainingLabel}</div>
    </div>
  );
}

function GateRow({ gate }: { readonly gate: GateCheckDto }) {
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{gate.gate_id}</td>
      <td className="px-3 py-2 text-xs text-ink-2">{gate.detail}</td>
      <td className="num px-3 py-2 text-right font-mono text-xs">
        {gate.metric_value} / {gate.threshold}
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={gate.passed ? "ok" : "destructive"}>{gate.passed ? "PASS" : "FAIL"}</Badge>
      </td>
    </tr>
  );
}

function CanaryRow({ canary }: { readonly canary: MustFailCanaryDto }) {
  return (
    <tr className="border-b border-rule last:border-b-0">
      <td className="px-3 py-2 font-mono text-xs text-ink">{canary.fixture_id}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">{canary.expected_error_code}</td>
      <td className="px-3 py-2 font-mono text-xs text-ink-2">
        {canary.observed_error_code ?? "NONE"}
      </td>
      <td className="px-3 py-2 text-right">
        <Badge variant={canary.caught ? "ok" : "destructive"}>
          {canary.caught ? "CAUGHT" : "MISSED"}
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
  const catchPercent = Math.round(report.must_fail_catch_rate * 100);
  const attestationIssued = report.attestation_jws !== null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>Release Gates, Must-Fail Canaries &amp; Ed25519 JWS Attestation</CardTitle>
            <CardDescription>
              Suite <span className="font-mono">{report.suite_id}</span> · Region{" "}
              <span className="font-mono">{report.region}</span> · Report SHA-256{" "}
              <span className="measured">{report.report_sha256.slice(0, 16)}</span> · Duration{" "}
              <span className="measured">{report.duration_ms} ms</span>
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <EvidenceBadge level={report.evidence_level} />
            <select
              aria-label="Gate Suite"
              value={selectedSuite}
              onChange={(e) => onSelectSuite(e.target.value as GateSuiteName)}
              className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs text-ink"
            >
              <option value="smoke">smoke</option>
              <option value="nightly">nightly</option>
              <option value="release">release</option>
            </select>
            <Button size="sm" disabled={running} onClick={onRunGates}>
              {running ? "Running Suite..." : "Run Gate Suite"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">Must-Fail Canary Rejection</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-lg font-semibold text-ink">
                  {report.must_fail_caught_count} / {report.must_fail_canary_count}
                </span>
                <Badge variant={catchPercent === 100 ? "ok" : "destructive"}>{catchPercent}%</Badge>
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">Ed25519 JWS Attestation (EdDSA)</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-xs font-medium text-ink">
                  {report.attestation_sha256
                    ? `sha256:${report.attestation_sha256.slice(0, 14)}`
                    : "Unsigned / Denied"}
                </span>
                <Badge variant={attestationIssued ? "ok" : "secondary"}>
                  {attestationIssued ? "SIGNED EdDSA" : "NO KEY"}
                </Badge>
              </div>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">Suite Verdict</div>
              <div className="mt-1 flex items-center justify-between">
                <span className="measured text-xs font-medium text-ink">
                  git:{report.git_sha.slice(0, 10)}
                </span>
                <Badge variant={report.all_required_gates_passed ? "ok" : "destructive"}>
                  {report.all_required_gates_passed ? "ALL GATES PASSED" : "GATE BLOCKED"}
                </Badge>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <BudgetBar label="Run Budget Cap" tier={report.budget_snapshot.run} />
            <BudgetBar label="Suite Budget Cap" tier={report.budget_snapshot.suite} />
            <BudgetBar label="Daily Budget Cap" tier={report.budget_snapshot.day} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
              <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                <thead className="bg-paper-2 text-[11px] text-ink-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Gate</th>
                    <th className="px-3 py-2 font-medium">Detail</th>
                    <th className="px-3 py-2 text-right font-medium">Metric / Limit</th>
                    <th className="px-3 py-2 text-right font-medium">Status</th>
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
                    <th className="px-3 py-2 font-medium">Must-Fail Fixture</th>
                    <th className="px-3 py-2 font-medium">Expected</th>
                    <th className="px-3 py-2 font-medium">Observed</th>
                    <th className="px-3 py-2 text-right font-medium">Result</th>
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
