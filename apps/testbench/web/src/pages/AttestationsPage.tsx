import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatEpochMsZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { ATTESTATIONS_ZH_CN } from "@/i18n/zh-CN/attestations.ts";
import {
  type GateStatusSummaryDto,
  type OpsTableColumns,
  type SignedGateAttestationV1Record,
  type TestbenchSuiteName,
  issueAttestationV1,
  queryAttestations,
  queryGateStatus,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DetailDrawer,
  GATE_FULL_NAMES,
  JsonViewer,
  REGION_LABELS,
  ResourceTable,
  SUITE_LABELS,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

function getVerdictLabel(
  conclusion: "pass" | "fail" | "incomplete",
  t: (k: keyof typeof ATTESTATIONS_ZH_CN) => string,
): string {
  if (conclusion === "pass") {
    return t("verdict.pass");
  }
  if (conclusion === "fail") {
    return t("verdict.fail");
  }
  return t("verdict.incomplete");
}

function getVerdictVariant(
  conclusion: "pass" | "fail" | "incomplete",
): "ok" | "destructive" | "warn" {
  if (conclusion === "pass") {
    return "ok";
  }
  if (conclusion === "fail") {
    return "destructive";
  }
  return "warn";
}

function checkCompactJwsFormat(jwsCompact: string): boolean {
  const parts = jwsCompact.split(".");
  return parts.length === 3 && parts.every((seg) => seg.length >= 4);
}

interface AttestationDetailDrawerProps {
  readonly selected: SignedGateAttestationV1Record | null;
  readonly tamperSimulated: boolean;
  readonly verifyMessage: string | null;
  readonly onClose: () => void;
  readonly onVerify: (record: SignedGateAttestationV1Record, tampered: boolean) => void;
  readonly t: (k: keyof typeof ATTESTATIONS_ZH_CN) => string;
}

function AttestationDetailDrawer({
  selected,
  tamperSimulated,
  verifyMessage,
  onClose,
  onVerify,
  t,
}: AttestationDetailDrawerProps) {
  return (
    <DetailDrawer
      open={selected !== null}
      title={t("drawer.title")}
      {...(selected ? { subtitle: selected.attestation_id } : {})}
      onClose={onClose}
    >
      {selected ? (
        <div className="space-y-4 text-xs">
          <div className="space-y-2 rounded-lg border border-rule bg-paper p-3">
            <div className="font-semibold text-ink">{t("tamper.title")}</div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => onVerify(selected, false)}>
                {t("tamper.btn_verify")}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => onVerify(selected, true)}>
                {t("tamper.btn_simulate")}
              </Button>
            </div>
            {verifyMessage !== null ? (
              <OpsNoticeBanner
                kind={tamperSimulated ? "error" : "success"}
                message={verifyMessage}
              />
            ) : null}
          </div>

          <div className="space-y-2">
            <div className="font-semibold text-ink">{t("drawer.waivers_title")}</div>
            {selected.payload.waivers.length === 0 ? (
              <div className="text-ink-muted">{t("drawer.no_waivers")}</div>
            ) : (
              <div className="space-y-1.5">
                {selected.payload.waivers.map((w) => (
                  <div
                    key={w.waiver_id}
                    className="flex items-center justify-between rounded-lg border border-warn/30 bg-warn-soft px-3 py-2"
                  >
                    <span>{GATE_FULL_NAMES[w.gate_id]}</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {w.waiver_id} · {formatEpochMsZh(w.expires_at_epoch_ms)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <JsonViewer
            data={
              tamperSimulated
                ? { ...selected.payload, result: "pass", tampered_preview: true }
                : selected
            }
          />
        </div>
      ) : null}
    </DetailDrawer>
  );
}

export function AttestationsPage() {
  const t = useT(ATTESTATIONS_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly SignedGateAttestationV1Record[]>([]);
  const [statusSummary, setStatusSummary] = useState<GateStatusSummaryDto | null>(null);
  const [commitQuery, setCommitQuery] = useState("");
  const [buildQuery, setBuildQuery] = useState("");
  const [configQuery, setConfigQuery] = useState("");
  const [issueKind, setIssueKind] = useState<"config" | "server" | "ios_build">("config");
  const [issueVersion, setIssueVersion] = useState("cfg-v1");
  const [issueCommit, setIssueCommit] = useState("0000000");
  const [issueBuild, setIssueBuild] = useState("");
  const [issueSuite, setIssueSuite] = useState<TestbenchSuiteName>("release");
  const [loading, setLoading] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [selected, setSelected] = useState<SignedGateAttestationV1Record | null>(null);
  const [tamperSimulated, setTamperSimulated] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const runSearch = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const filter = {
      ...(commitQuery.trim() ? { commit: commitQuery.trim() } : {}),
      ...(buildQuery.trim() ? { build: buildQuery.trim() } : {}),
      ...(configQuery.trim() ? { config: configQuery.trim() } : {}),
    };
    try {
      const [list, summary] = await Promise.all([
        queryAttestations(filter, ctx),
        queryGateStatus(filter, ctx),
      ]);
      setItems(list);
      setStatusSummary(summary);
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [buildQuery, commitQuery, configQuery, ctx]);

  useEffect(() => {
    void runSearch();
  }, [runSearch]);

  async function handleIssue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssuing(true);
    setErrorMsg(null);
    try {
      const created = await issueAttestationV1(
        {
          subject_kind: issueKind,
          version: issueVersion.trim(),
          commit: issueCommit.trim(),
          ...(issueBuild.trim() ? { build_number: issueBuild.trim() } : {}),
          region_code: session.regionCode,
          suite_name: issueSuite,
          evidence_mode: session.evidenceMode,
        },
        ctx,
      );
      setSelected(created);
      setTamperSimulated(false);
      await runSearch();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setIssuing(false);
    }
  }

  function handleVerifySignature(record: SignedGateAttestationV1Record, tampered: boolean) {
    setTamperSimulated(tampered);
    const valid = !tampered && checkCompactJwsFormat(record.jws_compact);
    setVerifyMessage(valid ? t("tamper.valid") : t("tamper.invalid"));
  }

  const columns = useMemo<OpsTableColumns<SignedGateAttestationV1Record>>(
    () => [
      {
        accessorKey: "attestation_id",
        header: t("col.attestation_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.attestation_id}</span>,
      },
      {
        id: "region",
        header: t("col.region"),
        cell: ({ row }) => <span>{REGION_LABELS[row.original.payload.region_code]}</span>,
      },
      {
        id: "subject",
        header: t("col.subject"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            {row.original.payload.subject.version} ·{" "}
            {row.original.payload.subject.commit.slice(0, 8)}
          </span>
        ),
      },
      {
        id: "result",
        header: t("col.result"),
        cell: ({ row }) => (
          <Badge variant={getVerdictVariant(row.original.payload.result)}>
            {getVerdictLabel(row.original.payload.result, t)}
          </Badge>
        ),
      },
      {
        id: "waivers",
        header: t("col.waivers"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.payload.waivers.length}</span>
        ),
      },
      {
        id: "issued_at",
        header: t("col.issued_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.payload.issued_at_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  const canIssue = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="attestations" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        refreshing={loading}
        onRefresh={() => void runSearch()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("query.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("query.commit_label")}</span>
                <input
                  type="text"
                  value={commitQuery}
                  onChange={(e) => setCommitQuery(e.target.value)}
                  placeholder={t("page.query_placeholder")}
                  className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("query.build_label")}</span>
                <input
                  type="text"
                  value={buildQuery}
                  onChange={(e) => setBuildQuery(e.target.value)}
                  placeholder={t("page.query_placeholder")}
                  className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("query.config_label")}</span>
                <input
                  type="text"
                  value={configQuery}
                  onChange={(e) => setConfigQuery(e.target.value)}
                  placeholder={t("page.query_placeholder")}
                  className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
            </div>
            <div className="flex items-center justify-between gap-2">
              {statusSummary ? (
                <div className="flex items-center gap-2">
                  <span className="text-ink-muted">{t("verdict.title")}</span>
                  <Badge variant={statusSummary.release_allowed ? "ok" : "destructive"}>
                    {statusSummary.release_allowed ? t("verdict.allowed") : t("verdict.blocked")}
                  </Badge>
                </div>
              ) : (
                <span />
              )}
              <Button size="sm" onClick={() => void runSearch()} disabled={loading}>
                {t("query.btn_search")}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("issue.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void handleIssue(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("issue.subject_kind")}</span>
                  <select
                    value={issueKind}
                    onChange={(e) =>
                      setIssueKind(e.target.value as "config" | "server" | "ios_build")
                    }
                    className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                  >
                    <option value="config">{t("issue.kind_config")}</option>
                    <option value="server">{t("issue.kind_server")}</option>
                    <option value="ios_build">{t("issue.kind_ios")}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("issue.suite_label")}</span>
                  <select
                    value={issueSuite}
                    onChange={(e) => setIssueSuite(e.target.value as TestbenchSuiteName)}
                    className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                  >
                    <option value="release">{SUITE_LABELS.release}</option>
                    <option value="nightly">{SUITE_LABELS.nightly}</option>
                    <option value="pr">{SUITE_LABELS.pr}</option>
                    <option value="smoke">{SUITE_LABELS.smoke}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("issue.version_label")}</span>
                  <input
                    type="text"
                    required
                    value={issueVersion}
                    onChange={(e) => setIssueVersion(e.target.value)}
                    className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("issue.commit_label")}</span>
                  <input
                    type="text"
                    required
                    value={issueCommit}
                    onChange={(e) => setIssueCommit(e.target.value)}
                    className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                </label>
              </div>
              <div className="flex items-end justify-between gap-2">
                <label className="flex flex-1 flex-col gap-1">
                  <span className="text-ink-2">{t("issue.build_label")}</span>
                  <input
                    type="text"
                    value={issueBuild}
                    onChange={(e) => setIssueBuild(e.target.value)}
                    className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                </label>
                <Button type="submit" size="sm" disabled={!canIssue || issuing}>
                  {t("issue.btn_submit")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("page.title")}</CardTitle>
          <CardDescription>{t("page.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("page.query_placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={(row) => {
              setSelected(row);
              setTamperSimulated(false);
              setVerifyMessage(null);
            }}
          />
        </CardContent>
      </Card>

      <AttestationDetailDrawer
        selected={selected}
        tamperSimulated={tamperSimulated}
        verifyMessage={verifyMessage}
        onClose={() => setSelected(null)}
        onVerify={handleVerifySignature}
        t={t}
      />
    </section>
  );
}
