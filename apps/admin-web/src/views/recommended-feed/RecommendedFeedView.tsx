import {
  type AdminTranslator,
  getAdminRoleLabel,
  getRegionLabel,
  getTargetLangLabel,
} from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RECOMMENDED_FEED_ZH_CN } from "@/i18n/zh-CN/recommended-feed.ts";
import type {
  AdminRole,
  RecommendedFeedItem,
  RegionCode,
  TargetLanguageCode,
} from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmAction,
  ResourceTable,
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

const FEED_DICT = { ...ADMIN_COMMON_ZH_CN, ...RECOMMENDED_FEED_ZH_CN } as const;

export interface RecommendedFeedCuratePayload {
  readonly postId: string;
  readonly title: string;
  readonly sourceDomain: string;
  readonly targetLang: TargetLanguageCode;
  readonly estimatedDurationSec: number;
  readonly publish: boolean;
  readonly triggerAudioWarmup: boolean;
  readonly reason: string;
}

export interface RecommendedFeedViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly items: readonly RecommendedFeedItem[];
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onCurate: (payload: RecommendedFeedCuratePayload) => void;
}

function buildFeedColumns(t: AdminTranslator): readonly ColumnDef<RecommendedFeedItem, unknown>[] {
  return [
    { accessorKey: "post_id", header: t("feed.col_post_id") },
    { accessorKey: "title", header: t("feed.col_title") },
    { accessorKey: "source_domain", header: t("feed.col_domain") },
    {
      accessorKey: "target_lang",
      header: t("feed.col_lang"),
      cell: ({ row }) => (
        <Badge variant="outline">{getTargetLangLabel(t, row.original.target_lang)}</Badge>
      ),
    },
    {
      accessorKey: "estimated_duration_sec",
      header: t("feed.col_duration"),
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">
          {t("feed.duration_value", { 秒数: row.original.estimated_duration_sec })}
        </span>
      ),
    },
    {
      accessorKey: "warmed_audio_ready",
      header: t("feed.col_warmup"),
      cell: ({ row }) => (
        <Badge variant={row.original.warmed_audio_ready ? "ok" : "warn"}>
          {row.original.warmed_audio_ready ? t("feed.warmup_ready") : t("feed.warmup_pending")}
        </Badge>
      ),
    },
    {
      accessorKey: "published",
      header: t("feed.col_status"),
      cell: ({ row }) => (
        <Badge variant={row.original.published ? "cool" : "secondary"}>
          {row.original.published ? t("feed.status_published") : t("feed.status_draft")}
        </Badge>
      ),
    },
  ];
}

export function RecommendedFeedView({
  activeRole,
  regionCode,
  items,
  reauthValidUntilEpochMs,
  nowMs = Date.now(),
  onRequestReauth,
  onCurate,
}: RecommendedFeedViewProps) {
  const t = useT(FEED_DICT) as AdminTranslator;
  const [postId, setPostId] = useState("pub_post_2026_004");
  const [title, setTitle] = useState("居家声学吸音棉实测与房间混响时间对比");
  const [sourceDomain, setSourceDomain] = useState("community.example.cn");
  const [targetLang, setTargetLang] = useState<TargetLanguageCode>(
    regionCode === "CN-Region" ? "zh-CN" : "en-US",
  );
  const [estimatedDurationSec, setEstimatedDurationSec] = useState(210);
  const [publish, setPublish] = useState(true);
  const [triggerAudioWarmup, setTriggerAudioWarmup] = useState(true);

  const canOperate = activeRole === "ops" || activeRole === "owner";
  const columns = useMemo(() => buildFeedColumns(t), [t]);
  const regionalItems = useMemo(
    () => items.filter((item) => item.region_code === regionCode),
    [items, regionCode],
  );

  return (
    <div data-view="recommended-feed" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("feed.title")}</CardTitle>
            <CardDescription>{t("feed.description")}</CardDescription>
          </div>
          <Badge variant="cool">{t("feed.badge_public")}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalItems}
            columns={columns}
            searchPlaceholder={t("feed.search_placeholder")}
            emptyMessage={t("feed.empty")}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("feed.form_title")}</CardTitle>
          <CardDescription>{t("feed.form_description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!canOperate ? (
            <div className="rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-3 text-xs text-warn">
              {t("feed.form_locked", { 角色: getAdminRoleLabel(activeRole) })}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  {t("feed.field_post_id")}
                  <input
                    type="text"
                    value={postId}
                    onChange={(e) => setPostId(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2 lg:col-span-2">
                  {t("feed.field_title")}
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  {t("feed.field_domain")}
                  <input
                    type="text"
                    value={sourceDomain}
                    onChange={(e) => setSourceDomain(e.target.value)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  {t("feed.field_lang")}
                  <select
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value as TargetLanguageCode)}
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
                  >
                    <option value="zh-CN">{t("lang.zh-CN")}</option>
                    <option value="en-US">{t("lang.en-US")}</option>
                    <option value="ja-JP">{t("lang.ja-JP")}</option>
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                  {t("feed.field_duration")}
                  <input
                    type="number"
                    min={15}
                    value={estimatedDurationSec}
                    onChange={(e) =>
                      setEstimatedDurationSec(Number.parseInt(e.target.value || "60", 10))
                    }
                    className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                  />
                </label>
                <label className="flex items-center gap-2 self-end pb-1.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={triggerAudioWarmup}
                    onChange={(e) => setTriggerAudioWarmup(e.target.checked)}
                  />
                  <span>{t("feed.toggle_warmup")}</span>
                </label>
                <label className="flex items-center gap-2 self-end pb-1.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={publish}
                    onChange={(e) => setPublish(e.target.checked)}
                  />
                  <span>{t("feed.toggle_publish")}</span>
                </label>
              </div>
              <ConfirmAction
                title={t("feed.confirm_title")}
                description={t("feed.confirm_description", {
                  区域: getRegionLabel(regionCode),
                  编号: postId,
                })}
                confirmLabel={t("feed.confirm_label")}
                variant="default"
                localizedOnly
                reauthValidUntilEpochMs={reauthValidUntilEpochMs}
                nowMs={nowMs}
                {...(onRequestReauth ? { onRequestReauth } : {})}
                onConfirm={({ reason }) =>
                  onCurate({
                    postId: postId.trim(),
                    title: title.trim(),
                    sourceDomain: sourceDomain.trim().toLowerCase(),
                    targetLang,
                    estimatedDurationSec,
                    publish,
                    triggerAudioWarmup,
                    reason,
                  })
                }
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
