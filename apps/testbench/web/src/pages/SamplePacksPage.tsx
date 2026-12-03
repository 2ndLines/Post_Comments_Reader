import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ResourceTable,
  useT,
} from "@pcr/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OpsNoticeBanner } from "@/components/ops/OpsNoticeBanner.tsx";
import { OpsPageHeader } from "@/components/ops/OpsPageHeader.tsx";
import {
  formatTargetLangZh,
  mapOpsErrorToZh,
  triggerBlobDownload,
} from "@/components/ops/ops-formatters.ts";
import { SAMPLE_PACKS_ZH_CN } from "@/i18n/zh-CN/sample-packs.ts";
import {
  generateSamplePack,
  listAuthorizedSampleFixtures,
  listSamplePacks,
  type OpsTableColumns,
  type SamplePackRecord,
  type TargetLanguageCode,
  type TestbenchFixtureSummary,
} from "@/lib/api/ops.ts";
import { useOpsSession } from "@/lib/use-ops-session.ts";

const SUPPORTED_TARGET_LANGS: readonly TargetLanguageCode[] = ["zh-CN", "en-US", "ja-JP", "ko-KR"];

function isPackReadyForDownload(pack: SamplePackRecord): boolean {
  return (
    pack.status === "ready" &&
    pack.moderation_passed &&
    pack.g10_label_passed &&
    pack.g11_loudness_passed &&
    pack.signature_jws !== null
  );
}

