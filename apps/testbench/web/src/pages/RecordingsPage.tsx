import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfigDiffViewer,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import { formatEpochMsZh, mapOpsErrorToZh } from "@/components/ops/ops-formatters.ts";
import { RECORDINGS_ZH_CN } from "@/i18n/zh-CN/recordings.ts";
import {
  listRecordings,
  type OpsTableColumns,
  type RecordingRecord,
  type RecordingRerecordReport,
  triggerMonthlyRerecord,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

function getFreshnessVariant(
  status: RecordingRecord["freshness_status"],
): "ok" | "destructive" | "warn" {
  if (status === "fresh") {
    return "ok";
  }
  if (status === "expired") {
    return "destructive";
  }
  return "warn";
}

export function RecordingsPage() {
  const t = useT(RECORDINGS_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly RecordingRecord[]>([]);
  const [diffReport, setDiffReport] = useState<RecordingRerecordReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [rerecording, setRerecording] = useState(false);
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
      setItems(await listRecordings(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleTriggerRerecord() {
    setRerecording(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const report = await triggerMonthlyRerecord(ctx);
      setDiffReport(report);
      setNoticeMsg(t("msg.rerecord_done"));
      await loadList();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setRerecording(false);
    }
  }

  const columns = useMemo<OpsTableColumns<RecordingRecord>>(
    () => [
      {
        accessorKey: "recording_id",
        header: t("col.recording_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.recording_id}</span>,
      },
      {
        accessorKey: "vendor_id",
        header: t("col.vendor"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.vendor_id}</span>,
      },
      {
        accessorKey: "model_or_voice_version",
        header: t("col.model"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.model_or_voice_version}</span>
        ),
      },
      {
        accessorKey: "adapter_version",
        header: t("col.adapter"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.adapter_version}</span>
        ),
      },
      {
        accessorKey: "fixture_id",
        header: t("col.fixture"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.fixture_id}</span>,
      },
      {
        accessorKey: "recorded_at_epoch_ms",
        header: t("col.recorded_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.recorded_at_epoch_ms)}
          </span>
        ),
      },
      {
        accessorKey: "freshness_status",
        header: t("col.freshness"),
        cell: ({ row }) => (
          <Badge variant={getFreshnessVariant(row.original.freshness_status)}>
            {t(`status.${row.original.freshness_status}`)}
          </Badge>
        ),
      },
    ],
    [t],
  );

  const canRerecord = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="recordings" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.freshness_limit"), variant: "cool" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
        actions={
          <Button
            size="sm"
            disabled={!canRerecord || rerecording}
            onClick={() => void handleTriggerRerecord()}
          >
            {rerecording ? t("btn.running_rerecord") : t("btn.trigger_rerecord")}
          </Button>
        }
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />
      <OpsNoticeBanner kind="warn" message={t("notice.expired_rule")} />

      {diffReport ? (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("diff.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="text-ink-2">{diffReport.diff_summary}</div>
            <ConfigDiffViewer
              diffText={diffReport.diff_patch}
              checksumSha256={diffReport.diff_sha256}
              localizedOnly
            />
          </CardContent>
        </Card>
      ) : null}

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={items}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
          />
        </CardContent>
      </Card>
    </section>
  );
}
