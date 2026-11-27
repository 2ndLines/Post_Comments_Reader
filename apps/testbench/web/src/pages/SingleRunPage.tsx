import { CostMeter } from "@/components/CostMeter.tsx";
import { OverridePicker } from "@/components/OverridePicker.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { SINGLE_RUN_ZH_CN } from "@/i18n/zh-CN/single-run.ts";
import {
  type PromptCompareResultDto,
  type RunOverrideConfig,
  type TestbenchFixtureSummary,
  createSingleRun,
  listFixtures,
  postLocalPromptCompare,
} from "@/lib/api/run.ts";
import { SAMPLE_FIXTURES } from "@/lib/sample-data.ts";
import {
  DEFAULT_RUN_BUDGET_CAP_MICROS,
  computeUnitHashV2Browser,
  filterVisibleFixturesByRegion,
  requiresBudgetConfirmation,
} from "@/lib/testbench-helpers.ts";
import type {
  EvidenceLevel,
  InspectRunReportDto,
  PipelineStage,
  RegionCode,
  TestbenchAppEnv,
  TestbenchRole,
} from "@/lib/testbench-types.ts";
import { useT } from "@pcr/ui";
import { useEffect, useMemo, useState } from "react";

export interface SingleRunPageProps {
  readonly appEnv: TestbenchAppEnv;
  readonly regionCode: RegionCode;
  readonly evidenceMode: EvidenceLevel;
  readonly activeRole: TestbenchRole;
  readonly onInspectReportReady?: (report: InspectRunReportDto) => void;
  readonly onNavigateRunDetail: (runId: string) => void;
}

type RunLaunchMode = "inspect" | "e2e" | "account_scenario" | "deletion";

interface ComputedUnitDigest {
  readonly unitId: string;
  readonly authorId: string;
  readonly hash: string;
}

const DEFAULT_POST_JSON = JSON.stringify(
  {
    post_id: "post_tb_custom_01",
    units: [
      {
        unit_id: "u_post",
        unit_kind: "POST_BODY",
        author_id: "op_tb_1",
        clean_text: "这款便携滤水壶在高原实测半年流速稳定，未出现渗漏。",
      },
      {
        unit_id: "u_c1",
        unit_kind: "COMMENT",
        author_id: "net_tb_1",
        clean_text: "实测建议：零度以下过夜前务必排空滤芯内部余水。",
      },
    ],
  },
  null,
  2,
);

const STOP_AT_OPTIONS: readonly {
  readonly value: "" | PipelineStage;
  readonly labelKey: keyof typeof COMMON_ZH_CN | "stop_none";
}[] = [
  { value: "", labelKey: "stop_none" },
  { value: "canonicalize", labelKey: "stage.canonicalize" },
  { value: "rerank", labelKey: "stage.rerank" },
  { value: "moderation", labelKey: "stage.moderation" },
  { value: "director", labelKey: "stage.director" },
  { value: "tts_sanitize", labelKey: "stage.tts_sanitize" },
  { value: "tts_synthesize", labelKey: "stage.tts_synthesize" },
  { value: "audio_postproc", labelKey: "stage.audio_postproc" },
];

function estimateRunCostMicros(mode: RunLaunchMode, evidence: EvidenceLevel): number {
  if (evidence === "MOCK" || evidence === "REPLAY") {
    return mode === "e2e" ? 65_000 : 25_000;
  }
  return mode === "e2e" ? 1_250_000 : 480_000;
}

function parseUnitsFromJsonText(rawText: string): {
  readonly postId: string;
  readonly units: readonly Record<string, unknown>[];
  readonly error: boolean;
} {
  try {
    const parsed = JSON.parse(rawText) as {
      post_id?: string;
      units?: readonly Record<string, unknown>[];
    };
    if (!parsed || !Array.isArray(parsed.units) || parsed.units.length === 0) {
      return { postId: "post_tb_custom", units: [], error: true };
    }
    return {
      postId: typeof parsed.post_id === "string" ? parsed.post_id : "post_tb_custom",
      units: parsed.units,
      error: false,
    };
  } catch {
    return { postId: "post_tb_custom", units: [], error: true };
  }
}

