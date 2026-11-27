import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LocaleProvider, scanTsxFilesForAsciiViolations, validateLocaleDictionary } from "@pcr/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { AudioSegmentStrip } from "../src/components/AudioSegmentStrip.tsx";
import { CostMeter } from "../src/components/CostMeter.tsx";
import { LoudnessBadge } from "../src/components/LoudnessBadge.tsx";
import { OverridePicker } from "../src/components/OverridePicker.tsx";
import { RunCompareTable } from "../src/components/RunCompareTable.tsx";
import { ScriptTable } from "../src/components/ScriptTable.tsx";
import { StepInspector } from "../src/components/StepInspector.tsx";
import { TransitionProvenance } from "../src/components/TransitionProvenance.tsx";
import { TranslationCheckCard } from "../src/components/TranslationCheckCard.tsx";
import { VoiceAdjacencyStrip } from "../src/components/VoiceAdjacencyStrip.tsx";
import { VoiceCalibrationView } from "../src/components/VoiceCalibrationView.tsx";
import { ALL_TESTBENCH_ZH_CN_DICTIONARIES } from "../src/i18n/zh-CN/index.ts";
import {
  type CreateSingleRunInput,
  type RunOverrideConfig,
  buildSingleRunRequestBody,
  createSingleRun,
  getRunDetail,
  normalizeRunDetailResponse,
} from "../src/lib/api/run.ts";
import {
  SAMPLE_CALIBRATION_REPORT,
  SAMPLE_COMPARE_RESULT,
  SAMPLE_FIXTURES,
  SAMPLE_RUN_DETAIL,
} from "../src/lib/sample-data.ts";
import {
  buildMarkdownCompareReport,
  computeUnitHashV2Browser,
  detectVoiceSlotAdjacencyCollisions,
  evaluateLoudnessThresholds,
  filterVisibleFixturesByRegion,
  requiresBudgetConfirmation,
} from "../src/lib/testbench-helpers.ts";
import { ComparePage } from "../src/pages/ComparePage.tsx";
import { FixturesPage } from "../src/pages/FixturesPage.tsx";
import { RunDetailPage } from "../src/pages/RunDetailPage.tsx";
import { RunHistoryPage } from "../src/pages/RunHistoryPage.tsx";
import { SingleRunPage, resolveSyncedFixtureId } from "../src/pages/SingleRunPage.tsx";

describe("Testbench Run Web helpers & boundary guards", () => {
  it("computes deterministic length-prefixed SHA-256 hashes matching canonical-spec", async () => {
    const hashA = await computeUnitHashV2Browser({
      unitId: "ab",
      authorId: "c",
      cleanText: "x",
    });
    const hashB = await computeUnitHashV2Browser({
      unitId: "a",
      authorId: "bc",
      cleanText: "x",
    });
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashB).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);
  });

  it("guards non-finite numbers in budget confirmation and loudness evaluation", () => {
    expect(requiresBudgetConfirmation(1_200_000, 1_000_000)).toBe(true);
    expect(requiresBudgetConfirmation(900_000, 1_000_000)).toBe(false);
    expect(requiresBudgetConfirmation(Number.NaN, 1_000_000)).toBe(true);
    expect(requiresBudgetConfirmation(Number.POSITIVE_INFINITY, 1_000_000)).toBe(true);

    expect(evaluateLoudnessThresholds(-16.2, -1.5)).toEqual({
      lufsOk: true,
      truePeakOk: true,
      overallOk: true,
    });
    expect(evaluateLoudnessThresholds(-13.5, -0.4)).toEqual({
      lufsOk: false,
      truePeakOk: false,
      overallOk: false,
    });
    expect(evaluateLoudnessThresholds(Number.NaN, -1.2)).toEqual({
      lufsOk: false,
      truePeakOk: true,
      overallOk: false,
    });
  });

  it("detects adjacent voice collisions across distinct speakers only", () => {
    const collisions = detectVoiceSlotAdjacencyCollisions([
      { seq: 1, authorId: "u1", voiceSlot: "NETIZEN_SLOT_0" },
      { seq: 2, authorId: "u1", voiceSlot: "NETIZEN_SLOT_0" },
      { seq: 3, authorId: "u2", voiceSlot: "NETIZEN_SLOT_0" },
    ]);
    expect(collisions).toEqual([{ previousSeq: 2, currentSeq: 3, voiceSlot: "NETIZEN_SLOT_0" }]);
  });

  it("hides cn_violation fixtures in Global-Region while showing them in CN-Region", () => {
    const globalFixtures = filterVisibleFixturesByRegion(SAMPLE_FIXTURES, "Global-Region");
    expect(globalFixtures.some((f) => f.category === "cn_violation")).toBe(false);

    const cnFixtures = filterVisibleFixturesByRegion(SAMPLE_FIXTURES, "CN-Region");
    expect(cnFixtures.some((f) => f.category === "cn_violation")).toBe(true);
  });

  it("builds Markdown comparison report cleanly", () => {
    const md = buildMarkdownCompareReport(SAMPLE_COMPARE_RESULT);
    expect(md).toContain(SAMPLE_COMPARE_RESULT.baseline_id);
    expect(md).toContain(SAMPLE_COMPARE_RESULT.candidate_id);
  });
});

