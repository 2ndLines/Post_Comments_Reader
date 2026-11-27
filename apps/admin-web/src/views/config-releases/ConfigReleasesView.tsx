import { validateConfigCanaryInput } from "@/lib/admin-validators.ts";
import type { ConfigReleaseBundleView } from "@/lib/sample-admin-state.ts";
import type { AdminRole, RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigDiffViewer,
  ConfirmAction,
} from "@pcr/ui";
import { useState } from "react";

export { validateConfigCanaryInput };

export interface ConfigCanaryActionPayload {
  readonly canaryPercent: number;
  readonly minObservationSec: number;
  readonly reason: string;
}

export interface ConfigReleasesViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly release: ConfigReleaseBundleView;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onPublishCanary: (payload: ConfigCanaryActionPayload) => void;
  readonly onRollback: (payload: {
    readonly targetConfigVersion: string;
    readonly reason: string;
  }) => void;
}

const CANARY_STEPS: readonly number[] = [5, 10, 25, 50, 100];

interface ReleaseActionsGridProps {
  readonly regionCode: RegionCode;
  readonly release: ConfigReleaseBundleView;
  readonly canaryPercent: number;
  readonly minObservationSec: number;
  readonly reauthValidUntilEpochMs: number | null;
  readonly nowMs?: number;
  readonly onRequestReauth?: () => void;
  readonly onCanaryPercentChange: (pct: number) => void;
  readonly onMinObservationSecChange: (sec: number) => void;
  readonly onPublishCanary: (payload: ConfigCanaryActionPayload) => void;
  readonly onRollback: (payload: {
    readonly targetConfigVersion: string;
    readonly reason: string;
  }) => void;
}

function ReleaseActionsGrid({
  regionCode,
  release,
  canaryPercent,
  minObservationSec,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onCanaryPercentChange,
  onMinObservationSecChange,
  onPublishCanary,
  onRollback,
}: ReleaseActionsGridProps) {
  const validation = validateConfigCanaryInput({
    canaryPercent,
    minObservationSec,
    ed25519Verified: release.ed25519_verified,
    gateAttestationVerified: release.gate_attestation_verified,
  });

  function handlePublishConfirm({ reason }: { readonly reason: string }) {
    const ok = validateConfigCanaryInput({
      canaryPercent,
      minObservationSec,
      ed25519Verified: release.ed25519_verified,
      gateAttestationVerified: release.gate_attestation_verified,
    });
    if (ok.valid) {
      onPublishCanary({ canaryPercent, minObservationSec, reason });
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>推进灰度分桶比例</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
              目标灰度比例
              <select
                value={canaryPercent}
                onChange={(e) => onCanaryPercentChange(Number(e.target.value))}
                className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
              >
                {CANARY_STEPS.map((pct) => (
                  <option key={pct} value={pct}>
                    {pct}%
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
              最短观察期（sec）
              <input
                type="number"
                min={60}
                value={Number.isFinite(minObservationSec) ? minObservationSec : ""}
                onChange={(e) => onMinObservationSecChange(Number(e.target.value))}
                className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
              />
            </label>
          </div>
          {validation.valid ? (
            <ConfirmAction
              title="确认发布灰度配置"
              description={`将 ${regionCode} 灰度比例调整至 ${canaryPercent}%，最短观察期 ${minObservationSec} sec。`}
              confirmLabel="执行灰度发布"
              variant="default"
              reauthValidUntilEpochMs={reauthValidUntilEpochMs}
              {...(nowMs !== undefined ? { nowMs } : {})}
              {...(onRequestReauth ? { onRequestReauth } : {})}
              onConfirm={handlePublishConfirm}
            />
          ) : (
            <div className="rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-xs text-bad">
              {validation.message}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>一键回滚至稳定主版本</CardTitle>
        </CardHeader>
        <CardContent>
          <ConfirmAction
            title="执行紧急配置回滚"
            description={`立即将 ${regionCode} 流量全部切回稳定版本 ${release.active_config_version}。`}
            confirmLabel="立即回滚"
            variant="destructive"
            reauthValidUntilEpochMs={reauthValidUntilEpochMs}
            {...(nowMs !== undefined ? { nowMs } : {})}
            {...(onRequestReauth ? { onRequestReauth } : {})}
            onConfirm={({ reason }) =>
              onRollback({ targetConfigVersion: release.active_config_version, reason })
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}

export function ConfigReleasesView({
  activeRole,
  regionCode,
  release,
  reauthValidUntilEpochMs,
  nowMs,
  onRequestReauth,
  onPublishCanary,
  onRollback,
}: ConfigReleasesViewProps) {
  const [canaryPercent, setCanaryPercent] = useState(
    release.canary_percent > 0 ? release.canary_percent : 10,
  );
  const [minObservationSec, setMinObservationSec] = useState(
    Math.max(600, release.min_observation_sec),
  );
  const canRelease = activeRole === "ops" || activeRole === "owner";

  return (
    <div data-view="config-releases" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>签名配置包灰度发布与一键回滚</CardTitle>
            <CardDescription>
              发布包必须同时通过 Ed25519 制品签名与测试台架 JWS 门禁证明校验 · 区域{" "}
              <span className="font-mono">{regionCode}</span>
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={release.ed25519_verified ? "ok" : "destructive"}>
              {release.ed25519_verified ? "Ed25519 签名有效" : "Ed25519 验签失败"}
            </Badge>
            <Badge variant={release.gate_attestation_verified ? "ok" : "destructive"}>
              {release.gate_attestation_verified ? "JWS 门禁证明有效" : "缺少门禁证明"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">当前主版本</div>
              <div className="mt-1 font-mono text-sm font-semibold text-ink">
                {release.active_config_version}
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">灰度候选版本</div>
              <div className="mt-1 font-mono text-sm font-semibold text-ink">
                {release.canary_config_version ?? "无活跃灰度"}
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">当前灰度分桶</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                {release.canary_percent}% · 观察期 {release.min_observation_sec} sec
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">签名密钥 ID</div>
              <div className="mt-1 truncate font-mono text-xs font-medium text-ink">
                {release.signing_key_id}
              </div>
            </div>
          </div>

          <ConfigDiffViewer
            title={`release/${release.release_id}.yaml`}
            diffText={release.unified_diff_yaml}
            checksumSha256={release.bundle_sha256}
          />
        </CardContent>
      </Card>

      {canRelease ? (
        <ReleaseActionsGrid
          regionCode={regionCode}
          release={release}
          canaryPercent={canaryPercent}
          minObservationSec={minObservationSec}
          reauthValidUntilEpochMs={reauthValidUntilEpochMs}
          {...(nowMs !== undefined ? { nowMs } : {})}
          {...(onRequestReauth ? { onRequestReauth } : {})}
          onCanaryPercentChange={setCanaryPercent}
          onMinObservationSecChange={setMinObservationSec}
          onPublishCanary={onPublishCanary}
          onRollback={onRollback}
        />
      ) : null}
    </div>
  );
}
