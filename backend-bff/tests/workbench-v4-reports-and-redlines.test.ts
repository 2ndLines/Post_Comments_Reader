import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CreateTestRunInputSchema,
  type DashboardSummaryResponse,
  PersistentTestReportStore,
  type TestRunRecord,
} from "../src/adapters/local/persistent-report-store";
import { createBffRuntime } from "../src/index";
import { createBffServer } from "../src/server";

function makeTempDataDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirRecursive(dirPath: string): void {
  fs.rmSync(dirPath, { recursive: true, force: true });
}

function handleMockEvolvePromptRequest(rawBody: string): Response {
  const parsed = JSON.parse(rawBody) as {
    original_lines?: Array<{ utterance_kind?: string; display_text?: string }>;
    revised_lines?: Array<{ utterance_kind?: string; display_text?: string }>;
  };
  const orig = parsed.original_lines?.[0];
  const rev = parsed.revised_lines?.[0];
  if (orig?.utterance_kind === "SAME_LANG_VERBATIM" && orig.display_text !== rev?.display_text) {
    return new Response(JSON.stringify({ ok: false, code: "VERBATIM_TEXT_IMMUTABLE" }), {
      status: 422,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}

function buildOnlineOrchestratorFetchMock(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = String(input);
    if (urlStr.endsWith("/internal/v2/vendors/llm")) {
      return new Response(
        JSON.stringify({
          vendors: [{ id: "llm_ds_cn_01", enabled: true, has_api_key: true }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (urlStr.endsWith("/internal/v2/prompts")) {
      return new Response(JSON.stringify({ director: { active_version_id: "v_seed_01" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (urlStr.endsWith("/internal/v2/director/evolve-prompt")) {
      return handleMockEvolvePromptRequest(init?.body ? String(init.body) : "{}");
    }
    throw new Error(`Unexpected upstream URL: ${urlStr}`);
  }) as typeof fetch;
}

function buildOfflineOrchestratorFetchMock(): typeof fetch {
  return (async (): Promise<Response> => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:8788");
  }) as typeof fetch;
}

async function getJson<T>(
  app: ReturnType<typeof createBffRuntime>["app"],
  reqPath: string,
): Promise<{
  readonly status: number;
  readonly data: T;
}> {
  const resp = await app.request(reqPath);
  const data = (await resp.json()) as T;
  return { status: resp.status, data };
}

async function sendJson<T>(
  app: ReturnType<typeof createBffRuntime>["app"],
  method: string,
  reqPath: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly data: T }> {
  const resp = await app.request(reqPath, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await resp.json()) as T;
  return { status: resp.status, data };
}

describe("Workbench v4 Persistent Test Reports, Dashboard Analytics & Live Redlines Suite", () => {
  it("returns honest empty dashboard on fresh boot, runs live security redlines with zero sandbox residue, and executes baseline suite", async () => {
    const tmpDir = makeTempDataDir("pcr_v4_suite_");
    try {
      const runtime = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://orchestrator.mock.internal",
        fetchImpl: buildOnlineOrchestratorFetchMock(),
      });

      const emptyDash = await getJson<DashboardSummaryResponse>(
        runtime.app,
        "/v2/ops/reports/dashboard",
      );
      expect(emptyDash.status).toBe(200);
      expect(emptyDash.data.has_real_runs).toBe(false);
      expect(emptyDash.data.kpis.total_runs).toBe(0);
      expect(emptyDash.data.kpis.latest_redline_status).toBeNull();
      expect(emptyDash.data.kpis.registered_users_count).toBe(1);
      expect(emptyDash.data.latency_trend_series.length).toBe(0);
      expect(emptyDash.data.cost_breakdown_series.length).toBe(0);
      expect(emptyDash.data.dimension_health_series.length).toBe(0);
      expect(emptyDash.data.vendor_comparison_rows.length).toBe(0);

      const redlinesResp = await sendJson<{ readonly run: TestRunRecord }>(
        runtime.app,
        "POST",
        "/v2/ops/testing/redlines-run",
        {},
      );
      expect(redlinesResp.status).toBe(200);
      expect(redlinesResp.data.run.run_kind).toBe("SECURITY_REDLINES");
      expect(redlinesResp.data.run.gate_status).toBe("PASS");
      expect(redlinesResp.data.run.gate_checks.length).toBe(5);
      for (const check of redlinesResp.data.run.gate_checks) {
        expect(check.status).toBe("PASS");
      }
      const checkIds = redlinesResp.data.run.gate_checks.map((c) => c.check_id);
      expect(checkIds).toContain("private_cache_cross_account_403");
      expect(checkIds).toContain("region_token_isolation_403");
      expect(checkIds).toContain("same_lang_verbatim_tamper_422");
      expect(checkIds).toContain("low_quota_handover_guard");
      expect(checkIds).toContain("gdpr_account_erasure_zero_residue");

      const verbatimCheck = redlinesResp.data.run.gate_checks.find(
        (c) => c.check_id === "same_lang_verbatim_tamper_422",
      );
      expect(verbatimCheck?.observed).toContain("Orchestrator + BFF");

      const usersAfterRedlines = await getJson<{
        readonly users: ReadonlyArray<{ readonly account_id: string }>;
      }>(runtime.app, "/v2/ops/users");
      expect(usersAfterRedlines.status).toBe(200);
      expect(usersAfterRedlines.data.users.length).toBe(1);
      expect(usersAfterRedlines.data.users[0]?.account_id).toBe("usr_test_bench");

      const rawQuotaLedger = JSON.parse(
        fs.readFileSync(path.join(tmpDir, "quota_ledger.json"), "utf8"),
      ) as { accounts: Record<string, unknown> };
      expect(Object.keys(rawQuotaLedger.accounts)).toEqual(["usr_test_bench"]);

      const baselineResp = await sendJson<{
        readonly suite_runs: readonly TestRunRecord[];
        readonly primary_run: TestRunRecord;
      }>(runtime.app, "POST", "/v2/ops/testing/baseline-suite", {});
      expect(baselineResp.status).toBe(200);
      expect(baselineResp.data.suite_runs.length).toBe(4);
      expect(baselineResp.data.primary_run.run_kind).toBe("BASELINE_SUITE");
      expect(baselineResp.data.primary_run.gate_status).toBe("PASS");
      expect(baselineResp.data.primary_run.metrics.singleflight_saved_requests).toBe(3);
      expect(baselineResp.data.primary_run.metrics.cache_hit_rate_pct).toBeGreaterThan(50);

      const fullDash = await getJson<DashboardSummaryResponse>(
        runtime.app,
        "/v2/ops/reports/dashboard",
      );
      expect(fullDash.status).toBe(200);
      expect(fullDash.data.has_real_runs).toBe(true);
      expect(fullDash.data.kpis.total_runs).toBe(5);
      expect(fullDash.data.kpis.pass_runs).toBe(5);
      expect(fullDash.data.kpis.gate_pass_rate_pct).toBe(100);
      expect(fullDash.data.kpis.latest_redline_status).toBe("PASS");
      expect(fullDash.data.kpis.public_cache_entries).toBeGreaterThanOrEqual(2);
      expect(fullDash.data.latency_trend_series.length).toBe(5);
      expect(fullDash.data.cost_breakdown_series.length).toBe(5);
      expect(fullDash.data.dimension_health_series.length).toBe(5);
      expect(fullDash.data.vendor_comparison_rows.length).toBe(1);
      expect(fullDash.data.vendor_comparison_rows[0]?.vendor_key).toBe("llm_ds_cn_01");
      expect(fullDash.data.vendor_comparison_rows[0]?.vendor_type).toBe("LLM");

      const firstPointMs = fullDash.data.latency_trend_series[0]?.created_at_ms ?? 0;
      const lastPointMs = fullDash.data.latency_trend_series[4]?.created_at_ms ?? 0;
      expect(lastPointMs).toBeGreaterThan(firstPointMs);
      for (const dim of fullDash.data.dimension_health_series) {
        expect(dim.pass_count).toBeGreaterThanOrEqual(1);
        expect(dim.pass_rate_pct).toBe(100);
      }
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("validates custom report ingestion, secret marker rejection, 0600 mode, restart persistence, and delete/clear endpoints", async () => {
    const tmpDir = makeTempDataDir("pcr_v4_crud_");
    try {
      const runtime1 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:9",
        fetchImpl: buildOfflineOrchestratorFetchMock(),
      });

      const offlineRedlines = await sendJson<{ readonly run: TestRunRecord }>(
        runtime1.app,
        "POST",
        "/v2/ops/testing/redlines-run",
      );
      expect(offlineRedlines.status).toBe(200);
      expect(offlineRedlines.data.run.gate_status).toBe("PASS");

      const customPost = await sendJson<{ readonly run: TestRunRecord }>(
        runtime1.app,
        "POST",
        "/v2/ops/reports/runs",
        {
          run_kind: "CONCURRENCY_LOAD",
          title: "四账号并发压测记录",
          gate_status: "PASS",
          summary_note: "全部请求 200 通过",
          raw_text: "严禁落盘的原始主帖自然语言正文内容",
          clean_text: "严禁落盘的清洗后正文内容",
          display_text: "严禁落盘的朗读台词内容",
          unknown_client_field: "stripped_extra_metadata",
          vendor_summary: {
            llm_vendor_id: "llm_gemini_flash",
            tts_vendor_id: "tts_openai_01",
            prompt_version_id: "v_02",
          },
          metrics: {
            total_requests: 16,
            success_rate_pct: 100,
            p50_latency_ms: 42,
            p95_latency_ms: 118,
            p99_latency_ms: 140,
            rps: 32.5,
            cache_hit_rate_pct: 75,
            singleflight_saved_requests: 4,
            llm_cost_cny: 0.0032,
            tts_cost_cny: 0.014,
            cache_saved_cost_cny: 0.042,
          },
        },
      );
      expect(customPost.status).toBe(201);
      expect(customPost.data.run.run_id).toMatch(/^run_\d+_[0-9a-f]{6}$/);
      expect(customPost.data.run.created_at_ms).toBeGreaterThan(0);
      expect((customPost.data.run as Record<string, unknown>).raw_text).toBeUndefined();
      expect((customPost.data.run as Record<string, unknown>).unknown_client_field).toBeUndefined();

      const runsFilePath = path.join(tmpDir, "test-reports", "runs.json");
      const fileMode = fs.statSync(runsFilePath).mode & 0o777;
      expect(fileMode).toBe(0o600);
      const rawDiskContent = fs.readFileSync(runsFilePath, "utf8");
      expect(rawDiskContent).not.toContain("严禁落盘");
      expect(rawDiskContent).not.toContain("stripped_extra_metadata");

      const leakedSkResp = await sendJson<{ readonly error_code: string }>(
        runtime1.app,
        "POST",
        "/v2/ops/reports/runs",
        {
          run_kind: "QUALITY_PIPELINE",
          title: "含明文密钥的异常上报",
          gate_status: "PASS",
          summary_note: "debug token sk-proj1234567890",
        },
      );
      expect(leakedSkResp.status).toBe(400);
      expect(leakedSkResp.data.error_code).toBe("INVALID_REPORT_RUN_PAYLOAD");

      const leakedPwdResp = await sendJson<{ readonly error_code: string }>(
        runtime1.app,
        "POST",
        "/v2/ops/reports/runs",
        {
          run_kind: "QUALITY_PIPELINE",
          title: "含默认密码的异常上报",
          gate_status: "PASS",
          summary_note: "used test123456 credential",
        },
      );
      expect(leakedPwdResp.status).toBe(400);
      expect(leakedPwdResp.data.error_code).toBe("INVALID_REPORT_RUN_PAYLOAD");

      const filteredList = await getJson<{ readonly runs: readonly TestRunRecord[] }>(
        runtime1.app,
        "/v2/ops/reports/runs?kind=CONCURRENCY_LOAD&limit=1",
      );
      expect(filteredList.status).toBe(200);
      expect(filteredList.data.runs.length).toBe(1);
      expect(filteredList.data.runs[0]?.run_id).toBe(customPost.data.run.run_id);

      const badFilter = await getJson<{ readonly error_code: string }>(
        runtime1.app,
        "/v2/ops/reports/runs?kind=INVALID_KIND",
      );
      expect(badFilter.status).toBe(400);
      expect(badFilter.data.error_code).toBe("INVALID_REPORT_KIND_FILTER");

      const runtime2 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        fetchImpl: buildOfflineOrchestratorFetchMock(),
      });
      const afterRestart = await getJson<{ readonly runs: readonly TestRunRecord[] }>(
        runtime2.app,
        "/v2/ops/reports/runs",
      );
      expect(afterRestart.status).toBe(200);
      expect(afterRestart.data.runs.length).toBe(2);

      const targetId = customPost.data.run.run_id;
      const delOne = await sendJson<{ readonly deleted: boolean }>(
        runtime2.app,
        "DELETE",
        `/v2/ops/reports/runs/${targetId}`,
      );
      expect(delOne.status).toBe(200);
      expect(delOne.data.deleted).toBe(true);

      const delMissing = await sendJson<{ readonly error_code: string }>(
        runtime2.app,
        "DELETE",
        `/v2/ops/reports/runs/${targetId}`,
      );
      expect(delMissing.status).toBe(404);
      expect(delMissing.data.error_code).toBe("REPORT_RUN_NOT_FOUND");

      const clearedAll = await sendJson<{
        readonly cleared: boolean;
        readonly cleared_count: number;
      }>(runtime2.app, "DELETE", "/v2/ops/reports/runs");
      expect(clearedAll.status).toBe(200);
      expect(clearedAll.data.cleared).toBe(true);
      expect(clearedAll.data.cleared_count).toBe(1);

      const dashAfterClear = await getJson<DashboardSummaryResponse>(
        runtime2.app,
        "/v2/ops/reports/dashboard",
      );
      expect(dashAfterClear.data.has_real_runs).toBe(false);
      expect(dashAfterClear.data.latency_trend_series.length).toBe(0);
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("filters vendor comparison rows strictly to configured cloud vendors + macos-native-say and scopes runs by actor_account_id", async () => {
    const tmpDir = makeTempDataDir("pcr_v4_vendor_actor_");
    try {
      const runtime = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://127.0.0.1:18788",
        fetchImpl: buildOnlineOrchestratorFetchMock(),
      });

      await sendJson(runtime.app, "POST", "/v2/ops/reports/runs", {
        run_id: "run_acc_a_1",
        run_kind: "QUALITY_PIPELINE",
        title: "Account A Quality",
        actor_account_id: "usr_alpha",
        gate_status: "PASS",
        vendor_summary: {
          llm_vendor_id: "llm_ds_cn_01",
          tts_vendor_id: "macos-native-say",
          prompt_version_id: "v1",
        },
      });
      await sendJson(runtime.app, "POST", "/v2/ops/reports/runs", {
        run_id: "run_acc_b_1",
        run_kind: "COST_SIMULATION",
        title: "Account B Sim + Stubs",
        actor_account_id: "usr_beta",
        gate_status: "PASS",
        vendor_summary: {
          llm_vendor_id: "auto_route",
          tts_vendor_id: "ref_openai_speech",
          prompt_version_id: "v1",
        },
      });
      await sendJson(runtime.app, "POST", "/v2/ops/reports/runs", {
        run_id: "run_acc_b_2",
        run_kind: "SECURITY_REDLINES",
        title: "Account B Offline Fallback",
        actor_account_id: "usr_beta",
        gate_status: "PASS",
        vendor_summary: {
          llm_vendor_id: "deterministic-offline",
          tts_vendor_id: "deterministic-wav-fallback",
          prompt_version_id: "v1",
        },
      });

      const dash = await getJson<DashboardSummaryResponse>(
        runtime.app,
        "/v2/ops/reports/dashboard",
      );
      expect(dash.status).toBe(200);
      expect(
        dash.data.vendor_comparison_rows.map((r) => `${r.vendor_type}:${r.vendor_key}`).sort(),
      ).toEqual(["LLM:llm_ds_cn_01", "TTS:macos-native-say"]);

      const alphaRuns = await getJson<{ readonly runs: readonly TestRunRecord[] }>(
        runtime.app,
        "/v2/ops/reports/runs?actor_account_id=usr_alpha",
      );
      expect(alphaRuns.status).toBe(200);
      expect(alphaRuns.data.runs.map((r) => r.run_id)).toEqual(["run_acc_a_1"]);

      const betaRuns = await getJson<{ readonly runs: readonly TestRunRecord[] }>(
        runtime.app,
        "/v2/ops/reports/runs?actor_account_id=usr_beta",
      );
      expect(betaRuns.status).toBe(200);
      expect(betaRuns.data.runs.length).toBe(2);

      const clearBeta = await sendJson<{
        readonly cleared: boolean;
        readonly cleared_count: number;
      }>(runtime.app, "DELETE", "/v2/ops/reports/runs?actor_account_id=usr_beta");
      expect(clearBeta.status).toBe(200);
      expect(clearBeta.data.cleared_count).toBe(2);

      const remainingRuns = await getJson<{ readonly runs: readonly TestRunRecord[] }>(
        runtime.app,
        "/v2/ops/reports/runs",
      );
      expect(remainingRuns.data.runs.map((r) => r.run_id)).toEqual(["run_acc_a_1"]);
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("retains at most 200 runs sorted newest-first in PersistentTestReportStore", () => {
    const tmpDir = makeTempDataDir("pcr_v4_cap_");
    try {
      const store = new PersistentTestReportStore(tmpDir, () => 1_700_000_000_000);
      for (let i = 1; i <= 205; i += 1) {
        store.recordSystemRun({
          run_id: `run_cap_${i}`,
          created_at_ms: 1_700_000_000_000 + i * 1000,
          run_kind: "QUALITY_PIPELINE",
          title: `Batch Run ${i}`,
          gate_status: "PASS",
        });
      }
      const retained = store.listRuns();
      expect(retained.length).toBe(200);
      expect(retained[0]?.run_id).toBe("run_cap_205");
      expect(retained[199]?.run_id).toBe("run_cap_6");

      const rejectedKeyField = CreateTestRunInputSchema.safeParse({
        run_kind: "COST_SIMULATION",
        title: "Forbidden Key Field",
        gate_status: "PASS",
        api_key: "secret_value_abc",
      });
      expect(rejectedKeyField.success).toBe(false);
    } finally {
      removeDirRecursive(tmpDir);
    }
  });

  it("serves v4 dashboard and baseline suite over ephemeral 127.0.0.1:0 createBffServer HTTP socket", async () => {
    const tmpDir = makeTempDataDir("pcr_v4_http_");
    const srv = createBffServer({
      host: "127.0.0.1",
      port: 0,
      dataDir: tmpDir,
      orchestratorUrl: "http://orchestrator.mock.internal",
      appConfigOverrides: {
        fetchImpl: buildOnlineOrchestratorFetchMock(),
      },
    });
    try {
      const boundPort = await srv.listen();
      expect(boundPort).toBeGreaterThan(0);
      expect(boundPort).not.toBe(8787);

      const baseUrl = `http://127.0.0.1:${boundPort}`;
      const postResp = await fetch(`${baseUrl}/v2/ops/testing/baseline-suite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(postResp.status).toBe(200);
      const suiteBody = (await postResp.json()) as {
        readonly suite_runs: readonly TestRunRecord[];
        readonly primary_run: TestRunRecord;
      };
      expect(suiteBody.suite_runs.length).toBe(4);
      expect(suiteBody.primary_run.gate_status).toBe("PASS");

      const dashResp = await fetch(`${baseUrl}/v2/ops/reports/dashboard`);
      expect(dashResp.status).toBe(200);
      const dashBody = (await dashResp.json()) as DashboardSummaryResponse;
      expect(dashBody.has_real_runs).toBe(true);
      expect(dashBody.kpis.total_runs).toBe(4);
    } finally {
      await srv.close();
      removeDirRecursive(tmpDir);
    }
  });

  it("supports POST /v2/auth/logout and DELETE /v2/ops/users/:accountId with default protection and restart persistence", async () => {
    const tmpDir = makeTempDataDir("pcr_v4_duality_");
    try {
      const runtime1 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        fetchImpl: buildOfflineOrchestratorFetchMock(),
      });

      const logoutWithId = await sendJson<{
        readonly logged_out: boolean;
        readonly account_id: string | null;
      }>(runtime1.app, "POST", "/v2/auth/logout", {
        account_id: "usr_test_bench",
        email: "test_bench@gmail.com",
      });
      expect(logoutWithId.status).toBe(200);
      expect(logoutWithId.data.logged_out).toBe(true);
      expect(logoutWithId.data.account_id).toBe("usr_test_bench");

      const logoutEmpty = await sendJson<{
        readonly logged_out: boolean;
        readonly account_id: string | null;
      }>(runtime1.app, "POST", "/v2/auth/logout");
      expect(logoutEmpty.status).toBe(200);
      expect(logoutEmpty.data.logged_out).toBe(true);
      expect(logoutEmpty.data.account_id).toBeNull();

      const delDefault = await sendJson<{
        readonly error_code: string;
        readonly message: string;
      }>(runtime1.app, "DELETE", "/v2/ops/users/usr_test_bench");
      expect(delDefault.status).toBe(400);
      expect(delDefault.data.error_code).toBe("DEFAULT_ACCOUNT_PROTECTED");

      const delMissing = await sendJson<{
        readonly error_code: string;
        readonly message: string;
      }>(runtime1.app, "DELETE", "/v2/ops/users/nonexistent");
      expect(delMissing.status).toBe(404);
      expect(delMissing.data.error_code).toBe("USER_NOT_FOUND");

      const registered = await sendJson<{
        readonly user: { readonly account_id: string; readonly email: string };
      }>(runtime1.app, "POST", "/v2/auth/register", {
        email: "duality_delete_me@example.com",
        username: "Delete Me",
        home_region: "Global-Region",
        subscription_tier: "PRO",
      });
      expect(registered.status).toBe(201);
      const createdAccountId = registered.data.user.account_id;

      const delCreated = await sendJson<{
        readonly deleted: boolean;
        readonly account_id: string;
      }>(runtime1.app, "DELETE", `/v2/ops/users/${createdAccountId}`);
      expect(delCreated.status).toBe(200);
      expect(delCreated.data.deleted).toBe(true);
      expect(delCreated.data.account_id).toBe(createdAccountId);

      const listAfterDelete = await getJson<{
        readonly users: ReadonlyArray<{ readonly account_id: string }>;
      }>(runtime1.app, "/v2/ops/users");
      expect(listAfterDelete.status).toBe(200);
      expect(listAfterDelete.data.users.map((u) => u.account_id)).toEqual(["usr_test_bench"]);

      const rawQuotaLedger = JSON.parse(
        fs.readFileSync(path.join(tmpDir, "quota_ledger.json"), "utf8"),
      ) as { accounts: Record<string, unknown> };
      expect(Object.keys(rawQuotaLedger.accounts)).toEqual(["usr_test_bench"]);

      const runtime2 = createBffRuntime({
        dataDir: tmpDir,
        dynamicRegionRouting: true,
        fetchImpl: buildOfflineOrchestratorFetchMock(),
      });
      const listAfterRestart = await getJson<{
        readonly users: ReadonlyArray<{ readonly account_id: string }>;
      }>(runtime2.app, "/v2/ops/users");
      expect(listAfterRestart.status).toBe(200);
      expect(listAfterRestart.data.users.map((u) => u.account_id)).toEqual(["usr_test_bench"]);
    } finally {
      removeDirRecursive(tmpDir);
    }
  });
});