function normalizeUnitPayload(
  unit: Record<string, unknown>,
  idx: number,
  digests: readonly ComputedUnitDigest[],
): Record<string, unknown> {
  const unitId = typeof unit.unit_id === "string" ? unit.unit_id : `u_${idx}`;
  const authorId = typeof unit.author_id === "string" ? unit.author_id : "op_tb_1";
  const cleanText = typeof unit.clean_text === "string" ? unit.clean_text : "";
  const unitKind = unit.unit_kind === "POST_BODY" ? "POST_BODY" : "COMMENT";
  const digest = digests[idx]?.hash ?? "0".repeat(64);
  return {
    unit_id: unitId,
    unit_kind: unitKind,
    author_id: authorId,
    is_anonymous: false,
    parent_id: null,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 10,
    published_offset_hours: idx + 1,
    clean_text: cleanText,
    text_sha256: digest,
  };
}

function buildDefaultOverrides(
  regionCode: RegionCode,
  evidenceMode: EvidenceLevel,
): RunOverrideConfig {
  const isCn = regionCode === "CN-Region";
  return {
    regionCode,
    tierCode: "PRO",
    densityTier: "STANDARD",
    playbackStyle: "SOLO_RADIO",
    targetLang: isCn ? "zh-CN" : "en-US",
    exemptLangs: [isCn ? "zh-CN" : "en-US"],
    readMode: "AUTO",
    opMustRead: true,
    pitfallBoost: true,
    filterLowInfo: false,
    promptVersion: "v1.3-default",
    vendorCombo: isCn ? "dashscope+volcengine" : "openai+elevenlabs",
    voiceTableVersion: isCn ? "voices/cn.yaml@v1" : "voices/intl.yaml@v1",
    evidenceMode,
  };
}

function resolveEffectiveStopAt(
  isCnViolationFixture: boolean,
  stopAt: "" | PipelineStage,
): PipelineStage | null {
  if (isCnViolationFixture) {
    return "moderation";
  }
  return stopAt === "" ? null : stopAt;
}

async function executeSingleRunRequest(params: {
  readonly launchMode: RunLaunchMode;
  readonly inputTab: "fixture" | "json";
  readonly selectedFixtureId: string;
  readonly parsedPostId: string;
  readonly parsedUnits: readonly Record<string, unknown>[];
  readonly unitDigests: readonly ComputedUnitDigest[];
  readonly stopAt: PipelineStage | null;
  readonly overrides: RunOverrideConfig;
  readonly estimatedCostMicros: number;
  readonly budgetConfirmed: boolean;
}) {
  const isFixture = params.inputTab === "fixture";
  const units = isFixture
    ? []
    : params.parsedUnits.map((u, idx) => normalizeUnitPayload(u, idx, params.unitDigests));
  const fixtureId =
    isFixture && params.selectedFixtureId.trim().length > 0 ? params.selectedFixtureId : null;
  return createSingleRun({
    mode: params.launchMode,
    postId: isFixture ? params.selectedFixtureId : params.parsedPostId,
    fixtureId,
    stopAt: params.stopAt,
    overrides: params.overrides,
    units,
    estimatedCostMicros: params.estimatedCostMicros,
    budgetConfirmed: params.budgetConfirmed,
  });
}