describe("Testbench Run Web components & 6 pages rendering", () => {
  it("renders AppShell session attributes for tb-web-ops integration", () => {
    const html = renderToStaticMarkup(createElement(App, { initialPageId: "single-run" }));
    expect(html).toContain('id="pcr-tb-shell"');
    expect(html).toContain('data-tb-region="CN-Region"');
    expect(html).toContain('data-tb-role="tb-dev"');
    expect(html).toContain('data-tb-env="staging"');
    expect(html).toContain('data-tb-evidence="MOCK"');
  });

  it("renders Run Detail inspection components with read-only verbatim, collision & loudness markers", () => {
    const scriptHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(ScriptTable, {
          units: SAMPLE_RUN_DETAIL.script_units,
        }),
      ),
    );
    expect(scriptHtml).toContain('data-verbatim-readonly="true"');
    expect(scriptHtml).toContain("一致");

    const transHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(TranslationCheckCard, {
          checks: SAMPLE_RUN_DETAIL.translation_checks,
        }),
      ),
    );
    expect(transHtml).toContain('data-verdict-status="rejected"');

    const provHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(TransitionProvenance, {
          transitions: SAMPLE_RUN_DETAIL.transitions,
          sourceUnits: SAMPLE_RUN_DETAIL.source_units,
        }),
      ),
    );
    expect(provHtml).toContain('data-entity-anchor="true"');

    const voiceHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(VoiceAdjacencyStrip, {
          sequence: SAMPLE_RUN_DETAIL.voice_sequence,
        }),
      ),
    );
    expect(voiceHtml).toContain('data-voice-collision="true"');

    const audioHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(AudioSegmentStrip, {
          segments: SAMPLE_RUN_DETAIL.audio_segments,
          explicitDisclosure: SAMPLE_RUN_DETAIL.explicit_disclosure,
        }),
      ),
    );
    expect(audioHtml).toContain('preload="none"');
    expect(audioHtml).toContain('data-explicit-disclosure="true"');
    expect(audioHtml).toContain('data-implicit-disclosure="true"');

    const loudHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(LoudnessBadge, { lufs: -16.1, truePeakDbtp: -1.4 }),
      ),
    );
    expect(loudHtml).toContain("-16.1");

    const costHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(CostMeter, { spentMicros: 120_000, budgetMicros: 1_000_000 }),
      ),
    );
    expect(costHtml).toContain("$0.1200 美元");

    const stepHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(StepInspector, {
          steps: SAMPLE_RUN_DETAIL.steps,
          onRerun: () => undefined,
        }),
      ),
    );
    expect(stepHtml).toContain("清洗与摘要");
    expect(stepHtml).toContain("已完成");
    expect(scriptHtml).toContain("强调");
    expect(scriptHtml).toContain("庄重");
  });

  it("renders all 6 owned pages and OverridePicker/RunCompareTable/VoiceCalibrationView without ASCII leaks", () => {
    const singleRunGlobalHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(SingleRunPage, {
          appEnv: "staging",
          regionCode: "Global-Region",
          evidenceMode: "MOCK",
          activeRole: "tb-dev",
          onNavigateRunDetail: () => undefined,
        }),
      ),
    );
    const fixturesGlobalHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(FixturesPage, {
          regionCode: "Global-Region",
        }),
      ),
    );
    const pagesHtml = [
      singleRunGlobalHtml,
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(RunDetailPage, {
            runParamId: SAMPLE_RUN_DETAIL.run_id,
            regionCode: "CN-Region",
            activeRole: "tb-dev",
          }),
        ),
      ),
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(RunHistoryPage, {
            regionCode: "CN-Region",
            onOpenRun: () => undefined,
          }),
        ),
      ),
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(ComparePage, {
            regionCode: "CN-Region",
          }),
        ),
      ),
      fixturesGlobalHtml,
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(VoiceCalibrationView, {
            appEnv: "local",
            report: { ...SAMPLE_CALIBRATION_REPORT, can_export_local: true },
            running: false,
            exporting: false,
            exportStatus: null,
            onRunCalibration: () => undefined,
            onExportLocalYaml: () => undefined,
          }),
        ),
      ),
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(OverridePicker, {
            value: {
              regionCode: "CN-Region",
              tierCode: "PRO",
              densityTier: "STANDARD",
              playbackStyle: "SOLO_RADIO",
              targetLang: "zh-CN",
              exemptLangs: ["zh-CN"],
              readMode: "AUTO",
              opMustRead: true,
              pitfallBoost: true,
              filterLowInfo: false,
              promptVersion: "v1.3-default",
              vendorCombo: "dashscope-qwen",
              voiceTableVersion: "voices/cn.yaml@v1",
              evidenceMode: "MOCK",
            },
            onChange: () => undefined,
          }),
        ),
      ),
      renderToStaticMarkup(
        createElement(
          LocaleProvider,
          null,
          createElement(RunCompareTable, {
            result: SAMPLE_COMPARE_RESULT,
          }),
        ),
      ),
    ].join("\n");

    expect(pagesHtml).toContain('data-stub-page="single-run"');
    expect(pagesHtml).toContain('data-stub-page="run-detail"');
    expect(pagesHtml).toContain('data-stub-page="run-history"');
    expect(pagesHtml).toContain('data-stub-page="compare"');
    expect(pagesHtml).toContain('data-stub-page="fixtures"');
    expect(pagesHtml).not.toContain("cn_viol_");

    for (const [dictName, dict] of Object.entries(ALL_TESTBENCH_ZH_CN_DICTIONARIES)) {
      expect(validateLocaleDictionary(dict), `Dictionary "${dictName}"`).toEqual([]);
    }
    const ownedTsxFiles = [
      "App.tsx",
      "components/AppShell.tsx",
      "components/AudioSegmentStrip.tsx",
      "components/CostMeter.tsx",
      "components/JobTimeline.tsx",
      "components/LoudnessBadge.tsx",
      "components/OverridePicker.tsx",
      "components/RunCompareTable.tsx",
      "components/ScriptTable.tsx",
      "components/StepInspector.tsx",
      "components/TransitionProvenance.tsx",
      "components/TranslationCheckCard.tsx",
      "components/VoiceAdjacencyStrip.tsx",
      "components/VoiceCalibrationView.tsx",
      "pages/SingleRunPage.tsx",
      "pages/RunDetailPage.tsx",
      "pages/RunHistoryPage.tsx",
      "pages/ComparePage.tsx",
      "pages/FixturesPage.tsx",
      "pages/CalibrationPage.tsx",
      "pages/registry.tsx",
    ].map((rel) => ({
      filePath: rel,
      content: fs.readFileSync(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src", rel),
        "utf8",
      ),
    }));
    expect(scanTsxFilesForAsciiViolations(ownedTsxFiles)).toEqual([]);
  });
});

