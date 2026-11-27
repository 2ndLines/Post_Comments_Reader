import { type AdminTranslator, getRegionLabel, getRuntimeFlagLabel } from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { FLAGS_ZH_CN } from "@/i18n/zh-CN/flags.ts";
import { validateRuntimeFlagTtl } from "@/lib/admin-validators.ts";
import type {
  AdminRole,
  RegionCode,
  RuntimeEmergencyFlagKey,
  RuntimeFlagState,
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

export { validateRuntimeFlagTtl };

const WHITELISTED_FLAGS: readonly RuntimeEmergencyFlagKey[] = [
  "cloud_degrade_active",
  "charge_shared_cache_hit",
  "disable_primary_tts",
  "disable_hedged_tts",
  "pause_new_streams",
];

const FLAGS_DICT = { ...ADMIN_COMMON_ZH_CN, ...FLAGS_ZH_CN } as const;

export interface RuntimeFlagUpdatePayload {
  readonly flagKey: RuntimeEmergencyFlagKey;
  readonly enabled: boolean;
  readonly ttlHours: number;
  readonly reason: string;
}

export interface RuntimeFlagsViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly flags: readonly RuntimeFlagState[];
  readonly flagMaxHours: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onUpdateFlag: (payload: RuntimeFlagUpdatePayload) => void;
}

function buildFlagColumns(t: AdminTranslator): readonly ColumnDef<RuntimeFlagState, unknown>[] {
  return [
    {
      accessorKey: "flag_key",
      header: t("flags.col_key"),
      cell: ({ row }) => <span>{getRuntimeFlagLabel(t, row.original.flag_key)}</span>,
    },
    {
      accessorKey: "enabled",
      header: t("flags.col_enabled"),
      cell: ({ row }) => (
        <Badge variant={row.original.enabled ? "warn" : "ok"}>
          {row.original.enabled ? t("flags.status_enabled") : t("flags.status_disabled")}
        </Badge>
      ),
    },
    { accessorKey: "applied_instance_count", header: t("flags.col_instances") },
    {
      accessorKey: "apply_latency_sec",
      header: t("flags.col_latency"),
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">
          {t("flags.latency_value", { 秒数: row.original.apply_latency_sec })}
        </span>
      ),
    },
    { accessorKey: "expires_at_epoch_ms", header: t("flags.col_expires") },
  ];
}

interface FlagMutationCardProps {
  readonly t: AdminTranslator;
  readonly regionCode: RegionCode;
  readonly flagMaxHours: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onUpdateFlag: (payload: RuntimeFlagUpdatePayload) => void;
}

function FlagMutationCard({
  t,
  regionCode,
  flagMaxHours,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onUpdateFlag,
}: FlagMutationCardProps) {
  const [flagKey, setFlagKey] = useState<RuntimeEmergencyFlagKey>("disable_hedged_tts");
  const [enabled, setEnabled] = useState(true);
  const [ttlHours, setTtlHours] = useState(Math.min(4, flagMaxHours));
  const ttlValidation = validateRuntimeFlagTtl(ttlHours, flagMaxHours);

  function handleConfirm({ reason }: { readonly reason: string }) {
    if (!validateRuntimeFlagTtl(ttlHours, flagMaxHours).valid) {
      return;
    }
    onUpdateFlag({ flagKey, enabled, ttlHours, reason });
  }

  const flagLabel = getRuntimeFlagLabel(t, flagKey);
  const targetStateLabel = enabled ? t("flags.option_enabled") : t("flags.option_disabled");

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("flags.mutate_title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            {t("flags.field_key")}
            <select
              value={flagKey}
              onChange={(e) => setFlagKey(e.target.value as RuntimeEmergencyFlagKey)}
              className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              {WHITELISTED_FLAGS.map((key) => (
                <option key={key} value={key}>
                  {getRuntimeFlagLabel(t, key)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            {t("flags.field_target")}
            <select
              value={enabled ? "true" : "false"}
              onChange={(e) => setEnabled(e.target.value === "true")}
              className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="true">{t("flags.option_enabled")}</option>
              <option value="false">{t("flags.option_disabled")}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            {t("flags.field_ttl", { 上限: flagMaxHours })}
            <input
              type="number"
              min={1}
              max={flagMaxHours}
              value={Number.isFinite(ttlHours) ? ttlHours : ""}
              onChange={(e) => setTtlHours(Number(e.target.value))}
              className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>
        </div>

        {!ttlValidation.valid ? (
          <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
            {ttlValidation.message}
          </div>
        ) : (
          <ConfirmAction
            title={t("flags.confirm_title", { 开关: flagLabel })}
            description={t("flags.confirm_description", {
              区域: getRegionLabel(regionCode),
              状态: targetStateLabel,
              小时: ttlHours,
            })}
            confirmLabel={t("flags.confirm_label")}
            localizedOnly
            reauthValidUntilEpochMs={reauthValidUntilEpochMs}
            {...(nowMs !== undefined ? { nowMs } : {})}
            {...(onRequestReauth ? { onRequestReauth } : {})}
            onConfirm={handleConfirm}
          />
        )}
      </CardContent>
    </Card>
  );
}

export function RuntimeFlagsView({
  activeRole,
  regionCode,
  flags,
  flagMaxHours,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onUpdateFlag,
}: RuntimeFlagsViewProps) {
  const t = useT(FLAGS_DICT) as AdminTranslator;
  const canMutate = activeRole === "ops" || activeRole === "owner";
  const regionalFlags = useMemo(
    () => flags.filter((item) => item.region_code === regionCode),
    [flags, regionCode],
  );
  const columns = useMemo(() => buildFlagColumns(t), [t]);

  return (
    <div data-view="flags" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("flags.title")}</CardTitle>
            <CardDescription>{t("flags.description", { 上限: flagMaxHours })}</CardDescription>
          </div>
          <Badge variant="outline">{t("flags.badge_max", { 上限: flagMaxHours })}</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalFlags}
            columns={columns}
            searchPlaceholder={t("flags.search_placeholder")}
            emptyMessage={t("flags.empty")}
          />
        </CardContent>
      </Card>

      {canMutate ? (
        <FlagMutationCard
          t={t}
          regionCode={regionCode}
          flagMaxHours={flagMaxHours}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          {...(nowMs !== undefined ? { nowMs } : {})}
          {...(onRequestReauth ? { onRequestReauth } : {})}
          onUpdateFlag={onUpdateFlag}
        />
      ) : null}
    </div>
  );
}
