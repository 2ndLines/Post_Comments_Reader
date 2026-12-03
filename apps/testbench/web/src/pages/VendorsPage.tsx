import { useT } from "@pcr/ui";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { VENDORS_ZH_CN } from "@/i18n/zh-CN/vendors.ts";
import {
  type CurrencyCodeDto,
  exportVendorPricingYaml,
  fetchRegionVendors,
  type LlmProtocolDto,
  type LlmVendorItemDto,
  type LocalSecretStatusDto,
  runLocalVendorProbe,
  serializeVendorPricingToYaml,
  type TtsBillingModeDto,
  type UnitVendorItemDto,
  updateLocalVendorSecrets,
  type VendorCapabilityDto,
  type VendorPricingConfigDto,
  type VendorProbeResultDto,
} from "@/lib/api/vendors.ts";
import type { RegionCode, TestbenchAppEnv } from "@/lib/testbench-types.ts";

export interface VendorsPageProps {
  readonly appEnv: TestbenchAppEnv;
  readonly regionCode: RegionCode;
}

function defaultCurrencyForRegion(regionCode: RegionCode): CurrencyCodeDto {
  return regionCode === "CN-Region" ? "CNY" : "USD";
}

function defaultRelativePathForRegion(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "vendors/pricing/cn.yaml" : "vendors/pricing/intl.yaml";
}

function parseNonNegativeInt(raw: string, fallback: number): number {
  const num = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(num) || num < 0) {
    return fallback;
  }
  return num;
}

function buildProbeKey(capability: VendorCapabilityDto, index: number): string {
  return `${capability}:${index}`;
}

function defaultProtocolForCapability(capability: VendorCapabilityDto): string {
  if (capability === "llm") return "openai_compatible";
  if (capability === "tts") return "tts_http";
  return "asr_http";
}

function resolveSecretSourceKey(
  source: LocalSecretStatusDto["source"],
): "secrets.source_local_file" | "secrets.source_process_env" | "secrets.source_missing" {
  if (source === "local_file") return "secrets.source_local_file";
  if (source === "process_env") return "secrets.source_process_env";
  return "secrets.source_missing";
}

function buildNewLlmVendor(regionCode: RegionCode): LlmVendorItemDto {
  return {
    provider_id: "custom-provider",
    model_id: "custom-model",
    currency: defaultCurrencyForRegion(regionCode),
    input_micros_per_1m_tokens: 1000000,
    cached_input_micros_per_1m_tokens: 250000,
    output_micros_per_1m_tokens: 4000000,
    protocol: "openai_compatible",
    endpoint: "https://api.example.com/v1",
    api_key_env_var: "CUSTOM_LLM_API_KEY",
    enabled: true,
  };
}

function buildNewUnitVendor(capability: "tts" | "asr", regionCode: RegionCode): UnitVendorItemDto {
  if (capability === "tts") {
    return {
      provider_id: "custom-tts",
      model_id: "custom-tts-v1",
      currency: defaultCurrencyForRegion(regionCode),
      billing_mode: "PER_10K_CHARS",
      unit_price_micros: 2000000,
      protocol: "tts_http",
      endpoint: "https://tts.example.com/v1/synthesize",
      api_key_env_var: "CUSTOM_TTS_API_KEY",
      enabled: true,
    };
  }
  return {
    provider_id: "custom-asr",
    model_id: "custom-asr-v1",
    currency: defaultCurrencyForRegion(regionCode),
    billing_mode: "PER_MINUTE_AUDIO",
    unit_price_micros: 300000,
    protocol: "asr_http",
    endpoint: "https://asr.example.com/v1/transcribe",
    api_key_env_var: "CUSTOM_ASR_API_KEY",
    enabled: true,
  };
}

interface ProbeStatusCellProps {
  readonly isLocal: boolean;
  readonly probing: boolean;
  readonly result: VendorProbeResultDto | undefined;
  readonly onProbe: () => void;
}