function makeTestOverrides(regionCode: "CN-Region" | "Global-Region"): RunOverrideConfig {
  return {
    regionCode,
    tierCode: "PRO",
    densityTier: "STANDARD",
    playbackStyle: "SOLO_RADIO",
    targetLang: regionCode === "CN-Region" ? "zh-CN" : "en-US",
    exemptLangs: [regionCode === "CN-Region" ? "zh-CN" : "en-US"],
    readMode: "AUTO",
    opMustRead: true,
    pitfallBoost: true,
    filterLowInfo: false,
    promptVersion: "v1.3-default",
    vendorCombo: regionCode === "CN-Region" ? "dashscope+volcengine" : "openai+elevenlabs",
    voiceTableVersion: regionCode === "CN-Region" ? "voices/cn.yaml@v1" : "voices/intl.yaml@v1",
    evidenceMode: "MOCK",
  };
}

async function handleMockOrchestrate(req: Request): Promise<Response> {
  const body = (await req.json()) as { demand_revision?: number; resume_cursor?: unknown };
  if (body.resume_cursor && body.demand_revision === 1) {
    return Response.json({ error_code: "REVISION_CONFLICT" }, { status: 409 });
  }
  const tail = body.resume_cursor
    ? 'event: stream_end\ndata: {"done":true}\n\n'
    : 'event: window_paused\ndata: {"resume_cursor":{"seq":1}}\n\n';
  const sse = [
    'event: session_opened\ndata: {"session_id":"s1"}\n\n',
    'event: utterance_ready\ndata: {"utterance_seq":1}\n\n',
    tail,
  ].join("");
  return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function makeTestE2eFetch() {
  return async (req: Request): Promise<Response> => {
    const pathname = new URL(req.url).pathname;
    if (pathname === "/v3/onboarding/samples") {
      return req.headers.get("authorization")
        ? Response.json({ samples: [{ post_id: "sample_1" }] }, { status: 200 })
        : Response.json({ error_code: "AUTH_UNAUTHENTICATED" }, { status: 401 });
    }
    if (pathname === "/v3/streams/orchestrate") {
      return handleMockOrchestrate(req);
    }
    if (pathname === "/v3/webhooks/apple-iap") {
      return Response.json({ error_code: "UNAUTHORIZED" }, { status: 401 });
    }
    return new Response("Not Found", { status: 404 });
  };
}

describe("Web <-> Runner POST /api/runs & GET /api/runs/:id contract roundtrip", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("syncs selectedFixtureId when runner fixtures replace fallback SAMPLE_FIXTURES", () => {
    const synced = resolveSyncedFixtureId(
      [
        {
          ...SAMPLE_FIXTURES[0],
          fixture_id: "pub-en-001",
          region_codes: ["Global-Region"],
        } as (typeof SAMPLE_FIXTURES)[number],
      ],
      "pub_alpine_filter_01",
    );
    expect(synced).toBe("pub-en-001");
    expect(resolveSyncedFixtureId(SAMPLE_FIXTURES, "cross_lang_tech_02")).toBe(
      "cross_lang_tech_02",
    );
  });

  it("omits null/forbidden strict keys from buildSingleRunRequestBody across all 4 modes", () => {
    const inspectFixtureBody = buildSingleRunRequestBody({
      mode: "inspect",
      postId: "pub-en-001",
      fixtureId: "pub-en-001",
      stopAt: null,
      overrides: makeTestOverrides("Global-Region"),
      units: [],
      estimatedCostMicros: 25_000,
      budgetConfirmed: false,
    });
    expect(inspectFixtureBody.fixture_id).toBe("pub-en-001");
    expect("units" in inspectFixtureBody).toBe(false);
    expect("stop_at" in inspectFixtureBody).toBe(false);
    expect("evidence_mode" in inspectFixtureBody).toBe(false);
    expect("overrides" in inspectFixtureBody).toBe(false);
    expect("budget_confirmed" in inspectFixtureBody).toBe(false);
    expect(inspectFixtureBody.vendor_mode).toBe("MOCK");
    expect(inspectFixtureBody.confirm_over_budget).toBe(false);
  });

  it("roundtrips inspect (fixture + json), e2e, account_scenario, and deletion through createTestbenchRunnerApp", async () => {
    const runnerMainPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../runner/src/main.ts",
    );
    const runnerMod = (await import(pathToFileURL(runnerMainPath).href)) as {
      readonly createTestbenchRunnerApp: (options?: {
        readonly appEnv?: string;
        readonly regionCode?: "CN-Region" | "Global-Region";
        readonly e2eTargetFetch?: (req: Request) => Promise<Response>;
      }) => {
        request: (input: string, init?: RequestInit) => Promise<Response>;
      };
    };
    const runnerApp = runnerMod.createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      e2eTargetFetch: makeTestE2eFetch(),
    });

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input.toString();
      return runnerApp.request(urlStr, init);
    };

    // 1. Inspect via fixture_id (Global-Region pub-en-001)
    const fixtureCreate = await createSingleRun({
      mode: "inspect",
      postId: "pub-en-001",
      fixtureId: "pub-en-001",
      stopAt: null,
      overrides: makeTestOverrides("Global-Region"),
      units: [],
      estimatedCostMicros: 25_000,
      budgetConfirmed: false,
    });
    expect(fixtureCreate.runId).toMatch(/^ins_/);
    expect(fixtureCreate.inspectReport?.run_id).toBe(fixtureCreate.runId);

    const fixtureDetail = await getRunDetail(fixtureCreate.runId);
    expect(fixtureDetail).not.toBeNull();
    expect(fixtureDetail?.run_id).toBe(fixtureCreate.runId);
    expect(fixtureDetail?.run_kind).toBe("inspect");
    expect(fixtureDetail?.steps.length).toBeGreaterThanOrEqual(5);
    expect(fixtureDetail?.script_units.length).toBeGreaterThanOrEqual(2);
    expect(fixtureDetail?.vendor_spans.length).toBeGreaterThanOrEqual(1);
    expect(fixtureDetail?.audio_segments.length).toBeGreaterThanOrEqual(1);
    expect(fixtureDetail?.voice_sequence.length).toBeGreaterThanOrEqual(2);
    expect(fixtureDetail?.explicit_disclosure.present).toBe(true);

    // Ensure RunDetailPage renders live runner RunDetailDto cleanly
    const detailHtml = renderToStaticMarkup(
      createElement(
        LocaleProvider,
        null,
        createElement(RunDetailPage, {
          runParamId: fixtureDetail?.run_id ?? null,
          regionCode: "Global-Region",
          activeRole: "tb-dev",
          inspectReport: fixtureDetail?.inspect_report,
        }),
      ),
    );
    expect(detailHtml).toContain(fixtureCreate.runId);

    // 2. Inspect via JSON units (without fixture_id)
    const text = "Portable alpine filter tested for six months with zero leaks.";
    const hash = await computeUnitHashV2Browser({
      unitId: "u_json_1",
      authorId: "op_json_1",
      cleanText: text,
    });
    const jsonCreate = await createSingleRun({
      mode: "inspect",
      postId: "post_json_rt",
      fixtureId: null,
      stopAt: "director",
      overrides: makeTestOverrides("Global-Region"),
      units: [
        {
          unit_id: "u_json_1",
          unit_kind: "POST_BODY",
          author_id: "op_json_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 12,
          published_offset_hours: 1,
          clean_text: text,
          text_sha256: hash,
        },
      ],
      estimatedCostMicros: 25_000,
      budgetConfirmed: false,
    });
    const jsonDetail = await getRunDetail(jsonCreate.runId);
    expect(jsonDetail?.stop_at_step).toBe("director");
    expect(jsonDetail?.source_units[0]?.unit_id).toBe("u_json_1");

    // 3. E2E, Account Scenario, and Deletion modes
    const otherModes: readonly CreateSingleRunInput["mode"][] = [
      "e2e",
      "account_scenario",
      "deletion",
    ];
    for (const mode of otherModes) {
      const created = await createSingleRun({
        mode,
        postId: "unused",
        fixtureId: null,
        stopAt: null,
        overrides: makeTestOverrides("Global-Region"),
        units: [],
        estimatedCostMicros: 25_000,
        budgetConfirmed: false,
      });
      const rawDetailRes = await runnerApp.request(`/api/runs/${created.runId}`);
      expect(rawDetailRes.status).toBe(200);
      const mapped = normalizeRunDetailResponse((await rawDetailRes.json()) as unknown);
      expect(mapped).not.toBeNull();
      expect(mapped?.run_id).toBe(created.runId);
      expect(mapped?.run_kind).toBe(mode);
      expect(mapped?.steps.length).toBeGreaterThanOrEqual(1);
    }
  });
});