export function SamplePacksPage() {
  const t = useT(SAMPLE_PACKS_ZH_CN);
  const session = useOpsSession();
  const [packs, setPacks] = useState<readonly SamplePackRecord[]>([]);
  const [fixtures, setFixtures] = useState<readonly TestbenchFixtureSummary[]>([]);
  const [selectedFixtureId, setSelectedFixtureId] = useState("sample_authorized_01");
  const [targetLang, setTargetLang] = useState<TargetLanguageCode>("zh-CN");
  const [configVersion, setConfigVersion] = useState("cfg-v1");
  const [gitSha, setGitSha] = useState("0000000");
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const ctx = useMemo(
    () => ({ activeRole: session.activeRole, regionCode: session.regionCode }),
    [session.activeRole, session.regionCode],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [packList, fixtureList] = await Promise.all([
        listSamplePacks(ctx),
        listAuthorizedSampleFixtures(ctx).catch(() => []),
      ]);
      setPacks(packList);
      const sampleFixtures = fixtureList.filter((f) => f.category === "samples");
      const effectiveFixtures = sampleFixtures.length > 0 ? sampleFixtures : fixtureList;
      setFixtures(effectiveFixtures);
      if (effectiveFixtures.length > 0) {
        setSelectedFixtureId((prev) =>
          effectiveFixtures.some((f) => f.fixture_id === prev)
            ? prev
            : (effectiveFixtures[0]?.fixture_id ?? prev),
        );
      }
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setLoading(false);
    }
  }, [ctx]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleGenerate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setGenerating(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await generateSamplePack(
        {
          fixture_id: selectedFixtureId.trim(),
          region_code: session.regionCode,
          target_lang: targetLang,
          git_sha: gitSha.trim(),
          config_version: configVersion.trim(),
          actor_id: session.activeRole,
        },
        ctx,
      );
      setNoticeMsg(`${t("msg.generated")}${created.pack_id}`);
      await loadData();
    } catch (err) {
      setErrorMsg(mapOpsErrorToZh(err));
    } finally {
      setGenerating(false);
    }
  }

  const handleDownload = useCallback(
    (pack: SamplePackRecord) => {
      if (!isPackReadyForDownload(pack)) {
        setErrorMsg(t("page.precheck_notice"));
        return;
      }
      const payload = JSON.stringify(pack, null, 2);
      triggerBlobDownload(
        `${pack.pack_id}.signed-sample-pack.json`,
        payload,
        "application/json",
        1500,
      );
      setNoticeMsg(t("msg.downloaded"));
    },
    [t],
  );

  const columns = useMemo<OpsTableColumns<SamplePackRecord>>(
    () => [
      {
        accessorKey: "pack_id",
        header: t("col.pack_id"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.pack_id}</span>,
      },
      {
        accessorKey: "fixture_id",
        header: t("col.fixture"),
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.fixture_id}</span>,
      },
      {
        accessorKey: "target_lang",
        header: t("col.lang"),
        cell: ({ row }) => <span>{formatTargetLangZh(row.original.target_lang)}</span>,
      },
      {
        id: "checks",
        header: t("col.checks"),
        cell: ({ row }) => {
          const allOk =
            row.original.moderation_passed &&
            row.original.g10_label_passed &&
            row.original.g11_loudness_passed;
          return (
            <Badge variant={allOk ? "ok" : "destructive"}>
              {allOk ? t("precheck.pass") : t("precheck.fail")}
            </Badge>
          );
        },
      },
      {
        id: "loudness",
        header: t("col.loudness"),
        cell: ({ row }) => (
          <span className="font-mono tabular-nums">
            {row.original.integrated_lufs.toFixed(1)} / {row.original.true_peak_dbtp.toFixed(1)}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: t("col.status"),
        cell: ({ row }) => (
          <Badge
            variant={
              row.original.status === "ready"
                ? "ok"
                : row.original.status === "rejected"
                  ? "destructive"
                  : "warn"
            }
          >
            {t(`status.${row.original.status}`)}
          </Badge>
        ),
      },
      {
        id: "actions",
        header: t("col.actions"),
        cell: ({ row }) => (
          <Button
            size="sm"
            variant="outline"
            disabled={!isPackReadyForDownload(row.original)}
            onClick={() => handleDownload(row.original)}
          >
            {t("btn.download")}
          </Button>
        ),
      },
    ],
    [handleDownload, t],
  );

  const canGenerate = session.activeRole === "tb-dev" || session.activeRole === "tb-approver";

  return (
    <section data-stub-page="sample-packs" className="min-w-0 space-y-4">
      <OpsPageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        session={session}
        extraBadge={{ text: t("page.precheck_notice"), variant: "warn" }}
        refreshing={loading}
        onRefresh={() => void loadData()}
      />

      <OpsNoticeBanner kind="error" message={errorMsg} />
      <OpsNoticeBanner kind="success" message={noticeMsg} />

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="text-sm">{t("form.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void handleGenerate(e)} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="smp-fixture-input" className="text-ink-2">
                  {t("form.fixture")}
                </label>
                {fixtures.length > 0 ? (
                  <select
                    id="smp-fixture-input"
                    value={selectedFixtureId}
                    onChange={(e) => setSelectedFixtureId(e.target.value)}
                    className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 font-mono text-xs"
                  >
                    {fixtures.map((f) => (
                      <option key={f.fixture_id} value={f.fixture_id}>
                        {f.fixture_id}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="smp-fixture-input"
                    type="text"
                    required
                    value={selectedFixtureId}
                    onChange={(e) => setSelectedFixtureId(e.target.value)}
                    className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                  />
                )}
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.target_lang")}</span>
                <select
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value as TargetLanguageCode)}
                  className="h-9 rounded-lg border border-rule-2 bg-surface px-2.5 text-xs"
                >
                  {SUPPORTED_TARGET_LANGS.map((lang) => (
                    <option key={lang} value={lang}>
                      {formatTargetLangZh(lang)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.config_version")}</span>
                <input
                  type="text"
                  required
                  value={configVersion}
                  onChange={(e) => setConfigVersion(e.target.value)}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ink-2">{t("form.git_sha")}</span>
                <input
                  type="text"
                  required
                  value={gitSha}
                  onChange={(e) => setGitSha(e.target.value)}
                  className="h-9 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-lg border border-rule bg-paper px-3 py-2">
                {t("precheck.moderation")}
              </div>
              <div className="rounded-lg border border-rule bg-paper px-3 py-2">
                {t("precheck.g10")}
              </div>
              <div className="rounded-lg border border-rule bg-paper px-3 py-2">
                {t("precheck.g11")}
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!canGenerate || generating}>
                {t("form.btn_generate")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardContent className="pt-5">
          <ResourceTable
            data={packs}
            columns={columns}
            searchPlaceholder={t("search.placeholder")}
            emptyMessage={t("empty.text")}
          />
        </CardContent>
      </Card>
    </section>
  );
}
