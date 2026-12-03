import { Badge } from "@/components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { FIXTURES_ZH_CN } from "@/i18n/zh-CN/fixtures.ts";
import {
  type FixtureCategory,
  type FixtureDetailDto,
  type FixtureSourceKind,
  type TestbenchFixtureSummary,
  getFixtureDetail,
  listFixtures,
} from "@/lib/api/run.ts";
import { SAMPLE_FIXTURES, SAMPLE_FIXTURE_DETAILS } from "@/lib/sample-data.ts";
import { filterVisibleFixturesByRegion } from "@/lib/testbench-helpers.ts";
import type { RegionCode } from "@/lib/testbench-types.ts";
import { DetailDrawer, JsonViewer, ResourceTable, type ResourceTableProps, useT } from "@pcr/ui";
import { useEffect, useMemo, useState } from "react";

export interface FixturesPageProps {
  readonly regionCode?: RegionCode;
}

type FixtureTranslationKey = keyof typeof FIXTURES_ZH_CN;

const CATEGORY_KEY_MAP: Readonly<Record<FixtureCategory, FixtureTranslationKey>> = {
  public: "page.cat_public",
  login_required: "page.cat_login_required",
  cross_lang: "page.cat_cross_lang",
  adversarial: "page.cat_adversarial",
  reply_tree: "page.cat_reply_tree",
  cn_violation: "page.cat_cn_violation",
  quota: "page.cat_quota",
  billing: "page.cat_billing",
  site_snapshots: "page.cat_site_snapshots",
  failover: "page.cat_failover",
  deletion: "page.cat_deletion",
  samples: "page.cat_samples",
  repro: "page.cat_repro",
};

const ALL_CATEGORIES: readonly FixtureCategory[] = [
  "public",
  "login_required",
  "cross_lang",
  "adversarial",
  "reply_tree",
  "cn_violation",
  "quota",
  "billing",
  "site_snapshots",
  "failover",
  "deletion",
  "samples",
  "repro",
];

const SOURCE_KEY_MAP: Readonly<Record<FixtureSourceKind, FixtureTranslationKey>> = {
  synthetic: "page.source_synthetic",
  public_verified: "page.source_public_verified",
  user_repro: "page.source_user_repro",
};

function formatExpiryDate(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) {
    return "--";
  }
  return new Date(epochMs).toISOString().slice(0, 10);
}

