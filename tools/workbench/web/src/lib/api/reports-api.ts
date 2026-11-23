import { asNumber } from "@/lib/api-normalizers";
import { requestJson } from "@/lib/api/core";
import {
  normalizeBaselineSuiteResponse,
  normalizeDashboardAnalytics,
  normalizeTestRunRecord,
} from "@/lib/report-normalizers";
import type {
  BaselineSuiteResponse,
  DashboardAnalyticsResponse,
  GateCheckItem,
  GateVerdict,
  RegionCode,
  SubscriptionTier,
  TestRunKind,
  TestRunMetrics,
  TestRunRecord,
  TestRunVendorSummary,
} from "@/types/workbench";

export interface CreateReportRunInput {
  run_id?: string;
  created_at_ms?: number;
  run_kind: TestRunKind;
  title: string;
  actor_account_id: string;
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  post_id: string;
  vendor_summary: TestRunVendorSummary;
  gate_status: GateVerdict;
  summary_note: string;
  gate_checks: GateCheckItem[];
  metrics: TestRunMetrics;
}

export async function apiListReportRuns(params?: {
  kind?: TestRunKind;
  actorAccountId?: string;
  limit?: number;
}): Promise<TestRunRecord[]> {
  const search = new URLSearchParams();
  if (params?.kind) {
    search.set("kind", params.kind);
  }
  if (params?.actorAccountId) {
    search.set("actor_account_id", params.actorAccountId);
  }
  if (typeof params?.limit === "number" && params.limit > 0) {
    search.set("limit", String(params.limit));
  }
  const qs = search.toString();
  const path = qs ? `/v2/ops/reports/runs?${qs}` : "/v2/ops/reports/runs";
  const raw = await requestJson<Record<string, unknown>>(path);
  const runs = Array.isArray(raw.runs) ? raw.runs : [];
  return runs.map(normalizeTestRunRecord);
}

export async function apiCreateReportRun(payload: CreateReportRunInput): Promise<TestRunRecord> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/reports/runs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeTestRunRecord(raw.run ?? raw);
}

export async function apiDeleteReportRun(runId: string): Promise<void> {
  await requestJson(`/v2/ops/reports/runs/${encodeURIComponent(runId)}`, {
    method: "DELETE",
  });
}

export async function apiClearReportRuns(params?: {
  actorAccountId?: string;
}): Promise<{ cleared_count: number }> {
  const path = params?.actorAccountId
    ? `/v2/ops/reports/runs?actor_account_id=${encodeURIComponent(params.actorAccountId)}`
    : "/v2/ops/reports/runs";
  const raw = await requestJson<Record<string, unknown>>(path, {
    method: "DELETE",
  });
  return { cleared_count: asNumber(raw.cleared_count, 0) };
}

export async function apiFetchDashboardAnalytics(): Promise<DashboardAnalyticsResponse> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/reports/dashboard");
  return normalizeDashboardAnalytics(raw);
}

export async function apiRunSecurityRedlinesSuite(options?: {
  actorAccountId?: string;
}): Promise<TestRunRecord> {
  const body = options?.actorAccountId ? { actor_account_id: options.actorAccountId } : {};
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/testing/redlines-run", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeTestRunRecord(raw.run ?? raw);
}

export async function apiRunBaselineSuite(options?: {
  actorAccountId?: string;
}): Promise<BaselineSuiteResponse> {
  const body = options?.actorAccountId ? { actor_account_id: options.actorAccountId } : {};
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/testing/baseline-suite", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeBaselineSuiteResponse(raw);
}