function ProbeStatusCell({ isLocal, probing, result, onProbe }: ProbeStatusCellProps) {
  const t = useT(VENDORS_ZH_CN);
  return (
    <div className="space-y-1.5">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={!isLocal || probing}
        onClick={onProbe}
      >
        {probing ? t("action.probing") : t("action.probe")}
      </Button>
      {result ? (
        <div className="space-y-0.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <Badge variant={result.ok ? "ok" : "destructive"}>
              {result.ok ? t("probe.ok") : t("probe.fail")}
            </Badge>
            <span className="measured text-ink-muted">
              {t("probe.latency")} {result.latency_ms} {t("probe.ms")}
            </span>
          </div>
          <div className="max-w-[240px] break-words text-ink-muted">{result.detail}</div>
        </div>
      ) : null}
    </div>
  );
}

interface SecretsCardProps {
  readonly isLocal: boolean;
  readonly secrets: readonly LocalSecretStatusDto[];
  readonly drafts: Readonly<Record<string, string>>;
  readonly savingVar: string | null;
  readonly notice: string | null;
  readonly onDraftChange: (envVar: string, value: string) => void;
  readonly onSave: (envVar: string, value: string | null) => void;
}

function SecretsCard({
  isLocal,
  secrets,
  drafts,
  savingVar,
  notice,
  onDraftChange,
  onSave,
}: SecretsCardProps) {
  const t = useT(VENDORS_ZH_CN);
  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{t("section.secrets_title")}</CardTitle>
          <CardDescription>{t("section.secrets_desc")}</CardDescription>
        </div>
        {notice ? <Badge variant="ok">{notice}</Badge> : null}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-rule text-ink-muted">
              <th className="py-2 pr-3 font-medium">{t("secrets.col_var")}</th>
              <th className="py-2 pr-3 font-medium">{t("secrets.col_status")}</th>
              <th className="py-2 pr-3 font-medium">{t("secrets.col_source")}</th>
              <th className="py-2 pr-3 font-medium">{t("secrets.col_input")}</th>
              <th className="py-2 font-medium">{t("secrets.col_action")}</th>
            </tr>
          </thead>
          <tbody>
            {secrets.map((item) => {
              const sourceKey = resolveSecretSourceKey(item.source);
              const draft = drafts[item.env_var] ?? "";
              const isSaving = savingVar === item.env_var;
              const statusText = item.configured
                ? `${t("secrets.status_ready")} (${item.masked_tail ?? "****"})`
                : t("secrets.status_missing");
              return (
                <tr key={item.env_var} className="border-b border-rule/60 align-middle">
                  <td className="measured py-2 pr-3 font-medium text-ink">{item.env_var}</td>
                  <td className="py-2 pr-3">
                    <Badge variant={item.configured ? "ok" : "secondary"}>{statusText}</Badge>
                  </td>
                  <td className="py-2 pr-3 text-ink-muted">{t(sourceKey)}</td>
                  <td className="py-2 pr-3">
                    <input
                      type="password"
                      autoComplete="off"
                      disabled={!isLocal}
                      value={draft}
                      placeholder={t("secrets.placeholder")}
                      onChange={(e) => onDraftChange(item.env_var, e.target.value)}
                      className="w-full min-w-[220px] rounded border border-rule bg-paper px-2 py-1 text-xs text-ink"
                    />
                  </td>
                  <td className="py-2">
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        disabled={!isLocal || isSaving || draft.trim().length === 0}
                        onClick={() => onSave(item.env_var, draft)}
                      >
                        {t("secrets.save")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!isLocal || isSaving || !item.configured}
                        onClick={() => onSave(item.env_var, null)}
                      >
                        {t("secrets.clear")}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

interface LlmTableCardProps {
  readonly isLocal: boolean;
  readonly items: readonly LlmVendorItemDto[];
  readonly probeResults: Readonly<Record<string, VendorProbeResultDto>>;
  readonly probingKey: string | null;
  readonly onUpdate: (index: number, next: LlmVendorItemDto) => void;
  readonly onAdd: () => void;
  readonly onRemove: (index: number) => void;
  readonly onProbe: (index: number) => void;
}

function LlmTableCard({
  isLocal,
  items,
  probeResults,
  probingKey,
  onUpdate,
  onAdd,
  onRemove,
  onProbe,
}: LlmTableCardProps) {
  const t = useT(VENDORS_ZH_CN);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("section.llm_title")}</CardTitle>
        <Button type="button" variant="secondary" size="sm" disabled={!isLocal} onClick={onAdd}>
          {t("action.add_model")}
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full min-w-[960px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-rule text-ink-muted">
              <th className="py-2 pr-2 font-medium">{t("col.provider")}</th>
              <th className="py-2 pr-2 font-medium">{t("col.model")}</th>
              <th className="py-2 pr-2 font-medium">{t("col.protocol")}</th>
              <th className="py-2 pr-2 font-medium">{t("col.endpoint")}</th>
              <th className="py-2 pr-2 font-medium">{t("col.env_var")}</th>
              <th className="py-2 pr-2 font-medium">{t("col.pricing")}</th>
              <th className="py-2 font-medium">{t("col.probe")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, idx) => {
              const pKey = buildProbeKey("llm", idx);
              return (
                <tr key={pKey} className="border-b border-rule/60 align-top">
                  <td className="py-2 pr-2">
                    <input
                      disabled={!isLocal}
                      value={item.provider_id}
                      onChange={(e) => onUpdate(idx, { ...item, provider_id: e.target.value })}
                      className="w-28 rounded border border-rule bg-paper px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      disabled={!isLocal}
                      value={item.model_id}
                      onChange={(e) => onUpdate(idx, { ...item, model_id: e.target.value })}
                      className="w-40 rounded border border-rule bg-paper px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <select
                      disabled={!isLocal}
                      value={item.protocol ?? "openai_compatible"}
                      onChange={(e) =>
                        onUpdate(idx, { ...item, protocol: e.target.value as LlmProtocolDto })
                      }
                      className="rounded border border-rule bg-paper px-2 py-1 text-xs"
                    >
                      <option value="openai_compatible">{t("protocol.openai_compatible")}</option>
                      <option value="anthropic">{t("protocol.anthropic")}</option>
                      <option value="gemini">{t("protocol.gemini")}</option>
                    </select>
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      disabled={!isLocal}
                      value={item.endpoint ?? ""}
                      onChange={(e) => onUpdate(idx, { ...item, endpoint: e.target.value })}
                      className="w-56 rounded border border-rule bg-paper px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      disabled={!isLocal}
                      value={item.api_key_env_var ?? ""}
                      onChange={(e) => onUpdate(idx, { ...item, api_key_env_var: e.target.value })}
                      className="measured w-40 rounded border border-rule bg-paper px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <div className="space-y-1">
                      <select
                        disabled={!isLocal}
                        value={item.currency}
                        onChange={(e) =>
                          onUpdate(idx, { ...item, currency: e.target.value as CurrencyCodeDto })
                        }
                        className="rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                      >
                        <option value="CNY">{t("currency.CNY")}</option>
                        <option value="USD">{t("currency.USD")}</option>
                      </select>
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-ink-muted">{t("field.input_price")}</span>
                        <input
                          type="number"
                          disabled={!isLocal}
                          value={item.input_micros_per_1m_tokens}
                          onChange={(e) =>
                            onUpdate(idx, {
                              ...item,
                              input_micros_per_1m_tokens: parseNonNegativeInt(
                                e.target.value,
                                item.input_micros_per_1m_tokens,
                              ),
                            })
                          }
                          className="measured w-24 rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] text-ink-muted">
                          {t("field.output_price")}
                        </span>
                        <input
                          type="number"
                          disabled={!isLocal}
                          value={item.output_micros_per_1m_tokens}
                          onChange={(e) =>
                            onUpdate(idx, {
                              ...item,
                              output_micros_per_1m_tokens: parseNonNegativeInt(
                                e.target.value,
                                item.output_micros_per_1m_tokens,
                              ),
                            })
                          }
                          className="measured w-24 rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                        />
                      </div>
                    </div>
                  </td>
                  <td className="py-2">
                    <div className="space-y-1.5">
                      <ProbeStatusCell
                        isLocal={isLocal}
                        probing={probingKey === pKey}
                        result={probeResults[pKey]}
                        onProbe={() => onProbe(idx)}
                      />
                      {isLocal && items.length > 1 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onRemove(idx)}
                        >
                          {t("action.remove_model")}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

interface UnitVendorTableCardProps {
  readonly title: string;
  readonly capability: "tts" | "asr";
  readonly isLocal: boolean;
  readonly items: readonly UnitVendorItemDto[];
  readonly probeResults: Readonly<Record<string, VendorProbeResultDto>>;
  readonly probingKey: string | null;
  readonly minKeepCount: number;
  readonly onUpdate: (index: number, next: UnitVendorItemDto) => void;
  readonly onAdd: () => void;
  readonly onRemove: (index: number) => void;
  readonly onProbe: (index: number) => void;
}

function UnitVendorTableCard({
  title,
  capability,
  isLocal,
  items,
  probeResults,
  probingKey,
  minKeepCount,
  onUpdate,
  onAdd,
  onRemove,
  onProbe,
}: UnitVendorTableCardProps) {
  const t = useT(VENDORS_ZH_CN);
  const protocolOptions =
    capability === "tts"
      ? (["tts_http", "tts_ws", "openai_compatible"] as const)
      : (["asr_http", "openai_compatible"] as const);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <Button type="button" variant="secondary" size="sm" disabled={!isLocal} onClick={onAdd}>
          {t("action.add_model")}
        </Button>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {items.length === 0 ? (
          <div className="py-4 text-xs text-ink-muted">{t("empty.models")}</div>
        ) : (
          <table className="w-full min-w-[960px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-rule text-ink-muted">
                <th className="py-2 pr-2 font-medium">{t("col.provider")}</th>
                <th className="py-2 pr-2 font-medium">{t("col.model")}</th>
                <th className="py-2 pr-2 font-medium">{t("col.protocol")}</th>
                <th className="py-2 pr-2 font-medium">{t("col.endpoint")}</th>
                <th className="py-2 pr-2 font-medium">{t("col.env_var")}</th>
                <th className="py-2 pr-2 font-medium">{t("col.pricing")}</th>
                <th className="py-2 font-medium">{t("col.probe")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => {
                const pKey = buildProbeKey(capability, idx);
                return (
                  <tr key={pKey} className="border-b border-rule/60 align-top">
                    <td className="py-2 pr-2">
                      <input
                        disabled={!isLocal}
                        value={item.provider_id}
                        onChange={(e) => onUpdate(idx, { ...item, provider_id: e.target.value })}
                        className="w-28 rounded border border-rule bg-paper px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        disabled={!isLocal}
                        value={item.model_id}
                        onChange={(e) => onUpdate(idx, { ...item, model_id: e.target.value })}
                        className="w-40 rounded border border-rule bg-paper px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <select
                        disabled={!isLocal}
                        value={item.protocol ?? protocolOptions[0]}
                        onChange={(e) =>
                          onUpdate(idx, {
                            ...item,
                            protocol: e.target.value as NonNullable<UnitVendorItemDto["protocol"]>,
                          })
                        }
                        className="rounded border border-rule bg-paper px-2 py-1 text-xs"
                      >
                        {protocolOptions.map((proto) => (
                          <option key={proto} value={proto}>
                            {t(`protocol.${proto}`)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        disabled={!isLocal}
                        value={item.endpoint ?? ""}
                        onChange={(e) => onUpdate(idx, { ...item, endpoint: e.target.value })}
                        className="w-56 rounded border border-rule bg-paper px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        disabled={!isLocal}
                        value={item.api_key_env_var ?? ""}
                        onChange={(e) =>
                          onUpdate(idx, { ...item, api_key_env_var: e.target.value })
                        }
                        className="measured w-40 rounded border border-rule bg-paper px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1">
                          <select
                            disabled={!isLocal}
                            value={item.currency}
                            onChange={(e) =>
                              onUpdate(idx, {
                                ...item,
                                currency: e.target.value as CurrencyCodeDto,
                              })
                            }
                            className="rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                          >
                            <option value="CNY">{t("currency.CNY")}</option>
                            <option value="USD">{t("currency.USD")}</option>
                          </select>
                          <select
                            disabled={!isLocal}
                            value={item.billing_mode}
                            onChange={(e) =>
                              onUpdate(idx, {
                                ...item,
                                billing_mode: e.target.value as TtsBillingModeDto,
                              })
                            }
                            className="rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                          >
                            <option value="PER_10K_CHARS">{t("billing.PER_10K_CHARS")}</option>
                            <option value="PER_1M_TOKENS">{t("billing.PER_1M_TOKENS")}</option>
                            <option value="PER_MINUTE_AUDIO">
                              {t("billing.PER_MINUTE_AUDIO")}
                            </option>
                          </select>
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="text-[11px] text-ink-muted">
                            {t("field.unit_price")}
                          </span>
                          <input
                            type="number"
                            disabled={!isLocal}
                            value={item.unit_price_micros}
                            onChange={(e) =>
                              onUpdate(idx, {
                                ...item,
                                unit_price_micros: parseNonNegativeInt(
                                  e.target.value,
                                  item.unit_price_micros,
                                ),
                              })
                            }
                            className="measured w-24 rounded border border-rule bg-paper px-1.5 py-0.5 text-[11px]"
                          />
                        </div>
                      </div>
                    </td>
                    <td className="py-2">
                      <div className="space-y-1.5">
                        <ProbeStatusCell
                          isLocal={isLocal}
                          probing={probingKey === pKey}
                          result={probeResults[pKey]}
                          onProbe={() => onProbe(idx)}
                        />
                        {isLocal && items.length > minKeepCount ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemove(idx)}
                          >
                            {t("action.remove_model")}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

interface VendorsHeaderCardProps {
  readonly isLocal: boolean;
  readonly llmCount: number;
  readonly ttsCount: number;
  readonly asrCount: number;
  readonly readySecretCount: number;
  readonly totalSecretCount: number;
  readonly probeMode: "mock" | "live";
  readonly exporting: boolean;
  readonly canExport: boolean;
  readonly exportStatus: string | null;
  readonly errorMsg: string | null;
  readonly onProbeModeChange: (mode: "mock" | "live") => void;
  readonly onReload: () => void;
  readonly onExport: () => void;
}

function VendorsHeaderCard(props: VendorsHeaderCardProps) {
  const t = useT(VENDORS_ZH_CN);
  const badgeText = props.isLocal ? t("badge.local_editable") : t("badge.staging_readonly");
  const exportLabel = props.exporting ? t("toolbar.exporting") : t("toolbar.export");

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{t("page.title")}</CardTitle>
          <CardDescription>{t("page.subtitle")}</CardDescription>
        </div>
        <Badge variant={props.isLocal ? "ok" : "secondary"}>{badgeText}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {!props.isLocal ? (
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs text-ink-muted">
            {t("toolbar.staging_notice")}
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("summary.llm_count")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">{props.llmCount}</div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("summary.tts_count")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">{props.ttsCount}</div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("summary.asr_count")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">{props.asrCount}</div>
          </div>
          <div className="rounded-lg border border-rule bg-paper p-3 text-xs">
            <div className="text-[11px] text-ink-muted">{t("summary.secrets_ready")}</div>
            <div className="measured mt-1 text-base font-semibold text-ink">
              {props.readySecretCount} / {props.totalSecretCount}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-xs text-ink-muted">
            <span>{t("toolbar.probe_mode")}</span>
            <select
              disabled={!props.isLocal}
              value={props.probeMode}
              onChange={(e) => props.onProbeModeChange(e.target.value as "mock" | "live")}
              className="rounded border border-rule bg-paper px-2 py-1 text-xs text-ink"
            >
              <option value="mock">{t("toolbar.mode_mock")}</option>
              <option value="live">{t("toolbar.mode_live")}</option>
            </select>
          </label>
          <Button type="button" variant="secondary" size="sm" onClick={props.onReload}>
            {t("toolbar.reload")}
          </Button>
          <Button type="button" size="sm" disabled={!props.canExport} onClick={props.onExport}>
            {exportLabel}
          </Button>
          {props.exportStatus ? (
            <span className="text-xs text-ink-muted">{props.exportStatus}</span>
          ) : null}
        </div>

        {props.errorMsg ? (
          <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
            {t("status.load_failed")}
            {props.errorMsg}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function VendorsPage({ appEnv, regionCode }: VendorsPageProps) {
  const t = useT(VENDORS_ZH_CN);
  const isLocal = appEnv === "local";

  const [config, setConfig] = useState<VendorPricingConfigDto | null>(null);
  const [relativePath, setRelativePath] = useState<string>(
    defaultRelativePathForRegion(regionCode),
  );
  const [secrets, setSecrets] = useState<readonly LocalSecretStatusDto[]>([]);
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [savingVar, setSavingVar] = useState<string | null>(null);
  const [secretNotice, setSecretNotice] = useState<string | null>(null);
  const [probeMode, setProbeMode] = useState<"mock" | "live">("mock");
  const [probeResults, setProbeResults] = useState<Record<string, VendorProbeResultDto>>({});
  const [probingKey, setProbingKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setExportStatus(null);
    try {
      const data = await fetchRegionVendors(regionCode, isLocal);
      setConfig(data.config);
      setRelativePath(data.relative_path);
      setSecrets(data.secrets);
      setProbeResults({});
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [regionCode, isLocal]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  async function handleSaveSecret(envVar: string, value: string | null) {
    setSavingVar(envVar);
    setSecretNotice(null);
    setErrorMsg(null);
    try {
      const res = await updateLocalVendorSecrets({ [envVar]: value });
      setSecrets((prev) => {
        const map = new Map(prev.map((item) => [item.env_var, item]));
        for (const updated of res.secrets) {
          map.set(updated.env_var, updated);
        }
        return [...map.values()].sort((a, b) => a.env_var.localeCompare(b.env_var));
      });
      setSecretDrafts((prev) => ({ ...prev, [envVar]: "" }));
      setSecretNotice(t("secrets.saved_notice"));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingVar(null);
    }
  }

  async function handleProbeItem(
    capability: VendorCapabilityDto,
    index: number,
    item: {
      readonly provider_id: string;
      readonly model_id: string;
      readonly protocol?: string;
      readonly endpoint?: string;
      readonly api_key_env_var?: string;
    },
  ) {
    const pKey = buildProbeKey(capability, index);
    setProbingKey(pKey);
    setErrorMsg(null);
    try {
      const result = await runLocalVendorProbe({
        region_code: regionCode,
        capability,
        provider_id: item.provider_id,
        model_id: item.model_id,
        protocol: item.protocol ?? defaultProtocolForCapability(capability),
        endpoint: item.endpoint ?? "",
        ...(item.api_key_env_var ? { api_key_env_var: item.api_key_env_var } : {}),
        mode: probeMode,
      });
      setProbeResults((prev) => ({ ...prev, [pKey]: result }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProbingKey(null);
    }
  }

  async function handleExportConfig() {
    if (!config) return;
    setExporting(true);
    setErrorMsg(null);
    setExportStatus(null);
    try {
      const yamlContent = serializeVendorPricingToYaml(config);
      const res = await exportVendorPricingYaml({
        relative_path: relativePath,
        yaml_content: yamlContent,
      });
      setExportStatus(`${t("toolbar.export_success")}${res.sha256.slice(0, 12)}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  function updateConfig(updater: (prev: VendorPricingConfigDto) => VendorPricingConfigDto) {
    setConfig((prev) => (prev ? updater(prev) : prev));
  }

  const readySecretCount = secrets.filter((s) => s.configured).length;
  const llmCount = config ? config.llm_vendors.length : 0;
  const ttsCount = config ? config.tts_vendors.length : 0;
  const asrCount = config?.asr_vendors ? config.asr_vendors.length : 0;

  return (
    <section data-stub-page="vendors" className="space-y-4">
      <VendorsHeaderCard
        isLocal={isLocal}
        llmCount={llmCount}
        ttsCount={ttsCount}
        asrCount={asrCount}
        readySecretCount={readySecretCount}
        totalSecretCount={secrets.length}
        probeMode={probeMode}
        exporting={exporting}
        canExport={isLocal && !exporting && config !== null}
        exportStatus={exportStatus}
        errorMsg={errorMsg}
        onProbeModeChange={setProbeMode}
        onReload={() => void loadConfig()}
        onExport={() => void handleExportConfig()}
      />

      {isLocal ? (
        <SecretsCard
          isLocal={isLocal}
          secrets={secrets}
          drafts={secretDrafts}
          savingVar={savingVar}
          notice={secretNotice}
          onDraftChange={(envVar, val) => setSecretDrafts((prev) => ({ ...prev, [envVar]: val }))}
          onSave={(envVar, val) => void handleSaveSecret(envVar, val)}
        />
      ) : null}

      {loading && config === null ? (
        <div className="text-xs text-ink-muted">{t("status.loading")}</div>
      ) : null}

      {config ? (
        <>
          <LlmTableCard
            isLocal={isLocal}
            items={config.llm_vendors}
            probeResults={probeResults}
            probingKey={probingKey}
            onUpdate={(idx, next) =>
              updateConfig((prev) => ({
                ...prev,
                llm_vendors: prev.llm_vendors.map((v, i) => (i === idx ? next : v)),
              }))
            }
            onAdd={() =>
              updateConfig((prev) => ({
                ...prev,
                llm_vendors: [...prev.llm_vendors, buildNewLlmVendor(regionCode)],
              }))
            }
            onRemove={(idx) =>
              updateConfig((prev) => ({
                ...prev,
                llm_vendors: prev.llm_vendors.filter((_, i) => i !== idx),
              }))
            }
            onProbe={(idx) => {
              const target = config.llm_vendors[idx];
              if (target) void handleProbeItem("llm", idx, target);
            }}
          />

          <UnitVendorTableCard
            title={t("section.tts_title")}
            capability="tts"
            isLocal={isLocal}
            items={config.tts_vendors}
            probeResults={probeResults}
            probingKey={probingKey}
            minKeepCount={1}
            onUpdate={(idx, next) =>
              updateConfig((prev) => ({
                ...prev,
                tts_vendors: prev.tts_vendors.map((v, i) => (i === idx ? next : v)),
              }))
            }
            onAdd={() =>
              updateConfig((prev) => ({
                ...prev,
                tts_vendors: [...prev.tts_vendors, buildNewUnitVendor("tts", regionCode)],
              }))
            }
            onRemove={(idx) =>
              updateConfig((prev) => ({
                ...prev,
                tts_vendors: prev.tts_vendors.filter((_, i) => i !== idx),
              }))
            }
            onProbe={(idx) => {
              const target = config.tts_vendors[idx];
              if (target) void handleProbeItem("tts", idx, target);
            }}
          />

          <UnitVendorTableCard
            title={t("section.asr_title")}
            capability="asr"
            isLocal={isLocal}
            items={config.asr_vendors ?? []}
            probeResults={probeResults}
            probingKey={probingKey}
            minKeepCount={0}
            onUpdate={(idx, next) =>
              updateConfig((prev) => ({
                ...prev,
                asr_vendors: (prev.asr_vendors ?? []).map((v, i) => (i === idx ? next : v)),
              }))
            }
            onAdd={() =>
              updateConfig((prev) => ({
                ...prev,
                asr_vendors: [...(prev.asr_vendors ?? []), buildNewUnitVendor("asr", regionCode)],
              }))
            }
            onRemove={(idx) =>
              updateConfig((prev) => ({
                ...prev,
                asr_vendors: (prev.asr_vendors ?? []).filter((_, i) => i !== idx),
              }))
            }
            onProbe={(idx) => {
              const target = (config.asr_vendors ?? [])[idx];
              if (target) void handleProbeItem("asr", idx, target);
            }}
          />
        </>
      ) : null}
    </section>
  );
}
