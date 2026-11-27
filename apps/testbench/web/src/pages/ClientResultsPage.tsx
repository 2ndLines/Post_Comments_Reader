import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  CLIENT_REQUIRED_GATES,
  parseClientResultsInput,
} from "@/components/ops/client-results-parser.ts";
import {
  formatCountdownZh,
  formatEpochMsZh,
  mapOpsErrorToZh,
} from "@/components/ops/ops-formatters.ts";
import { CLIENT_RESULTS_ZH_CN } from "@/i18n/zh-CN/client-results.ts";
import {
  type ClientResultSource,
  type ClientResultsRecord,
  type OpsTableColumns,
  type TestbenchGateId,
  importClientResults,
  listClientResults,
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
  GATE_FULL_NAMES,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

const SAMPLE_JSON_PAYLOAD = JSON.stringify(
  CLIENT_REQUIRED_GATES.map((gateId) => ({
    gate_id: gateId,
    test_case_name: `test_${gateId}_check`,
    passed: true,
    metric_value: 1,
    threshold_value: 1,
    duration_ms: 140,
    detail: "端侧校验通过",
  })),
  null,
  2,
);

export function ClientResultsPage() {
  const t = useT(CLIENT_RESULTS_ZH_CN);
  const session = useOpsSession();
  const [items, setItems] = useState<readonly ClientResultsRecord[]>([]);
  const [source, setSource] = useState<ClientResultSource>("xcode_cloud");
  const [buildNumber, setBuildNumber] = useState("2026.11.27.1");
  const [bundleVersion, setBundleVersion] = useState("1.3.0");
  const [commitSha, setCommitSha] = useState("0000000");
  const [format, setFormat] = useState<"json" | "junit">("json");
  const [payloadText, setPayloadText] = useState(SAMPLE_JSON_PAYLOAD);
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
      setItems(await listClientResults(ctx));
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function handleImport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const parsed = parseClientResultsInput(format, payloadText);
      const created = await importClientResults(
        {
          source,
          region_code: session.regionCode,
          app_build_number: buildNumber.trim(),
          client_bundle_version: bundleVersion.trim(),
          git_sha: commitSha.trim(),
          executed_at_epoch_ms: Date.now(),
          ...(parsed.junitXml ? { junit_xml: parsed.junitXml } : {}),
          gate_results: [...parsed.gateResults],
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.imported")}${created.import_id}`);
      await loadList();
    } catch (err) {
      setErrorMsg(err instanceof SyntaxError ? t("msg.parse_error") : mapOpsErrorToZh(err));
    } finally {
      setSubmitting(false);
    }
  }

  const nowMs = Date.now();
  const latestValid = useMemo(
    () => items.find((item) => item.expires_at_epoch_ms > nowMs) ?? null,
    [items, nowMs],
  );

  const gateCoverageMap = useMemo(() => {
    const map = new Map<TestbenchGateId, boolean>();
    if (latestValid) {
      for (const res of latestValid.gate_results) {
        map.set(res.gate_id, res.passed);
      }
    }
    return map;
  }, [latestValid]);

  const columns = useMemo<OpsTableColumns<ClientResultsRecord>>(
    () => [
      {
        accessorKey: "import_id",
        header: t("col.import_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.import_id}</span>,
      },
      {
        accessorKey: "app_build_number",
        header: t("col.build"),
        cell: ({ row }) => (
          <span className="font-mono text-xs">
            {row.original.app_build_number} / {row.original.client_bundle_version}
          </span>
        ),
      },
      {
        accessorKey: "source",
        header: t("col.source"),
        cell: ({ row }) => (
          <span>
            {row.original.source === "xcode_cloud"
              ? t("form.source_cloud")
              : t("form.source_local")}
          </span>
        ),
      },
      {
        id: "coverage",
        header: t("col.coverage"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">{row.original.gate_results.length}</span>
        ),
      },
      {
        id: "freshness",
        header: t("col.freshness"),
        cell: ({ row }) => {
          const valid = row.original.expires_at_epoch_ms > Date.now();
          return (
            <Badge variant={valid ? "ok" : "destructive"}>
              {formatCountdownZh(row.original.expires_at_epoch_ms, Date.now())}
            </Badge>
          );
        },
      },
      {
        accessorKey: "executed_at_epoch_ms",
        header: t("col.executed_at"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums text-ink-muted">
            {formatEpochMsZh(row.original.executed_at_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  const canImport = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="client-results" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.freshness_badge"), variant: "cool" }}
        refreshing={loading}
        onRefresh={() => void loadList()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("form.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={(e) => void handleImport(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.source")}</span>
                  <select
                    value={source}
                    onChange={(e) => setSource(e.target.value as ClientResultSource)}
                    className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                  >
                    <option value="xcode_cloud">{t("form.source_cloud")}</option>
                    <option value="local_xcuitest">{t("form.source_local")}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.format")}</span>
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as "json" | "junit")}
                    className="h-8 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                  >
                    <option value="json">{t("form.format_json")}</option>
                    <option value="junit">{t("form.format_junit")}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.build")}</span>
                  <input
                    type="text"
                    required
                    value={buildNumber}
                    onChange={(e) => setBuildNumber(e.target.value)}
                    className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-ink-2">{t("form.bundle")}</span>
                  <input
                    type="text"
                    required
                    value={bundleVersion}
                    onChange={(e) => setBundleVersion(e.target.value)}
                    className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.commit")}</span>
                <input
                  type="text"
                  required
                  value={commitSha}
                  onChange={(e) => setCommitSha(e.target.value)}
                  className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.payload")}</span>
                <textarea
                  rows={4}
                  required
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                  placeholder={t("form.payload_placeholder")}
                  className="w-full rounded-lg border border-rule-2 bg-paper p-2.5 font-mono text-[11px]"
                />
              </label>
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={!canImport || submitting}>
                  {t("form.btn_import")}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-sm">{t("coverage.title")}</CardTitle>
            <CardDescription>
              {latestValid ? t("coverage.valid") : t("coverage.stale")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {CLIENT_REQUIRED_GATES.map((gateId) => {
              const status = gateCoverageMap.get(gateId);
              return (
                <div
                  key={gateId}
                  className="flex items-center justify-between rounded-lg border border-rule bg-paper px-3 py-2"
                >
                  <span className="font-medium text-ink">{GATE_FULL_NAMES[gateId]}</span>
                  <Badge
                    variant={
                      status === true ? "ok" : status === false ? "destructive" : "secondary"
                    }
                  >
                    {status === true ? "通过" : status === false ? "未通过" : "未完成"}
                  </Badge>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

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