export function FixturesPage({ regionCode = "CN-Region" }: FixturesPageProps) {
  const t = useT(FIXTURES_ZH_CN);
  const [fixtures, setFixtures] = useState<readonly TestbenchFixtureSummary[]>(SAMPLE_FIXTURES);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [selectedDetail, setSelectedDetail] = useState<FixtureDetailDto | null>(null);

  useEffect(() => {
    let mounted = true;
    listFixtures(regionCode)
      .then((items) => {
        if (mounted && items.length > 0) {
          setFixtures(items);
        }
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [regionCode]);

  const regionVisible = useMemo(
    () => filterVisibleFixturesByRegion(fixtures, regionCode),
    [fixtures, regionCode],
  );

  const filtered = useMemo(
    () =>
      categoryFilter === "all"
        ? regionVisible
        : regionVisible.filter((f) => f.category === categoryFilter),
    [regionVisible, categoryFilter],
  );

  async function handleOpenFixture(summary: TestbenchFixtureSummary): Promise<void> {
    const remote = await getFixtureDetail(summary.fixture_id, regionCode).catch(() => null);
    if (remote) {
      setSelectedDetail(remote);
      return;
    }
    const sample = SAMPLE_FIXTURE_DETAILS[summary.fixture_id];
    if (sample) {
      setSelectedDetail(sample);
      return;
    }
    setSelectedDetail({
      summary,
      license_note: t(SOURCE_KEY_MAP[summary.source_kind]),
      prod_fail_commit: null,
      candidate_pass_commit: summary.git_ref_sha,
      payload: { fixture_id: summary.fixture_id, tags: summary.tags },
      expected: { has_expected_result: summary.has_expected_result },
    });
  }

  const columns = useMemo<ResourceTableProps<TestbenchFixtureSummary>["columns"]>(
    () => [
      {
        accessorKey: "fixture_id",
        header: t("page.col_id"),
        cell: (ctx) => (
          <span className="font-mono text-xs font-medium">{ctx.row.original.fixture_id}</span>
        ),
      },
      {
        accessorKey: "category",
        header: t("page.col_category"),
        cell: (ctx) => t(CATEGORY_KEY_MAP[ctx.row.original.category]),
      },
      {
        accessorKey: "source_kind",
        header: t("page.col_source"),
        cell: (ctx) => (
          <div className="flex flex-wrap items-center gap-1">
            <Badge variant="outline">{t(SOURCE_KEY_MAP[ctx.row.original.source_kind])}</Badge>
            {ctx.row.original.category === "repro" ? (
              <Badge variant="warn">{t("page.repro_non_gating")}</Badge>
            ) : null}
          </div>
        ),
      },
      {
        accessorKey: "prod_repro_verified",
        header: t("page.col_provenance"),
        cell: (ctx) => (
          <Badge variant={ctx.row.original.prod_repro_verified ? "ok" : "secondary"}>
            {ctx.row.original.prod_repro_verified
              ? t("page.provenance_verified")
              : t("page.provenance_pending")}
          </Badge>
        ),
      },
      {
        accessorKey: "expires_at_epoch_ms",
        header: t("page.col_expiry"),
        cell: (ctx) => (
          <span className="measured text-xs">
            {formatExpiryDate(ctx.row.original.expires_at_epoch_ms)}
          </span>
        ),
      },
    ],
    [t],
  );

  const availableCategories = ALL_CATEGORIES.filter(
    (cat) => regionCode !== "Global-Region" || cat !== "cn_violation",
  );

  return (
    <section data-stub-page="fixtures" className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("page.title")}</CardTitle>
            <CardDescription>{t("page.subtitle")}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{t("page.readonly_badge")}</Badge>
            <select
              aria-label={t("page.col_category")}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="all">{t("page.category_all")}</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {t(CATEGORY_KEY_MAP[cat])}
                </option>
              ))}
            </select>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {regionCode === "Global-Region" ? (
            <div className="rounded-lg border border-cool/30 bg-cool-soft px-3 py-2 text-xs text-cool">
              {t("page.global_isolation_notice")}
            </div>
          ) : null}

          <ResourceTable
            data={filtered}
            columns={columns}
            searchPlaceholder={t("page.search_placeholder")}
            onRowClick={(row) => void handleOpenFixture(row)}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedDetail !== null}
        title={selectedDetail ? selectedDetail.summary.fixture_id : t("page.drawer_title")}
        {...(selectedDetail ? { subtitle: selectedDetail.license_note } : {})}
        onClose={() => setSelectedDetail(null)}
      >
        {selectedDetail ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                {t(SOURCE_KEY_MAP[selectedDetail.summary.source_kind])}
              </Badge>
              <Badge variant={selectedDetail.summary.prod_repro_verified ? "ok" : "secondary"}>
                {selectedDetail.summary.prod_repro_verified
                  ? t("page.provenance_verified")
                  : t("page.provenance_pending")}
              </Badge>
              {selectedDetail.summary.origin_ticket_id ? (
                <Badge variant="cool" className="font-mono">
                  {t("page.drawer_ticket")}: {selectedDetail.summary.origin_ticket_id}
                </Badge>
              ) : null}
            </div>
            <JsonViewer title={t("page.drawer_expectations")} data={selectedDetail.expected} />
            <JsonViewer title={t("page.drawer_title")} data={selectedDetail.payload} />
          </div>
        ) : null}
      </DetailDrawer>
    </section>
  );
}
