import type {
  AdminRole,
  PublicCacheDenylistEntry,
  PublicCacheDenylistReason,
  RegionCode,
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
import { type AdminTranslator, getDenylistReasonLabel, getRegionLabel } from "@/i18n/labels.ts";
import { CACHE_DENYLIST_ZH_CN } from "@/i18n/zh-CN/cache-denylist.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";

const DENYLIST_REASONS: readonly PublicCacheDenylistReason[] = [
  "COMPLIANCE_TAKEDOWN",
  "COPYRIGHT_CLAIM",
  "CORRUPTED_AUDIO",
  "LOUDNESS_OUT_OF_SPEC",
];

const DENYLIST_DICT = { ...ADMIN_COMMON_ZH_CN, ...CACHE_DENYLIST_ZH_CN } as const;

export interface CacheDenylistSubmitPayload {
  readonly contentSha256: string;
  readonly reasonCode: PublicCacheDenylistReason;
  readonly reason: string;
}

export interface CacheDenylistViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly entries: readonly PublicCacheDenylistEntry[];
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onAddDenylist: (payload: CacheDenylistSubmitPayload) => void;
}

function buildDenylistColumns(
  t: AdminTranslator,
): readonly ColumnDef<PublicCacheDenylistEntry, unknown>[] {
  return [
    {
      accessorKey: "content_sha256",
      header: t("denylist.col_hash"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink">
          {row.original.content_sha256.slice(0, 20)}...
        </span>
      ),
    },
    {
      accessorKey: "reason_code",
      header: t("denylist.col_reason"),
      cell: ({ row }) => (
        <Badge variant="destructive">{getDenylistReasonLabel(t, row.original.reason_code)}</Badge>
      ),
    },
    {
      accessorKey: "purge_sla_sec",
      header: t("denylist.col_sla"),
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">
          {t("denylist.sla_value", { 秒数: row.original.purge_sla_sec })}
        </span>
      ),
    },
    {
      accessorKey: "enforced_at_epoch_ms",
      header: t("denylist.col_enforced"),
      cell: ({ row }) => (
        <span className="font-mono text-[11px] tabular-nums text-ink-2">
          {row.original.enforced_at_epoch_ms}
        </span>
      ),
    },
  ];
}

export function CacheDenylistView({
  activeRole,
  regionCode,
  entries,
  reauthValidUntilEpochMs,
  nowMs = Date.now(),
  onRequestReauth,
  onAddDenylist,
}: CacheDenylistViewProps) {
  const t = useT(DENYLIST_DICT) as AdminTranslator;
  const [contentSha256, setContentSha256] = useState("a".repeat(64));
  const [reasonCode, setReasonCode] = useState<PublicCacheDenylistReason>("COMPLIANCE_TAKEDOWN");

  const canOperate = activeRole === "ops" || activeRole === "compliance" || activeRole === "owner";
  const regionalEntries = useMemo(
    () => entries.filter((item) => item.region_code === regionCode),
    [entries, regionCode],
  );
  const columns = useMemo(() => buildDenylistColumns(t), [t]);
  const validHash = /^[0-9a-f]{64}$/.test(contentSha256.trim());

  return (
    <div data-view="cache-denylist" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("denylist.title")}</CardTitle>
            <CardDescription>{t("denylist.description")}</CardDescription>
          </div>
          <Badge variant="destructive">{t("denylist.badge_sync")}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalEntries}
            columns={columns}
            searchPlaceholder={t("denylist.search_placeholder")}
            emptyMessage={t("denylist.empty")}
          />
        </CardContent>
      </Card>

      {canOperate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("denylist.add_title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                {t("denylist.field_hash")}
                <input
                  type="text"
                  value={contentSha256}
                  onChange={(e) => setContentSha256(e.target.value)}
                  className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
                {t("denylist.field_reason")}
                <select
                  value={reasonCode}
                  onChange={(e) => setReasonCode(e.target.value as PublicCacheDenylistReason)}
                  className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
                >
                  {DENYLIST_REASONS.map((code) => (
                    <option key={code} value={code}>
                      {getDenylistReasonLabel(t, code)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {!validHash ? (
              <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
                {t("denylist.invalid_hash")}
              </div>
            ) : (
              <ConfirmAction
                title={t("denylist.confirm_title")}
                description={t("denylist.confirm_description", {
                  区域: getRegionLabel(regionCode),
                  摘要: contentSha256.slice(0, 16),
                  原因: getDenylistReasonLabel(t, reasonCode),
                })}
                confirmLabel={t("denylist.confirm_label")}
                variant="destructive"
                localizedOnly
                reauthValidUntilEpochMs={reauthValidUntilEpochMs}
                nowMs={nowMs}
                {...(onRequestReauth ? { onRequestReauth } : {})}
                onConfirm={({ reason }) =>
                  onAddDenylist({
                    contentSha256: contentSha256.trim(),
                    reasonCode,
                    reason,
                  })
                }
              />
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
