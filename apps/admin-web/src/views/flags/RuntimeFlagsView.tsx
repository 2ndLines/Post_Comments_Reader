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

function buildFlagColumns(): readonly ColumnDef<RuntimeFlagState, unknown>[] {
  return [
    { accessorKey: "flag_key", header: "白名单开关" },
    {
      accessorKey: "enabled",
      header: "当前状态",
      cell: ({ row }) => (
        <Badge variant={row.original.enabled ? "warn" : "ok"}>
          {row.original.enabled ? "ENABLED" : "DISABLED"}
        </Badge>
      ),
    },
    { accessorKey: "applied_instance_count", header: "已生效实例数" },
    {
      accessorKey: "apply_latency_sec",
      header: "全实例广播耗时（sec）",
      cell: ({ row }) => (
        <span className="font-mono tabular-nums">{row.original.apply_latency_sec} sec</span>
      ),
    },
    { accessorKey: "expires_at_epoch_ms", header: "自动过期时间戳（ms）" },
  ];
}

interface FlagMutationCardProps {
  readonly regionCode: RegionCode;
  readonly flagMaxHours: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onUpdateFlag: (payload: RuntimeFlagUpdatePayload) => void;
}

function FlagMutationCard({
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>变更白名单应急开关</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            开关标识
            <select
              value={flagKey}
              onChange={(e) => setFlagKey(e.target.value as RuntimeEmergencyFlagKey)}
              className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            >
              {WHITELISTED_FLAGS.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            目标状态
            <select
              value={enabled ? "true" : "false"}
              onChange={(e) => setEnabled(e.target.value === "true")}
              className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="true">开启（ENABLED）</option>
              <option value="false">关闭（DISABLED）</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
            有效期（ttl_hours，上限 {flagMaxHours} hours）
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
            title={`变更应急开关 ${flagKey}`}
            description={`将在 ${regionCode} 置为 ${enabled ? "ENABLED" : "DISABLED"}，有效期 ${ttlHours} hours。`}
            confirmLabel="广播变更"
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
  const canMutate = activeRole === "ops" || activeRole === "owner";
  const regionalFlags = useMemo(
    () => flags.filter((item) => item.region_code === regionCode),
    [flags, regionCode],
  );
  const columns = useMemo(() => buildFlagColumns(), []);

  return (
    <div data-view="flags" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>限时应急开关（热加载广播确认）</CardTitle>
            <CardDescription>
              所有应急开关强制绑定到期时间（ttl_hours &lt;= {flagMaxHours} hours），禁止永久开关。
            </CardDescription>
          </div>
          <Badge variant="outline">最长有效期 {flagMaxHours} hours</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={regionalFlags}
            columns={columns}
            searchPlaceholder="按开关名称筛选..."
            emptyMessage="当前区域暂无活跃应急开关记录。"
          />
        </CardContent>
      </Card>

      {canMutate ? (
        <FlagMutationCard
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
