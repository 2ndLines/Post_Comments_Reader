import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import type {
  DensityTier,
  PerPostOverride,
  PlaybackStyle,
  RunOverrideConfig,
  TargetLanguageCode,
  TierCode,
} from "@/lib/api/run.ts";
import type { EvidenceLevel, RegionCode } from "@/lib/testbench-types.ts";
import { useT } from "@pcr/ui";

export interface OverridePickerProps {
  readonly value: RunOverrideConfig;
  readonly onChange: (next: RunOverrideConfig) => void;
}

const EXEMPT_LANG_OPTIONS: readonly {
  readonly code: TargetLanguageCode;
  readonly labelKey: keyof typeof COMMON_ZH_CN;
}[] = [
  { code: "zh-CN", labelKey: "override.lang_zh_cn" },
  { code: "en-US", labelKey: "override.lang_en_us" },
  { code: "ja-JP", labelKey: "override.lang_ja_jp" },
  { code: "ko-KR", labelKey: "override.lang_ko_kr" },
];

export function OverridePicker({ value, onChange }: OverridePickerProps) {
  const t = useT(COMMON_ZH_CN);

  function toggleExemptLang(code: TargetLanguageCode): void {
    const exists = value.exemptLangs.includes(code);
    const next = exists
      ? value.exemptLangs.filter((item) => item !== code)
      : [...value.exemptLangs, code];
    onChange({ ...value, exemptLangs: next });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("override.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.region_label")}
            <select
              aria-label={t("override.region_label")}
              value={value.regionCode}
              onChange={(e) => onChange({ ...value, regionCode: e.target.value as RegionCode })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="CN-Region">{t("region.CN-Region")}</option>
              <option value="Global-Region">{t("region.Global-Region")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.tier_label")}
            <select
              aria-label={t("override.tier_label")}
              value={value.tierCode}
              onChange={(e) => onChange({ ...value, tierCode: e.target.value as TierCode })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="FREE">{t("override.tier_free")}</option>
              <option value="PLUS">{t("override.tier_plus")}</option>
              <option value="PRO">{t("override.tier_pro")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.density_label")}
            <select
              aria-label={t("override.density_label")}
              value={value.densityTier}
              onChange={(e) => onChange({ ...value, densityTier: e.target.value as DensityTier })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="BRIEF">{t("override.density_brief")}</option>
              <option value="STANDARD">{t("override.density_standard")}</option>
              <option value="DEEP">{t("override.density_deep")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.style_label")}
            <select
              aria-label={t("override.style_label")}
              value={value.playbackStyle}
              onChange={(e) =>
                onChange({ ...value, playbackStyle: e.target.value as PlaybackStyle })
              }
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="SOLO_RADIO">{t("override.style_solo")}</option>
              <option value="ROUNDTABLE">{t("override.style_roundtable")}</option>
              <option value="FIRESIDE">{t("override.style_fireside")}</option>
              <option value="RAPID_FIRE">{t("override.style_rapid")}</option>
              <option value="CROWDSOURCED_LIST">{t("override.style_crowd")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.target_lang_label")}
            <select
              aria-label={t("override.target_lang_label")}
              value={value.targetLang}
              onChange={(e) =>
                onChange({ ...value, targetLang: e.target.value as TargetLanguageCode })
              }
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="zh-CN">{t("override.lang_zh_cn")}</option>
              <option value="zh-TW">{t("override.lang_zh_tw")}</option>
              <option value="en-US">{t("override.lang_en_us")}</option>
              <option value="ja-JP">{t("override.lang_ja_jp")}</option>
              <option value="ko-KR">{t("override.lang_ko_kr")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.read_mode_label")}
            <select
              aria-label={t("override.read_mode_label")}
              value={value.readMode}
              onChange={(e) => onChange({ ...value, readMode: e.target.value as PerPostOverride })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="AUTO">{t("override.read_auto")}</option>
              <option value="TRANSLATED_ONLY">{t("override.read_translated")}</option>
              <option value="ORIGINAL_AUDIO">{t("override.read_original")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.prompt_version_label")}
            <input
              type="text"
              aria-label={t("override.prompt_version_label")}
              value={value.promptVersion}
              onChange={(e) => onChange({ ...value, promptVersion: e.target.value })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.vendor_combo_label")}
            <input
              type="text"
              aria-label={t("override.vendor_combo_label")}
              value={value.vendorCombo}
              onChange={(e) => onChange({ ...value, vendorCombo: e.target.value })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.voice_table_label")}
            <input
              type="text"
              aria-label={t("override.voice_table_label")}
              value={value.voiceTableVersion}
              onChange={(e) => onChange({ ...value, voiceTableVersion: e.target.value })}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {t("override.evidence_mode_label")}
            <select
              aria-label={t("override.evidence_mode_label")}
              value={value.evidenceMode}
              onChange={(e) =>
                onChange({ ...value, evidenceMode: e.target.value as EvidenceLevel })
              }
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="MOCK">{t("evidence.MOCK")}</option>
              <option value="REPLAY">{t("evidence.REPLAY")}</option>
              <option value="LIVE">{t("evidence.LIVE")}</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-4 border-t border-rule pt-3 text-xs text-ink">
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={value.opMustRead}
              onChange={(e) => onChange({ ...value, opMustRead: e.target.checked })}
            />
            <span>{t("override.weight_op_must_read")}</span>
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={value.pitfallBoost}
              onChange={(e) => onChange({ ...value, pitfallBoost: e.target.checked })}
            />
            <span>{t("override.weight_pitfall_boost")}</span>
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={value.filterLowInfo}
              onChange={(e) => onChange({ ...value, filterLowInfo: e.target.checked })}
            />
            <span>{t("override.weight_filter_low_info")}</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-2">
          <span>{t("override.exempt_langs_label")}：</span>
          {EXEMPT_LANG_OPTIONS.map((opt) => (
            <label key={opt.code} className="inline-flex items-center gap-1">
              <input
                type="checkbox"
                checked={value.exemptLangs.includes(opt.code)}
                onChange={() => toggleExemptLang(opt.code)}
              />
              <span>{t(opt.labelKey)}</span>
            </label>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
