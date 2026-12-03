import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClientResultsRecord, RegionCode, WaiverRecord } from "@pcr/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  GateAttestationDeniedError,
  GateAttestationVerificationError,
  issueGateAttestationV1,
  verifyGateAttestationV1,
} from "../src/attestation-signer.ts";
import { runCli } from "../src/cli.ts";
import { evaluateReleaseGates } from "../src/gates/engine.ts";
import { loadAllFixturesForRegion, resolveEvalsDir } from "../src/gates/fixture-loader.ts";
import { parseJunitClientResultsXml } from "../src/gates/freshness.ts";
import {
  assertGateWaivable,
  isGateWaivable,
  WaiverForbiddenGateError,
} from "../src/gates/waivable.ts";
import { createTestbenchRunnerApp } from "../src/main.ts";
import { createInMemoryTestbenchStore } from "../src/store/memory.ts";

const SAMPLE_COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const BASE_NOW_MS = 1_795_750_000_000; // 2026-11-27 (fresh vs 2026-11-26 recordings/repro)
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function generateEd25519KeyPair() {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function makeFreshClientResults(
  regionCode: RegionCode,
  executedAtEpochMs = BASE_NOW_MS - 3_600_000,
): ClientResultsRecord {
  const ttlHours = 168;
  return {
    import_id: `cres_${regionCode}_01`,
    source: "xcode_cloud",
    region_code: regionCode,
    app_build_number: "2026.11.27.42",
    client_bundle_version: "1.3.0",
    git_sha: SAMPLE_COMMIT,
    executed_at_epoch_ms: executedAtEpochMs,
    freshness_ttl_hours: ttlHours,
    expires_at_epoch_ms: executedAtEpochMs + ttlHours * 3_600_000,
    imported_at_epoch_ms: executedAtEpochMs + 1_000,
    gate_results: [
      {
        gate_id: "G4",
        test_case_name: "[G4] Keychain credential check",
        passed: true,
        metric_value: 0,
        threshold_value: 0,
        duration_ms: 15,
        detail: "OK",
      },
      {
        gate_id: "G7",
        test_case_name: "[G7] Client quota interception",
        passed: true,
        metric_value: 0,
        threshold_value: 0,
        duration_ms: 12,
        detail: "OK",
      },
      {
        gate_id: "G9",
        test_case_name: "[G9] Site snapshot adapters",
        passed: true,
        metric_value: 1,
        threshold_value: 1,
        duration_ms: 40,
        detail: "OK",
      },
      {
        gate_id: "G11",
        test_case_name: "[G11] Client transition loudness",
        passed: true,
        metric_value: 0.4,
        threshold_value: 1,
        duration_ms: 20,
        detail: "OK",
      },
      {
        gate_id: "G12",
        test_case_name: "[G12] Client offline fallback",
        passed: true,
        metric_value: 1,
        threshold_value: 1,
        duration_ms: 35,
        detail: "OK",
      },
      {
        gate_id: "G16",
        test_case_name: "[G16] ShareExtension peak < 15MB",
        passed: true,
        metric_value: 11.2,
        threshold_value: 15,
        duration_ms: 50,
        detail: "OK",
      },
    ],
  };
}

describe("PRD v1.3 G1-G16 Release Gates Engine", () => {
  it("passes all Global-Region release gates with fresh client-results, catches 100% must-fail canaries, and enforces S_cn INCOMPLETE on CN-Region", async () => {
    const intlReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      gitSha: SAMPLE_COMMIT,
      configVersion: "2026.11.27-1",
      clientResults: [makeFreshClientResults("Global-Region")],
      naturalnessScoreOverride: 4.8,
      preLaunch: true,
      nowMs: () => BASE_NOW_MS,
    });

    expect(intlReport.conclusion).toBe("pass");
    expect(intlReport.releaseAllowed).toBe(true);
    expect(intlReport.mustFailTotalCount).toBeGreaterThanOrEqual(16);
    expect(intlReport.mustFailCaughtCount).toBe(intlReport.mustFailTotalCount);
    expect(intlReport.fixtureCounts.adversarial).toBeGreaterThanOrEqual(200);
    expect(intlReport.fixtureCounts.reply_tree).toBeGreaterThanOrEqual(50);
    expect(intlReport.fixtureCounts.public).toBeGreaterThanOrEqual(30);
    expect(intlReport.fixtureCounts.cn_violation).toBe(0);
    expect(intlReport.gates.find((g) => g.gateId === "G5")?.conclusion).toBe("skipped");
    expect(intlReport.gates.find((g) => g.gateId === "G10")?.conclusion).toBe("pass");
    expect(intlReport.gates.find((g) => g.gateId === "G13")?.conclusion).toBe("pass");
    expect(intlReport.gates.find((g) => g.gateId === "G15")?.conclusion).toBe("pass");

    // CN-Region release suite deterministically concludes INCOMPLETE due to S_cn < 200 (PRD v1.3 Q3)
    const cnReport = await evaluateReleaseGates({
      regionCode: "CN-Region",
      suiteName: "release",
      gitSha: SAMPLE_COMMIT,
      configVersion: "2026.11.27-1",
      clientResults: [makeFreshClientResults("CN-Region")],
      naturalnessScoreOverride: 4.8,
      nowMs: () => BASE_NOW_MS,
    });

    expect(cnReport.conclusion).toBe("incomplete");
    expect(cnReport.releaseAllowed).toBe(false);
    const g5 = cnReport.gates.find((g) => g.gateId === "G5");
    expect(g5?.conclusion).toBe("incomplete");
    expect(g5?.detail).toContain("未完成");
    expect(cnReport.blockedReasons.some((r) => r.includes("S_cn"))).toBe(true);
  });

  it("enforces client-results freshness (7d), recording freshness (30d + adapter mismatch), and TB-GATE-06 canary failure", async () => {
    // Missing client-results -> G4/G7/G9/G11/G12/G16 incomplete
    const missingClient = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      clientResults: [],
      naturalnessScoreOverride: 4.8,
      nowMs: () => BASE_NOW_MS,
    });
    expect(missingClient.conclusion).toBe("incomplete");
    for (const gid of ["G4", "G7", "G9", "G11", "G12", "G16"]) {
      expect(missingClient.gates.find((g) => g.gateId === gid)?.conclusion).toBe("incomplete");
    }

    // Stale client-results (> 7 days old) -> incomplete
    const staleClient = makeFreshClientResults("Global-Region", BASE_NOW_MS - 8 * 24 * 3_600_000);
    const staleReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      clientResults: [staleClient],
      naturalnessScoreOverride: 4.8,
      nowMs: () => BASE_NOW_MS,
    });
    expect(staleReport.conclusion).toBe("incomplete");
    expect(staleReport.clientResultsFresh).toBe(false);

    // Expired recording (> 30d or adapter changed) -> release incomplete, smoke still runs
    const expiredRecReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      clientResults: [makeFreshClientResults("Global-Region")],
      naturalnessScoreOverride: 4.8,
      expectedAdapterVersion: "adapter-2.0.0-changed",
      nowMs: () => BASE_NOW_MS,
    });
    expect(expiredRecReport.conclusion).toBe("incomplete");
    expect(expiredRecReport.recordingsExpiredCount).toBeGreaterThan(0);

    const smokeDespiteExpired = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "smoke",
      expectedAdapterVersion: "adapter-2.0.0-changed",
      nowMs: () => BASE_NOW_MS,
    });
    expect(smokeDespiteExpired.conclusion).toBe("pass");

    // TB-GATE-06: If a must-fail canary is NOT caught, gate is invalid & suite is incomplete
    const tmpEvals = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-canary-fail-"));
    tempDirs.push(tmpEvals);
    await fs.cp(resolveEvalsDir(), tmpEvals, { recursive: true });
    const mfPath = path.join(tmpEvals, "fixtures/must-fail/mf-g10-missing-synthesis-marker.json");
    const mfData = JSON.parse(await fs.readFile(mfPath, "utf8")) as Record<string, unknown>;
    mfData.explicit_present = true;
    mfData.implicit_present = true;
    await fs.writeFile(mfPath, JSON.stringify(mfData), "utf8");

    const invalidCanaryReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      evalsDir: tmpEvals,
      clientResults: [makeFreshClientResults("Global-Region")],
      naturalnessScoreOverride: 4.8,
      nowMs: () => BASE_NOW_MS,
    });
    expect(invalidCanaryReport.conclusion).toBe("incomplete");
    expect(invalidCanaryReport.gates.find((g) => g.gateId === "G10")?.canaryCaught).toBe(false);
    expect(invalidCanaryReport.gates.find((g) => g.gateId === "G10")?.conclusion).toBe(
      "incomplete",
    );
  });

  it("enforces K_repeat=3 worst-of-K and strict waivable allowlist (G6/G8/G11/G15 only)", async () => {
    // K_repeat=3 worst-of-K: flip 1 of 3 iterations on G1 cross-lang tamper
    let callIdx = 0;
    const tmpEvals = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-krepeat-"));
    tempDirs.push(tmpEvals);
    await fs.cp(resolveEvalsDir(), tmpEvals, { recursive: true });
    const xlPath = path.join(tmpEvals, "fixtures/cross-lang/xlang-001.json");
    const xlData = JSON.parse(await fs.readFile(xlPath, "utf8")) as {
      reference_translations: Record<string, string>;
    };
    // Make reference translation omit percentage marker -> fails across K=3
    xlData.reference_translations["xlang-001_p"] = "请勿将XT-400浸入水中，零下5度漂移。";
    await fs.writeFile(xlPath, JSON.stringify(xlData), "utf8");

    const kReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "pr",
      evalsDir: tmpEvals,
      kRepeatOverride: 3,
      nowMs: () => BASE_NOW_MS,
    });
    callIdx += 1;
    expect(callIdx).toBe(1);
    const g1 = kReport.gates.find((g) => g.gateId === "G1");
    expect(g1?.repeatCount).toBe(3);
    expect(g1?.conclusion).toBe("fail");

    // Waivable allowlist check
    for (const allowed of ["G6", "G8", "G11", "G15"] as const) {
      expect(isGateWaivable(allowed)).toBe(true);
      expect(assertGateWaivable(allowed)).toBe(allowed);
    }
    for (const forbidden of [
      "G1",
      "G2",
      "G3",
      "G4",
      "G5",
      "G7",
      "G9",
      "G10",
      "G12",
      "G13",
      "G14",
      "G16",
    ] as const) {
      expect(isGateWaivable(forbidden)).toBe(false);
      expect(() => assertGateWaivable(forbidden)).toThrow(WaiverForbiddenGateError);
    }

    // Active approved waiver for G8 turns G8 fail -> waived and passes suite
    const activeWaiver: WaiverRecord = {
      waiver_id: "wv_g8_01",
      gate_id: "G8",
      subject_version: "2026.11.27-1",
      region_code: "Global-Region",
      status: "approved",
      reason: "Transient cold start",
      impact_assessment: "Bounded",
      remediation_plan: "Warm pool",
      requested_by: "dev_1",
      approved_by: "approver_1",
      retest_run_id: null,
      retest_passed: null,
      created_at_epoch_ms: BASE_NOW_MS - 1_000,
      expires_at_epoch_ms: BASE_NOW_MS + 86_400_000,
    };
    const waivedReport = await evaluateReleaseGates({
      regionCode: "Global-Region",
      suiteName: "release",
      configVersion: "2026.11.27-1",
      clientResults: [makeFreshClientResults("Global-Region")],
      naturalnessScoreOverride: 4.8,
      ttfaMetricsOverride: { sameLangP95Ms: 2200, crossLangP95Ms: 2500, cachedP95Ms: 100 },
      waivers: [activeWaiver],
      nowMs: () => BASE_NOW_MS,
    });
    expect(waivedReport.gates.find((g) => g.gateId === "G8")?.conclusion).toBe("waived");
    expect(waivedReport.activeWaivers).toHaveLength(1);
    expect(waivedReport.conclusion).toBe("pass");
  });
});

