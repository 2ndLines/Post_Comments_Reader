import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmAction,
  DetailDrawer,
  GATE_FULL_NAMES,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatCountdownZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { WAIVERS_ZH_CN } from "@/i18n/zh-CN/waivers.ts";
import {
  createWaiver,
  decideWaiver,
  listWaivers,
  type OpsTableColumns,
  type TestbenchGateId,
  WAIVABLE_GATE_IDS,
  type WaivableGateId,
  type WaiverRecord,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const MAX_WAIVER_HOURS = 168;
const WAIVABLE_SET: ReadonlySet<string> = new Set(WAIVABLE_GATE_IDS);

export function validateWaivableGateSelection(gateId: TestbenchGateId): string | null {
  if (!WAIVABLE_SET.has(gateId)) {
    return `禁止豁免 ${GATE_FULL_NAMES[gateId]}：仅限听觉自然度、首段延迟、响度与容量四项门禁可申请豁免。`;
  }
  return null;
}

function getWaiverStatusVariant(
  status: WaiverRecord["status"],
): "ok" | "destructive" | "warn" | "secondary" {
  if (status === "approved" || status === "retest_passed") {
    return "ok";
  }
  if (status === "rejected" || status === "expired" || status === "retest_failed") {
    return "destructive";
  }
  return "warn";
}

function renderRetestBadge(waiver: WaiverRecord, t: (k: keyof typeof WAIVERS_ZH_CN) => string) {
  if (waiver.retest_passed === true) {
    return <Badge variant="ok">{t("status.retest_passed")}</Badge>;
  }
  if (waiver.retest_passed === false) {
    return <Badge variant="destructive">{t("status.retest_failed")}</Badge>;
  }
  if (waiver.expires_at_epoch_ms <= Date.now()) {
    return <Badge variant="destructive">{t("retest.expired_block")}</Badge>;
  }
  return <Badge variant="secondary">{t("retest.pending")}</Badge>;
}

export function WaiversPage() {
  const t = useT(WAIVERS_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly WaiverRecord[]>([]);
  const [gateId, setGateId] = useState<WaivableGateId>("G8");
  const [subjectVersion, setSubjectVersion] = useState("cfg-v1");
  const [ttlHours, setTtlHours] = useState(48);
  const [reason, setReason] = useState("");
  const [impact, setImpact] = useState("");
  const [remediation, setRemediation] = useState("");
  const [selected, setSelected] = useState<WaiverRecord | null>(null);
  const [decisionComment, setDecisionComment] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      setItems(await listWaivers(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    const gateViolation = validateWaivableGateSelection(gateId);
    if (gateViolation !== null) {
      setErrorMsg(gateViolation);
      return;
    }
    const clampedHours = Math.min(MAX_WAIVER_HOURS, Math.max(1, Math.trunc(ttlHours)));
    setSubmitting(true);
    try {
      const created = await createWaiver(
        {
          gate_id: gateId,
          subject_version: subjectVersion.trim(),
          region_code: session.regionCode,
          reason: reason.trim(),
          impact_assessment: impact.trim(),
          remediation_plan: remediation.trim(),
          ttl_hours: clampedHours,
          requested_by: session.activeRole,
        },
        ctx,
      );
      setNoticeMsg(`${t("col.waiver_id")}：${created.waiver_id}`);
      setReason("");
      setImpact("");
      setRemediation("");
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecision(
    waiverId: string,
    decision: "approve" | "reject",
    commentText: string,
  ) {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const updated = await decideWaiver(
        waiverId,
        { decision, approver_id: session.activeRole, comment: commentText },
        ctx,
      );
      setSelected(updated);
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const columns = useMemo<OpsTableColumns<WaiverRecord>>(
    () => [
      {
        accessorKey: "waiver_id",
        header: t("col.waiver_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.waiver_id}</span>,
      },
      {
        accessorKey: "gate_id",
        header: t("col.gate"),
        cell: ({ row }) => <span>{GATE_FULL_NAMES[row.original.gate_id]}</span>,
      },
      {
        accessorKey: "subject_version",
        header: t("col.version"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.subject_version}</span>
        ),
      },
      {
        accessorKey: "requested_by",
        header: t("col.applicant"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.requested_by}</span>,
      },
      {
        accessorKey: "approved_by",
        header: t("col.approver"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.approved_by ?? "--"}</span>
        ),
      },
      {
        id: "reason",
        header: t("col.reason"),
        cell: ({ row }) => (
          <div className="max-w-xs truncate text-xs text-ink-2">
            {row.original.reason} · {row.original.remediation_plan}
          </div>
        ),
      },
      {
        id: "expiry",
        header: t("col.expiry"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {formatCountdownZh(row.original.expires_at_epoch_ms, Date.now())}
          </span>
        ),
      },
      {
        id: "retest",
        header: t("col.retest"),
        cell: ({ row }) => renderRetestBadge(row.original, t),
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => (
          <Badge variant={getWaiverStatusVariant(row.original.status)}>
            {t(`status.${row.original.status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const canRequest = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";
  const isApprover = session.activeRole === "tb-approver";

  return (
    <section data-stub-page="waivers" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.allowed_gates"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("form.title")}</CardTitle>
          <CardDescription>{t("form.forbidden_hint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.gate")}</span>
                <select
                  value={gateId}
                  onChange={(e) => setGateId(e.target.value as WaivableGateId)}
                  className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                >
                  {WAIVABLE_GATE_IDS.map((gid) => (
                    <option key={gid} value={gid}>
                      {GATE_FULL_NAMES[gid]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.version")}</span>
                <input
                  type="text"
                  required
                  value={subjectVersion}
                  onChange={(e) => setSubjectVersion(e.target.value)}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.ttl_hours")}</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_WAIVER_HOURS}
                  required
                  value={ttlHours}
                  onChange={(e) => setTtlHours(Number(e.target.value))}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs tabular-nums"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.reason")}</span>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t("form.reason_placeholder")}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.impact")}</span>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={impact}
                  onChange={(e) => setImpact(e.target.value)}
                  placeholder={t("form.impact_placeholder")}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.remediation")}</span>
                <input
                  type="text"
                  required
                  minLength={4}
                  value={remediation}
                  onChange={(e) => setRemediation(e.target.value)}
                  placeholder={t("form.remediation_placeholder")}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs"
                />
              </label>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!canRequest || submitting}>
                {t("form.btn_submit")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
            onRowClick={(row) => setSelected(row)}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selected !== null}
        title={t("drawer.title")}
        {...(selected ? { subtitle: selected.waiver_id } : {})}
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5 rounded-lg border border-rule bg-paper p-3">
              <div className="font-semibold text-ink">{GATE_FULL_NAMES[selected.gate_id]}</div>
              <div className="text-ink-2">{selected.reason}</div>
              <div className="text-ink-muted">{selected.remediation_plan}</div>
            </div>

            {!isApprover ? (
              <OpsNoticeBanner kind="warn" message={t("decision.approver_only")} />
            ) : selected.status === "pending" ? (
              <div className="space-y-3">
                <ConfirmAction
                  title={t("decision.approve")}
                  description={t("page.allowed_gates")}
                  confirmLabel={t("decision.approve")}
                  variant="default"
                  localizedOnly
                  minReasonLength={2}
                  reauthValidUntilEpochMs={Date.now() + 300_000}
                  reason={decisionComment}
                  onReasonChange={setDecisionComment}
                  submitting={submitting}
                  onConfirm={({ reason: commentText }) =>
                    void handleDecision(selected.waiver_id, "approve", commentText)
                  }
                />
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={submitting || decisionComment.trim().length < 2}
                  onClick={() =>
                    void handleDecision(selected.waiver_id, "reject", decisionComment.trim())
                  }
                >
                  {t("decision.reject")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </DetailDrawer>
    </section>
  );
}
