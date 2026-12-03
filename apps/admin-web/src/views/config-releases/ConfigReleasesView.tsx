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
  useT,
} from "@pcr/ui";
import { useState } from "react";
import { type AdminTranslator, getRegionLabel } from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { CONFIG_RELEASES_ZH_CN } from "@/i18n/zh-CN/config-releases.ts";
import { validateConfigCanaryInput } from "@/lib/admin-validators.ts";
import type { ConfigReleaseBundleView } from "@/lib/sample-admin-state.ts";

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
const RELEASES_DICT = { ...ADMIN_COMMON_ZH_CN, ...CONFIG_RELEASES_ZH_CN } as const;

interface ReleaseActionsGridProps {
  readonly t: AdminTranslator;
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
  t,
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
  const regionLabel = getRegionLabel(regionCode);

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
          <CardTitle>{t("releases.canary_card_title")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-ink-2">
              {t("releases.field_percent")}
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
              {t("releases.field_observation")}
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
              title={t("releases.publish_title")}
              description={t("releases.publish_description", {
                区域: regionLabel,
                比例: canaryPercent,
                秒数: minObservationSec,
              })}
              confirmLabel={t("releases.publish_label")}
              variant="default"
              localizedOnly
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
          <CardTitle>{t("releases.rollback_card_title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ConfirmAction
            title={t("releases.rollback_title")}
            description={t("releases.rollback_description", {
              区域: regionLabel,
              版本: release.active_config_version,
            })}
            confirmLabel={t("releases.rollback_label")}
            variant="destructive"
            localizedOnly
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
  const t = useT(RELEASES_DICT) as AdminTranslator;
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
            <CardTitle>{t("releases.title")}</CardTitle>
            <CardDescription>
              {t("releases.description", { 区域: getRegionLabel(regionCode) })}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={release.ed25519_verified ? "ok" : "destructive"}>
              {release.ed25519_verified ? t("releases.sig_valid") : t("releases.sig_invalid")}
            </Badge>
            <Badge variant={release.gate_attestation_verified ? "ok" : "destructive"}>
              {release.gate_attestation_verified
                ? t("releases.attest_valid")
                : t("releases.attest_invalid")}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("releases.active_version")}</div>
              <div className="mt-1 font-mono text-sm font-semibold text-ink">
                {release.active_config_version}
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("releases.canary_version")}</div>
              <div className="mt-1 font-mono text-sm font-semibold text-ink">
                {release.canary_config_version ?? t("releases.no_canary")}
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("releases.canary_bucket")}</div>
              <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                {t("releases.canary_summary", {
                  比例: release.canary_percent,
                  秒数: release.min_observation_sec,
                })}
              </div>
            </div>
            <div className="min-w-0 rounded-lg border border-rule bg-paper p-3">
              <div className="text-[11px] text-ink-muted">{t("releases.signing_key")}</div>
              <div className="mt-1 truncate font-mono text-xs font-medium text-ink">
                {release.signing_key_id}
              </div>
            </div>
          </div>

          <ConfigDiffViewer
            title={t("releases.diff_title", { 编号: release.release_id })}
            diffText={release.unified_diff_yaml}
            checksumSha256={release.bundle_sha256}
            localizedOnly
          />
        </CardContent>
      </Card>

      {canRelease ? (
        <ReleaseActionsGrid
          t={t}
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