function JsonUnitsInputPanel({
  pastedJson,
  hasError,
  digests,
  onChange,
}: {
  readonly pastedJson: string;
  readonly hasError: boolean;
  readonly digests: readonly ComputedUnitDigest[];
  readonly onChange: (value: string) => void;
}) {
  const tPage = useT(SINGLE_RUN_ZH_CN);
  return (
    <div className="space-y-3">
      <textarea
        rows={8}
        aria-label={tPage("page.input_tab_json")}
        placeholder={tPage("page.json_placeholder")}
        value={pastedJson}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-rule-2 bg-paper p-3 font-mono text-xs text-ink"
      />
      {hasError ? (
        <div className="rounded border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
          {tPage("page.json_parse_error")}
        </div>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
          <div className="border-b border-rule bg-paper-2 px-3 py-1.5 text-[11px] font-medium text-ink-2">
            {tPage("page.json_valid_units")}
          </div>
          <table className="w-full min-w-[500px] border-collapse text-left text-xs">
            <thead className="bg-paper-2 text-[11px] text-ink-muted">
              <tr>
                <th className="px-3 py-1.5 font-medium">{tPage("page.col_unit_id")}</th>
                <th className="px-3 py-1.5 font-medium">{tPage("page.col_author_id")}</th>
                <th className="px-3 py-1.5 font-medium">{tPage("page.col_hash")}</th>
              </tr>
            </thead>
            <tbody>
              {digests.map((item) => (
                <tr key={item.unitId} className="border-b border-rule last:border-b-0">
                  <td className="px-3 py-1.5 font-mono text-ink">{item.unitId}</td>
                  <td className="px-3 py-1.5 font-mono text-ink-2">{item.authorId}</td>
                  <td className="measured px-3 py-1.5 text-ink-muted">{item.hash}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function PromptCompareSection({
  appEnv,
  baselineTag,
  candidatePrompt,
  comparing,
  result,
  onBaselineChange,
  onCandidateChange,
  onCompare,
}: {
  readonly appEnv: TestbenchAppEnv;
  readonly baselineTag: string;
  readonly candidatePrompt: string;
  readonly comparing: boolean;
  readonly result: PromptCompareResultDto | null;
  readonly onBaselineChange: (value: string) => void;
  readonly onCandidateChange: (value: string) => void;
  readonly onCompare: () => void;
}) {
  const tPage = useT(SINGLE_RUN_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tPage("page.prompt_compare_title")}</CardTitle>
        <Button
          size="sm"
          variant="outline"
          disabled={appEnv !== "local" || comparing}
          onClick={onCompare}
        >
          {comparing ? tPage("page.prompt_compare_running") : tPage("page.prompt_compare_btn")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {appEnv !== "local" ? (
          <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
            {tPage("page.prompt_compare_staging_notice")}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {tPage("page.prompt_baseline_label")}
            <input
              type="text"
              value={baselineTag}
              disabled={appEnv !== "local"}
              onChange={(e) => onBaselineChange(e.target.value)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {tPage("page.prompt_candidate_label")}
            <input
              type="text"
              value={candidatePrompt}
              disabled={appEnv !== "local"}
              onChange={(e) => onCandidateChange(e.target.value)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            />
          </label>
        </div>

        {result ? (
          <div className="measured rounded-lg border border-rule bg-paper px-3 py-2 text-xs text-ink">
            {tPage("page.prompt_compare_delta")}: {result.duration_delta_ms} {tCommon("term.ms")} /{" "}
            {result.emitted_utterance_delta}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const LAUNCH_MODE_BADGE_KEY_MAP: Readonly<Record<RunLaunchMode, keyof typeof SINGLE_RUN_ZH_CN>> = {
  inspect: "page.mode_inspect",
  e2e: "page.mode_e2e",
  account_scenario: "page.mode_account",
  deletion: "page.mode_deletion",
};

function RunInputControlsCard(props: {
  readonly launchMode: RunLaunchMode;
  readonly stopAt: "" | PipelineStage;
  readonly isCnViolationFixture: boolean;
  readonly inputTab: "fixture" | "json";
  readonly selectedFixtureId: string;
  readonly visibleFixtures: readonly TestbenchFixtureSummary[];
  readonly pastedJson: string;
  readonly jsonHasError: boolean;
  readonly unitDigests: readonly ComputedUnitDigest[];
  readonly canLaunch: boolean;
  readonly running: boolean;
  readonly errorMsg: string | null;
  readonly onChangeMode: (mode: RunLaunchMode) => void;
  readonly onChangeStopAt: (stage: "" | PipelineStage) => void;
  readonly onChangeInputTab: (tab: "fixture" | "json") => void;
  readonly onSelectFixture: (fixtureId: string) => void;
  readonly onChangeJson: (raw: string) => void;
  readonly onLaunch: () => void;
}) {
  const tPage = useT(SINGLE_RUN_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{tPage("page.title")}</CardTitle>
          <CardDescription>{tPage("page.subtitle")}</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{tPage(LAUNCH_MODE_BADGE_KEY_MAP[props.launchMode])}</Badge>
          <Button size="sm" disabled={!props.canLaunch || props.running} onClick={props.onLaunch}>
            {props.running ? tPage("page.action_running") : tPage("page.action_run")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {props.errorMsg ? (
          <div className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-xs text-bad">
            {props.errorMsg}
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {tPage("page.mode_label")}
            <select
              aria-label={tPage("page.mode_label")}
              value={props.launchMode}
              onChange={(e) => props.onChangeMode(e.target.value as RunLaunchMode)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              <option value="inspect">{tPage("page.mode_inspect")}</option>
              <option value="e2e">{tPage("page.mode_e2e")}</option>
              <option value="account_scenario">{tPage("page.mode_account")}</option>
              <option value="deletion">{tPage("page.mode_deletion")}</option>
            </select>
          </label>

          <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
            {tPage("page.stop_at_label")}
            <select
              aria-label={tPage("page.stop_at_label")}
              value={props.isCnViolationFixture ? "moderation" : props.stopAt}
              disabled={props.isCnViolationFixture}
              onChange={(e) => props.onChangeStopAt(e.target.value as "" | PipelineStage)}
              className="h-8 rounded-lg border border-rule-2 bg-paper px-2.5 text-xs text-ink"
            >
              {STOP_AT_OPTIONS.map((opt) => (
                <option key={opt.value || "none"} value={opt.value}>
                  {opt.labelKey === "stop_none"
                    ? tPage("page.stop_at_none")
                    : tCommon(opt.labelKey)}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-end gap-2">
            <Button
              size="sm"
              variant={props.inputTab === "fixture" ? "default" : "outline"}
              onClick={() => props.onChangeInputTab("fixture")}
            >
              {tPage("page.input_tab_fixture")}
            </Button>
            <Button
              size="sm"
              variant={props.inputTab === "json" ? "default" : "outline"}
              onClick={() => props.onChangeInputTab("json")}
            >
              {tPage("page.input_tab_json")}
            </Button>
          </div>
        </div>

        {props.isCnViolationFixture ? (
          <div className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn">
            {tPage("page.cn_violation_stop_notice")}
          </div>
        ) : null}

        {props.inputTab === "fixture" ? (
          <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-ink-2">
            {tPage("page.fixture_select_label")}
            <select
              aria-label={tPage("page.fixture_select_label")}
              value={props.selectedFixtureId}
              onChange={(e) => props.onSelectFixture(e.target.value)}
              className="h-9 rounded-lg border border-rule-2 bg-paper px-3 font-mono text-xs text-ink"
            >
              {props.visibleFixtures.map((fix) => (
                <option key={fix.fixture_id} value={fix.fixture_id}>
                  {fix.fixture_id}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <JsonUnitsInputPanel
            pastedJson={props.pastedJson}
            hasError={props.jsonHasError}
            digests={props.unitDigests}
            onChange={props.onChangeJson}
          />
        )}
      </CardContent>
    </Card>
  );
}

export function resolveSyncedFixtureId(
  visibleFixtures: readonly TestbenchFixtureSummary[],
  currentId: string,
): string {
  if (visibleFixtures.length === 0) {
    return currentId;
  }
  const exists = visibleFixtures.some((fix) => fix.fixture_id === currentId);
  if (exists) {
    return currentId;
  }
  return visibleFixtures[0]?.fixture_id ?? currentId;
}

export function SingleRunPage({
  appEnv,
  regionCode,
  evidenceMode,
  activeRole,
  onInspectReportReady,
  onNavigateRunDetail,
}: SingleRunPageProps) {
  const tPage = useT(SINGLE_RUN_ZH_CN);
  const [fixtures, setFixtures] = useState<readonly TestbenchFixtureSummary[]>(SAMPLE_FIXTURES);
  const visibleFixtures = useMemo(
    () => filterVisibleFixturesByRegion(fixtures, regionCode),
    [fixtures, regionCode],
  );

  const [inputTab, setInputTab] = useState<"fixture" | "json">("fixture");
  const [selectedFixtureId, setSelectedFixtureId] = useState<string>(
    visibleFixtures[0]?.fixture_id ?? "pub_alpine_filter_01",
  );
  const [pastedJson, setPastedJson] = useState<string>(DEFAULT_POST_JSON);
  const [unitDigests, setUnitDigests] = useState<readonly ComputedUnitDigest[]>([]);

  const [launchMode, setLaunchMode] = useState<RunLaunchMode>("inspect");
  const [stopAt, setStopAt] = useState<"" | PipelineStage>("");
  const [budgetConfirmed, setBudgetConfirmed] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<RunOverrideConfig>(() =>
    buildDefaultOverrides(regionCode, evidenceMode),
  );

  const [baselineTag, setBaselineTag] = useState("v1.3-default");
  const [candidatePrompt, setCandidatePrompt] = useState("优先筛选避坑与参数实测评论。");
  const [comparingPrompt, setComparingPrompt] = useState(false);
  const [promptCompareResult, setPromptCompareResult] = useState<PromptCompareResultDto | null>(
    null,
  );

  useEffect(() => {
    setOverrides((prev) => ({
      ...prev,
      regionCode,
      evidenceMode,
      targetLang: regionCode === "CN-Region" ? "zh-CN" : "en-US",
    }));
  }, [regionCode, evidenceMode]);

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

  useEffect(() => {
    const nextId = resolveSyncedFixtureId(visibleFixtures, selectedFixtureId);
    if (nextId !== selectedFixtureId) {
      setSelectedFixtureId(nextId);
    }
  }, [visibleFixtures, selectedFixtureId]);

  const parsedJson = useMemo(() => parseUnitsFromJsonText(pastedJson), [pastedJson]);

  useEffect(() => {
    let active = true;
    if (parsedJson.error) {
      setUnitDigests([]);
      return;
    }
    Promise.all(
      parsedJson.units.map(async (u, idx) => {
        const unitId = typeof u.unit_id === "string" ? u.unit_id : `u_${idx}`;
        const authorId = typeof u.author_id === "string" ? u.author_id : "anon";
        const cleanText = typeof u.clean_text === "string" ? u.clean_text : "";
        const hash = await computeUnitHashV2Browser({ unitId, authorId, cleanText });
        return { unitId, authorId, hash };
      }),
    )
      .then((items) => {
        if (active) {
          setUnitDigests(items);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [parsedJson]);

  const selectedFixture = visibleFixtures.find((f) => f.fixture_id === selectedFixtureId);
  const isCnViolationFixture =
    inputTab === "fixture" && selectedFixture?.category === "cn_violation";
  const effectiveStopAt = resolveEffectiveStopAt(isCnViolationFixture, stopAt);
  const estimatedCostMicros = estimateRunCostMicros(launchMode, overrides.evidenceMode);
  const overBudgetCap = requiresBudgetConfirmation(
    estimatedCostMicros,
    DEFAULT_RUN_BUDGET_CAP_MICROS,
  );
  const canLaunch =
    activeRole !== "tb-viewer" &&
    (!overBudgetCap || budgetConfirmed) &&
    (inputTab === "fixture" ? selectedFixtureId.trim().length > 0 : !parsedJson.error);

  async function handleTriggerRun(): Promise<void> {
    if (overBudgetCap && !budgetConfirmed) {
      setErrorMsg(tPage("page.cost_confirm_required"));
      return;
    }
    setRunning(true);
    setErrorMsg(null);
    try {
      const result = await executeSingleRunRequest({
        launchMode,
        inputTab,
        selectedFixtureId,
        parsedPostId: parsedJson.postId,
        parsedUnits: parsedJson.units,
        unitDigests,
        stopAt: effectiveStopAt,
        overrides,
        estimatedCostMicros,
        budgetConfirmed,
      });
      if (result.inspectReport && onInspectReportReady) {
        onInspectReportReady(result.inspectReport);
      }
      onNavigateRunDetail(result.runId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }

  async function handlePromptCompare(): Promise<void> {
    if (appEnv !== "local") {
      return;
    }
    setComparingPrompt(true);
    setErrorMsg(null);
    try {
      const units = parsedJson.units.map((u, idx) => normalizeUnitPayload(u, idx, unitDigests));
      const res = await postLocalPromptCompare({
        post_id: parsedJson.postId,
        region_code: overrides.regionCode,
        baseline_prompt_tag: baselineTag,
        candidate_system_prompt: candidatePrompt,
        language_prefs: {
          target_lang: overrides.targetLang,
          passthrough_langs: overrides.exemptLangs,
          per_post_override: overrides.readMode,
        },
        director_prefs: {
          playback_style: overrides.playbackStyle,
          density_tier: overrides.densityTier,
          op_must_read: overrides.opMustRead,
          pitfall_boost: overrides.pitfallBoost,
          filter_low_info: overrides.filterLowInfo,
        },
        units,
      });
      setPromptCompareResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setComparingPrompt(false);
    }
  }

  return (
    <section data-stub-page="single-run" className="space-y-4">
      <RunInputControlsCard
        launchMode={launchMode}
        stopAt={stopAt}
        isCnViolationFixture={isCnViolationFixture}
        inputTab={inputTab}
        selectedFixtureId={selectedFixtureId}
        visibleFixtures={visibleFixtures}
        pastedJson={pastedJson}
        jsonHasError={parsedJson.error}
        unitDigests={unitDigests}
        canLaunch={canLaunch}
        running={running}
        errorMsg={errorMsg}
        onChangeMode={setLaunchMode}
        onChangeStopAt={setStopAt}
        onChangeInputTab={setInputTab}
        onSelectFixture={setSelectedFixtureId}
        onChangeJson={setPastedJson}
        onLaunch={() => void handleTriggerRun()}
      />

      <OverridePicker value={overrides} onChange={setOverrides} />

      <CostMeter
        title={tPage("page.cost_preview_title")}
        spentMicros={estimatedCostMicros}
        budgetMicros={DEFAULT_RUN_BUDGET_CAP_MICROS}
      />

      {overBudgetCap ? (
        <label className="flex items-center gap-2 rounded-lg border border-bad/30 bg-bad-soft px-4 py-2.5 text-xs text-bad">
          <input
            type="checkbox"
            checked={budgetConfirmed}
            onChange={(e) => setBudgetConfirmed(e.target.checked)}
          />
          <span>{tPage("page.cost_confirm_checkbox")}</span>
        </label>
      ) : null}

      <PromptCompareSection
        appEnv={appEnv}
        baselineTag={baselineTag}
        candidatePrompt={candidatePrompt}
        comparing={comparingPrompt}
        result={promptCompareResult}
        onBaselineChange={setBaselineTag}
        onCandidateChange={setCandidatePrompt}
        onCompare={() => void handlePromptCompare()}
      />
    </section>
  );
}