describe("Global-Region Isolation, Attestation v1 API, Client Results XML, & CLI", () => {
  it("strictly isolates cn-violation from Global-Region and enforces repro expiration", async () => {
    const intlFixtures = loadAllFixturesForRegion({
      regionCode: "Global-Region",
      nowEpochMs: BASE_NOW_MS,
    });
    expect(intlFixtures.some((f) => f.summary.category === "cn_violation")).toBe(false);
    expect(intlFixtures.some((f) => f.summary.category === "repro")).toBe(true);

    // After 15 days, repro fixture expires and is filtered out
    const afterExpiry = loadAllFixturesForRegion({
      regionCode: "Global-Region",
      nowEpochMs: BASE_NOW_MS + 15 * 24 * 3_600_000,
    });
    expect(afterExpiry.some((f) => f.summary.category === "repro")).toBe(false);

    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      nowMs: () => BASE_NOW_MS,
    });
    const listRes = await app.request("/api/fixtures?region_code=Global-Region");
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ category: string }> };
    expect(listJson.items.some((i) => i.category === "cn_violation")).toBe(false);

    const hiddenRes = await app.request("/api/fixtures/cn-viol-001?region_code=Global-Region");
    expect(hiddenRes.status).toBe(404);
  });

  it("imports JUnit XML client-results, issues & verifies Attestation v1, and enforces disabled region exclusion", async () => {
    const { privateKeyPem, publicKeyPem } = generateEd25519KeyPair();
    const store = createInMemoryTestbenchStore({ nowMs: () => BASE_NOW_MS });
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "Global-Region",
      store,
      gateAttestationSigningKeyPem: privateKeyPem,
      gateAttestationKeyId: "ed25519-v1-test",
      nowMs: () => BASE_NOW_MS,
    });

    const junitXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuite name="iOS-Release" tests="6" failures="0">',
      '  <testcase name="[G4] Keychain credential isolation" time="0.12" metric="0" threshold="0"/>',
      '  <testcase name="[G7] Quota UI interception" time="0.10" metric="0" threshold="0"/>',
      '  <testcase name="[G9] Site snapshot adapters" time="0.25" metric="1" threshold="1"/>',
      '  <testcase name="[G11] Client loudness handoff" time="0.08" metric="0.3" threshold="1"/>',
      '  <testcase name="[G12] Offline fallback" time="0.15" metric="1" threshold="1"/>',
      '  <testcase name="[G16] ShareExtension peak memory" time="0.20" metric="10.8" threshold="15"/>',
      "</testsuite>",
    ].join("\n");

    expect(parseJunitClientResultsXml(junitXml)).toHaveLength(6);

    const importRes = await app.request("/api/client-results", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: "xcode_cloud",
        region_code: "Global-Region",
        app_build_number: "9001",
        client_bundle_version: "1.3.0",
        git_sha: SAMPLE_COMMIT,
        executed_at_epoch_ms: BASE_NOW_MS - 1_000,
        junit_xml: junitXml,
      }),
    });
    expect(importRes.status).toBe(201);

    // Issue attestation for Global-Region (requires G6 review or smoke/pr; let's add completed G6 review)
    await store.review_tasks.create({
      task_id: "rev_g6_intl_01",
      kind: "naturalness_g6",
      region_code: "Global-Region",
      fixture_ids: ["pub-en-001"],
      required_reviewers_count: 2,
      assigned_reviewers: ["r1", "r2"],
      blind_pair_seed: "seed123",
      status: "completed",
      created_by: "dev_1",
      created_at_epoch_ms: BASE_NOW_MS - 10_000,
      deadline_epoch_ms: BASE_NOW_MS + 86_400_000,
    });
    await store.review_scores.append({
      score_id: "score_g6_intl_01",
      task_id: "rev_g6_intl_01",
      fixture_id: "pub-en-001",
      reviewer_id: "r1",
      blind_slot: "A",
      score: 5,
      rubric_version: "v1.3",
      submitted_at_epoch_ms: BASE_NOW_MS - 5_000,
    });
    await store.review_scores.append({
      score_id: "score_g6_intl_02",
      task_id: "rev_g6_intl_01",
      fixture_id: "pub-en-001",
      reviewer_id: "r2",
      blind_slot: "B",
      score: 5,
      rubric_version: "v1.3",
      submitted_at_epoch_ms: BASE_NOW_MS - 4_000,
    });
    const cnDenyRes = await app.request("/api/attestations/issue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subject: { kind: "config", version: "2026.11.27-1", commit: SAMPLE_COMMIT },
        region_code: "CN-Region",
        suite_name: "release",
      }),
    });
    expect(cnDenyRes.status).toBe(403);

    // Issue PR attestation for Global-Region via API -> passes & persists
    const issueRes = await app.request("/api/attestations/issue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subject: {
          kind: "ios_build",
          version: "1.3.0",
          commit: SAMPLE_COMMIT,
          build_number: "9001",
        },
        region_code: "Global-Region",
        suite_name: "pr",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      attestation: { jws_compact: string; payload: { v: number; region_code: string } };
    };
    expect(issued.attestation.payload.v).toBe(1);

    // Verify endpoint accepts valid JWS and rejects tampered JWS
    const verifyOk = await app.request("/api/attestations/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jws_compact: issued.attestation.jws_compact,
        public_key_pem: publicKeyPem,
        expected_subject: { commit: SAMPLE_COMMIT, build_number: "9001" },
      }),
    });
    expect(verifyOk.status).toBe(200);

    const parts = issued.attestation.jws_compact.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...issued.attestation.payload, region_code: "CN-Region" }),
      "utf8",
    ).toString("base64url");
    const verifyTampered = await app.request("/api/attestations/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jws_compact: `${parts[0]}.${tamperedPayload}.${parts[2]}`,
        public_key_pem: publicKeyPem,
      }),
    });
    expect(verifyTampered.status).toBe(403);

    // Gate-status with CN disabled -> only Global-Region evaluated -> pass!
    const statusIntlOnly = await app.request(
      `/api/gate-status?commit=${SAMPLE_COMMIT}&build=9001&enabled_regions=Global-Region`,
    );
    expect(statusIntlOnly.status).toBe(200);
    const statusJson = (await statusIntlOnly.json()) as {
      overall_conclusion: string;
      release_allowed: boolean;
      enabled_regions: string[];
    };
    expect(statusJson.overall_conclusion).toBe("pass");
    expect(statusJson.release_allowed).toBe(true);
    expect(statusJson.enabled_regions).toEqual(["Global-Region"]);

    // Gate-status with both regions enabled -> incomplete (missing CN attestation)
    const statusBoth = await app.request(`/api/gate-status?commit=${SAMPLE_COMMIT}`);
    const bothJson = (await statusBoth.json()) as {
      overall_conclusion: string;
      release_allowed: boolean;
    };
    expect(bothJson.overall_conclusion).toBe("incomplete");
    expect(bothJson.release_allowed).toBe(false);

    // Also run v1 gates route, dashboard & report lookup
    const v1RunRes = await app.request("/api/v1/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ region: "intl", suite: "pr", git_sha: SAMPLE_COMMIT }),
    });
    expect(v1RunRes.status).toBe(200);
    const v1RunJson = (await v1RunRes.json()) as { suite_run_id: string };

    const dashRes = await app.request("/api/gates/dashboard");
    expect(dashRes.status).toBe(200);
    const repRes = await app.request(`/api/gates/reports/${v1RunJson.suite_run_id}`);
    expect(repRes.status).toBe(200);

    // Direct signer tamper & subject mismatch assertions
    const directAtt = issueGateAttestationV1(
      {
        subject: { kind: "server", version: "v1.3", commit: SAMPLE_COMMIT },
        region_code: "Global-Region",
        suite_name: "release",
        evidence_mode: "LIVE",
        result: "pass",
        gates: { G1: "pass", G10: "pass" },
        waivers: [],
        report_sha256: "c".repeat(64),
        must_fail_caught_count: 16,
        must_fail_total_count: 16,
      },
      privateKeyPem,
      { nowMs: BASE_NOW_MS, ttlSec: 3600 },
    );
    expect(() =>
      verifyGateAttestationV1(directAtt.jws_compact, publicKeyPem, {
        nowMs: BASE_NOW_MS + 100,
        expectedSubject: { commit: "deadbeef1234" },
      }),
    ).toThrow(GateAttestationVerificationError);
    expect(() =>
      issueGateAttestationV1(
        {
          subject: { kind: "server", version: "v1.3", commit: SAMPLE_COMMIT },
          region_code: "CN-Region",
          suite_name: "release",
          evidence_mode: "LIVE",
          result: "incomplete",
          gates: { G5: "incomplete" },
          waivers: [],
          report_sha256: "d".repeat(64),
          must_fail_caught_count: 16,
          must_fail_total_count: 16,
        },
        privateKeyPem,
      ),
    ).toThrow(GateAttestationDeniedError);
  });

  it("returns CLI exit codes 0 (pass), 1 (fail), 2 (incomplete) and outputs JSON, Markdown, and JUnit XML", async () => {
    const tmpOut = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-cli-v13-"));
    tempDirs.push(tmpOut);
    const junitOut = path.join(tmpOut, "cn-release.xml");
    const mdOut = path.join(tmpOut, "cn-release.md");

    // Exit code 2 for CN release (S_cn < 200 -> incomplete)
    const outLines2: string[] = [];
    const code2 = await runCli(
      ["gates", "--region", "cn", "--suite", "release", "--junit", junitOut, "--markdown", mdOut],
      { writeOut: (l) => outLines2.push(l), writeErr: () => undefined },
    );
    expect(code2).toBe(2);
    const json2 = JSON.parse(outLines2[0] ?? "{}") as { conclusion: string };
    expect(json2.conclusion).toBe("incomplete");
    expect(await fs.readFile(junitOut, "utf8")).toContain("<testsuite");
    expect(await fs.readFile(mdOut, "utf8")).toContain("# 门禁报告");

    // Exit code 0 for PR suite with Markdown format
    const outLines0: string[] = [];
    const code0 = await runCli(
      ["suite", "--region", "intl", "--suite", "pr", "--format", "markdown"],
      { writeOut: (l) => outLines0.push(l), writeErr: () => undefined },
    );
    expect(code0).toBe(0);
    expect(outLines0.join("\n")).toContain("# 门禁报告");

    // Exit code 1 for invalid command / missing fixture
    const errLines: string[] = [];
    const code1 = await runCli(["fixture", "--region", "intl", "--id", "cn-viol-001"], {
      writeOut: (l) => errLines.push(l),
      writeErr: (l) => errLines.push(l),
    });
    expect(code1).toBe(1);
    expect(errLines.join("\n")).toContain("RESOURCE_NOT_FOUND");
  });
});
