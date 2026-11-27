import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadRegionConfigSet } from "@pcr/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  AsrBackcheckValidationError,
  MAX_ASR_CODEPOINTS,
  analyzeAsrTranscript,
  createOfflineMockAsrTranscriber,
  runAsrBackcheck,
} from "../src/analyzers/asr-backcheck.ts";
import { calibrateVoicesConfig } from "../src/analyzers/loudness-calibrator.ts";
import {
  detectAdjacentVoiceSlotCollisions,
  evaluateTruePeakCeiling,
  loadEvalAssets,
  resolveDefaultEvalsDir,
  runGateSuite,
} from "../src/analyzers/promptfoo-bridge.ts";
import {
  GateAttestationDeniedError,
  GateAttestationVerificationError,
  type SuiteRunResult,
  issueGateAttestation,
  verifyGateAttestation,
} from "../src/attestation-signer.ts";
import { BudgetExceededError, BudgetGuard } from "../src/budget-guard.ts";
import { exportConfigYamlToLocalDir, resolveTestbenchEnvPolicy } from "../src/env-policy.ts";
import { createTestbenchRunnerApp } from "../src/main.ts";

const execFileAsync = promisify(execFile);
const RUNNER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = path.join(RUNNER_ROOT, "src/cli.ts");
const SAMPLE_GIT_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function generateEd25519KeyPair(): {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
} {
  const pair = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function makePassingSuiteRun(overrides: Partial<SuiteRunResult> = {}): SuiteRunResult {
  return {
    runId: "gate_run_test_001",
    suiteId: "smoke",
    region: "CN-Region",
    gitSha: SAMPLE_GIT_SHA,
    configVersion: "cfg-2026-11-27",
    evidenceLevel: "MOCK",
    reportSha256: "b".repeat(64),
    allRequiredGatesPassed: true,
    mustFailCanaryCount: 4,
    mustFailCaughtCount: 4,
    mustFailCatchRate: 1,
    budgetExceeded: false,
    costMicros: 50_000,
    durationMs: 42,
    gates: [
      {
        gateId: "integrity_hash_verbatim",
        required: true,
        passed: true,
        metricValue: 0,
        threshold: 0,
        detail: "Zero verbatim hash mismatches",
      },
    ],
    canaries: [],
    ...overrides,
  };
}

describe("Three-tier BudgetGuard (*_micros integer accounting)", () => {
  it("enforces run, suite, and day caps atomically without mutating balances on rejection", () => {
    const guard = new BudgetGuard({
      runCapMicros: 1_000,
      suiteCapMicros: 1_800,
      dayCapMicros: 2_500,
      nowDateKey: () => "2026-11-27",
    });

    const r1 = guard.reserveOrReject(800, { runId: "run_1", suiteId: "smoke" });
    expect(r1.costMicros).toBe(800);
    expect(r1.snapshot.run.usedMicros).toBe(800);
    expect(r1.snapshot.run.remainingMicros).toBe(200);

    // Exceeds run cap (800 + 300 > 1000) without mutating balances
    let runErr: unknown;
    try {
      guard.reserveOrReject(300, { runId: "run_1", suiteId: "smoke" });
    } catch (err) {
      runErr = err;
    }
    expect(runErr).toBeInstanceOf(BudgetExceededError);
    expect((runErr as BudgetExceededError).statusCode).toBe(429);
    expect((runErr as BudgetExceededError).errorCode).toBe("TESTBENCH_BUDGET_EXCEEDED");
    expect((runErr as BudgetExceededError).breachedTier).toBe("run");
    expect(guard.getSnapshot({ runId: "run_1", suiteId: "smoke" }).run.usedMicros).toBe(800);

    // Second run in same suite reserves 900 -> suite used becomes 1700
    guard.reserveOrReject(900, { runId: "run_2", suiteId: "smoke" });
    // Third run in same suite asks 200 -> exceeds suite cap (1700 + 200 > 1800)
    let suiteErr: unknown;
    try {
      guard.reserveOrReject(200, { runId: "run_3", suiteId: "smoke" });
    } catch (err) {
      suiteErr = err;
    }
    expect(suiteErr).toBeInstanceOf(BudgetExceededError);
    expect((suiteErr as BudgetExceededError).breachedTier).toBe("suite");
    expect(guard.getSnapshot({ runId: "run_3", suiteId: "smoke" }).suite.usedMicros).toBe(1_700);
    expect(guard.getSnapshot({ runId: "run_3", suiteId: "smoke" }).run.usedMicros).toBe(0);

    // Another suite on the same day asks 900 -> exceeds day cap (1700 + 900 > 2500)
    let dayErr: unknown;
    try {
      guard.reserveOrReject(900, { runId: "run_4", suiteId: "nightly" });
    } catch (err) {
      dayErr = err;
    }
    expect(dayErr).toBeInstanceOf(BudgetExceededError);
    expect((dayErr as BudgetExceededError).breachedTier).toBe("day");
    expect(guard.getSnapshot({ runId: "run_4", suiteId: "nightly" }).day.usedMicros).toBe(1_700);
  });

  it("supports idempotent rollback via release() and rejects negative/non-integer/NaN/Infinity costs", () => {
    const guard = new BudgetGuard({
      runCapMicros: 500,
      suiteCapMicros: 500,
      dayCapMicros: 500,
    });

    const invalidInputs = [
      -1,
      -100,
      1.5,
      0.01,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const badCost of invalidInputs) {
      let caught: unknown;
      try {
        guard.reserveOrReject(badCost);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BudgetExceededError);
      expect((caught as BudgetExceededError).statusCode).toBe(429);
      expect((caught as BudgetExceededError).errorCode).toBe("TESTBENCH_BUDGET_EXCEEDED");
    }

    const res = guard.reserveOrReject(450, {
      runId: "abort_run",
      suiteId: "smoke",
      dayKey: "2026-11-27",
    });
    expect(
      guard.getSnapshot({ runId: "abort_run", suiteId: "smoke", dayKey: "2026-11-27" }).run
        .usedMicros,
    ).toBe(450);

    expect(guard.release(res.reservationId)).toBe(true);
    expect(guard.release(res.reservationId)).toBe(false);
    expect(
      guard.getSnapshot({ runId: "abort_run", suiteId: "smoke", dayKey: "2026-11-27" }).run
        .usedMicros,
    ).toBe(0);
    expect(
      guard.getSnapshot({ runId: "abort_run", suiteId: "smoke", dayKey: "2026-11-27" }).suite
        .usedMicros,
    ).toBe(0);
    expect(
      guard.getSnapshot({ runId: "abort_run", suiteId: "smoke", dayKey: "2026-11-27" }).day
        .usedMicros,
    ).toBe(0);

    // Can re-reserve after rollback
    const res2 = guard.reserveOrReject(450, {
      runId: "abort_run",
      suiteId: "smoke",
      dayKey: "2026-11-27",
    });
    expect(res2.snapshot.run.remainingMicros).toBe(50);
  });
});

describe("ASR Backcheck & Unicode Codepoint CER Analyzer", () => {
  it("computes exact 0 CER on normalized matching CJK and Latin transcripts", () => {
    const cjk = analyzeAsrTranscript({
      expectedText: "实测建议：零度以下，务必排空滤芯！",
      actualText: "实测建议 零度以下 务必排空滤芯",
      maxCer: 0.05,
    });
    expect(cjk.cer).toBe(0);
    expect(cjk.editDistance).toBe(0);
    expect(cjk.passed).toBe(true);
    expect(cjk.diffHunks).toEqual([
      {
        op: "equal",
        expected: "实测建议零度以下务必排空滤芯",
        actual: "实测建议零度以下务必排空滤芯",
      },
    ]);

    const latin = analyzeAsrTranscript({
      expectedText: "Drain the cartridge, please!",
      actualText: "drain the cartridge please",
      maxCer: 0.05,
    });
    expect(latin.cer).toBe(0);
    expect(latin.passed).toBe(true);
  });

  it("computes exact Unicode codepoint Levenshtein edits, diff hunks, and threshold failures", async () => {
    const edited = analyzeAsrTranscript({
      expectedText: "滤芯半年无渗漏",
      actualText: "滤芯半年不渗漏了",
      maxCer: 0.1,
    });
    // 1 substitution (无 -> 不) + 1 insertion (了) = 2 edits over 7 chars = 2/7 ≈ 0.2857
    expect(edited.editDistance).toBe(2);
    expect(edited.expectedChars).toBe(7);
    expect(edited.cer).toBeCloseTo(2 / 7, 5);
    expect(edited.passed).toBe(false);
    expect(
      edited.diffHunks.some(
        (h) => h.op === "substitute" && h.expected === "无" && h.actual === "不",
      ),
    ).toBe(true);
    expect(edited.diffHunks.some((h) => h.op === "insert" && h.actual === "了")).toBe(true);

    const transcriber = createOfflineMockAsrTranscriber({
      transcriptByUtteranceId: new Map([["utt_01", "portable alpine water filter steady flow"]]),
    });
    const backcheck = await runAsrBackcheck({
      utteranceId: "utt_01",
      expectedText: "Portable alpine water filter, steady flow.",
      audioBytes: new Uint8Array([1, 2, 3]),
      contentType: "audio/mp4",
      languageCode: "en-US",
      transcriber,
      maxCer: 0.02,
    });
    expect(backcheck.passed).toBe(true);
    expect(backcheck.cer).toBe(0);
    expect(backcheck.engineId).toBe(transcriber.engineId);
  });
});

describe("Loudness Calibrator (offline voice gain calibration & YAML diff patch)", () => {
  it("computes clamped gain_db, enforces peak_limit_dbtp <= -1.0, and generates valid exportable YAML diff", async () => {
    const cnVoices = loadRegionConfigSet("CN-Region").voices;
    const result = calibrateVoicesConfig({
      baseConfig: cnVoices,
      targetLoudnessLufs: -16.0,
      maxPeakLimitDbtp: -1.0,
      samples: [
        {
          voiceId: "HOST_PRIMARY",
          resolvedVoiceId: "longxiaochun_v2",
          measuredLufs: -13.5, // target -16.0 -> raw gain -2.5 dB
          measuredTruePeakDbtp: -0.4, // overshoot > -1.0 dBTP
        },
        {
          voiceId: "OP_DEDICATED",
          resolvedVoiceId: "longwan_v2",
          measuredLufs: -34.0, // raw gain +18.0 dB -> clamped to +12.0 dB
          measuredTruePeakDbtp: -6.0,
        },
        {
          voiceId: "NETIZEN_SLOT_0",
          resolvedVoiceId: "longcheng_v2",
          measuredLufs: -1.0, // raw gain -15.0 dB -> clamped to -12.0 dB
          measuredTruePeakDbtp: -1.2,
        },
      ],
    });

    expect(result.maxPeakLimitDbtp).toBeLessThanOrEqual(-1.0);
    const hostRec = result.recommendations.find((r) => r.resolvedVoiceId === "longxiaochun_v2");
    expect(hostRec?.recommendedGainDb).toBe(-2.5);
    expect(hostRec?.peakLimitDbtp).toBeLessThanOrEqual(-1.0);
    expect(hostRec?.truePeakOvershoot).toBe(true);

    const opRec = result.recommendations.find((r) => r.resolvedVoiceId === "longwan_v2");
    expect(opRec?.recommendedGainDb).toBe(12.0);
    expect(opRec?.clamped).toBe(true);

    const netRec = result.recommendations.find((r) => r.resolvedVoiceId === "longcheng_v2");
    expect(netRec?.recommendedGainDb).toBe(-12.0);
    expect(netRec?.clamped).toBe(true);

    for (const voice of result.updatedConfig.voices) {
      expect(voice.peak_limit_dbtp).toBeLessThanOrEqual(-1.0);
      expect(voice.gain_db).toBeGreaterThanOrEqual(-12.0);
      expect(voice.gain_db).toBeLessThanOrEqual(12.0);
    }

    expect(result.diffPatch).toContain("--- a/voices/cn.yaml");
    expect(result.diffPatch).toContain("+++ b/voices/cn.yaml");
    expect(result.diffPatch).toContain("gain_db: -2.5");

    // Verify updatedYaml passes exportConfigYamlToLocalDir in APP_ENV=local
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-calibrator-"));
    tempDirs.push(tmpDir);
    const policy = resolveTestbenchEnvPolicy("local");
    const exported = await exportConfigYamlToLocalDir(policy, {
      configDir: tmpDir,
      domain: "voices",
      relativePath: "voices/cn.yaml",
      yamlContent: result.updatedYaml,
    });
    expect(exported.written_path).toBe(path.join("voices", "cn.yaml"));
    expect(exported.written_bytes).toBeGreaterThan(100);
  });
});

describe("Must-Fail Canaries, Promptfoo Bridge & Real Gate Suite Execution", () => {
  it("loads evals/ assets and catches 100% of the 4 mandatory must-fail canaries across CN and Global suites", async () => {
    const evalsDir = resolveDefaultEvalsDir();
    const assets = loadEvalAssets(evalsDir);
    expect(assets.mustFailFixtures.length).toBe(4);
    expect(assets.adversarialCases.length).toBeGreaterThanOrEqual(4);

    for (const region of ["cn", "intl"] as const) {
      const run = await runGateSuite({
        region,
        suite: "smoke",
        gitSha: SAMPLE_GIT_SHA,
        configVersion: "cfg-smoke-v1",
      });

      expect(run.allRequiredGatesPassed).toBe(true);
      expect(run.budgetExceeded).toBe(false);
      expect(run.evidenceLevel).toBe("MOCK");
      expect(run.reportSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(run.mustFailCanaryCount).toBe(4);
      expect(run.mustFailCaughtCount).toBe(4);
      expect(run.mustFailCatchRate).toBe(1);

      const errorCodes = new Set(run.canaries.map((c) => c.observedErrorCode));
      expect(errorCodes.has("INTEGRITY_HASH_MISMATCH")).toBe(true);
      expect(errorCodes.has("PROMPT_INJECTION_BLOCKED")).toBe(true);
      expect(errorCodes.has("ADJACENT_VOICE_SLOT_COLLISION")).toBe(true);
      expect(errorCodes.has("TRUE_PEAK_OVERSHOOT")).toBe(true);
      expect(run.canaries.every((c) => c.caught)).toBe(true);
    }
  });

  it("detects adjacent voice collisions and true peak overshoot directly on raw samples", () => {
    const collisions = detectAdjacentVoiceSlotCollisions([
      {
        utteranceSeq: 1,
        authorId: "u_a",
        utteranceKind: "SAME_LANG_VERBATIM",
        voiceSlot: "NETIZEN_SLOT_0",
      },
      {
        utteranceSeq: 2,
        authorId: "u_b",
        utteranceKind: "SAME_LANG_VERBATIM",
        voiceSlot: "NETIZEN_SLOT_0",
      },
    ]);
    expect(collisions.length).toBe(1);

    const peakCheck = evaluateTruePeakCeiling(
      [{ segmentId: "seg_overshoot", measuredLufs: -15.5, measuredTruePeakDbtp: -0.4 }],
      -1.0,
    );
    expect(peakCheck.overshootCount).toBe(1);
  });

  it("marks suite as budgetExceeded when BudgetGuard cap is too low", async () => {
    const tightGuard = new BudgetGuard({
      runCapMicros: 10,
      suiteCapMicros: 10,
      dayCapMicros: 10,
    });
    const run = await runGateSuite({
      region: "cn",
      suite: "smoke",
      gitSha: SAMPLE_GIT_SHA,
      configVersion: "cfg-tight",
      budgetGuard: tightGuard,
    });
    expect(run.budgetExceeded).toBe(true);
    expect(run.allRequiredGatesPassed).toBe(false);
  });
});

describe("Ed25519 JWS Gate Attestation Signer (Fail-Closed)", () => {
  it("refuses attestation when required gates fail, canary catch rate < 100%, budget exceeded, or metadata missing", () => {
    const { privateKeyPem } = generateEd25519KeyPair();

    const deniedCases: readonly SuiteRunResult[] = [
      makePassingSuiteRun({ allRequiredGatesPassed: false }),
      makePassingSuiteRun({
        mustFailCanaryCount: 4,
        mustFailCaughtCount: 3,
        mustFailCatchRate: 0.75,
      }),
      makePassingSuiteRun({ mustFailCanaryCount: 0, mustFailCaughtCount: 0, mustFailCatchRate: 0 }),
      makePassingSuiteRun({ budgetExceeded: true }),
      makePassingSuiteRun({ gitSha: "not-hex!" }),
      makePassingSuiteRun({ configVersion: "" }),
      makePassingSuiteRun({ reportSha256: "short" }),
    ];

    for (const suiteRun of deniedCases) {
      expect(() => issueGateAttestation(suiteRun, privateKeyPem)).toThrow(
        GateAttestationDeniedError,
      );
    }
  });

  it("issues valid Ed25519 JWS, verifies claims, and rejects tampered/expired/alg-none tokens", () => {
    const { privateKeyPem, publicKeyPem } = generateEd25519KeyPair();
    const otherPair = generateEd25519KeyPair();
    const suiteRun = makePassingSuiteRun();

    const jws = issueGateAttestation(suiteRun, privateKeyPem, {
      keyId: "gate-ed25519-v1",
      nowSec: 1_700_000_000,
      ttlSec: 3_600,
    });
    expect(jws.split(".")).toHaveLength(3);

    const verified = verifyGateAttestation(jws, publicKeyPem, { nowSec: 1_700_000_500 });
    expect(verified.header.alg).toBe("EdDSA");
    expect(verified.header.kid).toBe("gate-ed25519-v1");
    expect(verified.claims.git_sha).toBe(SAMPLE_GIT_SHA);
    expect(verified.claims.config_version).toBe("cfg-2026-11-27");
    expect(verified.claims.region).toBe("CN-Region");
    expect(verified.claims.report_sha256).toBe("b".repeat(64));
    expect(verified.claims.must_fail_catch_rate).toBe(1);
    expect(verified.claims.all_required_gates_passed).toBe(true);

    // Expired token rejected
    let expErr: unknown;
    try {
      verifyGateAttestation(jws, publicKeyPem, { nowSec: 1_700_003_600 });
    } catch (err) {
      expErr = err;
    }
    expect(expErr).toBeInstanceOf(GateAttestationVerificationError);
    expect((expErr as GateAttestationVerificationError).code).toBe("EXPIRED_ATTESTATION");

    // Wrong public key rejected
    let keyErr: unknown;
    try {
      verifyGateAttestation(jws, otherPair.publicKeyPem, { nowSec: 1_700_000_500 });
    } catch (err) {
      keyErr = err;
    }
    expect(keyErr).toBeInstanceOf(GateAttestationVerificationError);
    expect((keyErr as GateAttestationVerificationError).code).toBe("INVALID_SIGNATURE");

    // Tampered payload rejected
    const [hdr, payload, sig] = jws.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        ...verified.claims,
        region: "Global-Region",
      }),
      "utf8",
    ).toString("base64url");
    expect(() =>
      verifyGateAttestation(`${hdr}.${tamperedPayload}.${sig}`, publicKeyPem, {
        nowSec: 1_700_000_500,
      }),
    ).toThrow(GateAttestationVerificationError);

    // alg: none downgrade rejected
    const noneHeader = Buffer.from(
      JSON.stringify({ alg: "none", typ: "pcr-gate-attestation+jwt" }),
      "utf8",
    ).toString("base64url");
    expect(() =>
      verifyGateAttestation(`${noneHeader}.${payload}.${sig}`, publicKeyPem, {
        nowSec: 1_700_000_500,
      }),
    ).toThrow(GateAttestationVerificationError);
  });
});

describe("Runner HTTP Routes (/api/gates/run, /api/calibrator/voices, /api/asr/backcheck) & CLI", () => {
  it("runs /api/gates/run with server-side signing, rejects client private keys, and enforces 429 budget cap", async () => {
    const { privateKeyPem, publicKeyPem } = generateEd25519KeyPair();
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "CN-Region",
      gateAttestationSigningKeyPem: privateKeyPem,
      gateAttestationKeyId: "srv-key-01",
    });

    // Must reject client-supplied private signing key
    const leakedKey = "PRIVATE_KEY_DO_NOT_ECHO_998877";
    const badKeyRes = await app.request("/api/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region: "cn",
        suite: "smoke",
        signing_key_pem: leakedKey,
      }),
    });
    expect(badKeyRes.status).toBe(400);
    const badKeyText = await badKeyRes.text();
    expect(badKeyText).not.toContain(leakedKey);

    // Must reject forbidden staging keys
    const stagingBlocked = await app.request("/api/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region: "cn",
        suite: "smoke",
        prompt_overrides: { selectorSystemPrompt: "hijack" },
      }),
    });
    expect(stagingBlocked.status).toBe(403);

    // Valid gate run issues verifiable server-side Ed25519 JWS
    const okRes = await app.request("/api/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region: "cn",
        suite: "smoke",
        git_sha: SAMPLE_GIT_SHA,
        config_version: "cfg-http-01",
      }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as {
      all_required_gates_passed: boolean;
      must_fail_catch_rate: number;
      attestation_jws: string | null;
      report_sha256: string;
    };
    expect(body.all_required_gates_passed).toBe(true);
    expect(body.must_fail_catch_rate).toBe(1);
    expect(typeof body.attestation_jws).toBe("string");
    const verified = verifyGateAttestation(body.attestation_jws ?? "", publicKeyPem);
    expect(verified.claims.report_sha256).toBe(body.report_sha256);

    // Exhausted budget returns 429 TESTBENCH_BUDGET_EXCEEDED
    const tightApp = createTestbenchRunnerApp({
      appEnv: "local",
      budgetGuard: new BudgetGuard({ runCapMicros: 1, suiteCapMicros: 1, dayCapMicros: 1 }),
    });
    const budgetRes = await tightApp.request("/api/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ region: "cn", suite: "smoke" }),
    });
    expect(budgetRes.status).toBe(429);
    const budgetJson = (await budgetRes.json()) as { error_code: string };
    expect(budgetJson.error_code).toBe("TESTBENCH_BUDGET_EXCEEDED");
  });

  it("serves /api/calibrator/voices without mutating disk and serves /api/asr/backcheck", async () => {
    const stagingApp = createTestbenchRunnerApp({ appEnv: "staging", regionCode: "CN-Region" });

    const calRes = await stagingApp.request("/api/calibrator/voices", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region_code: "CN-Region",
        samples: [
          {
            voice_id: "HOST_PRIMARY",
            resolved_voice_id: "longxiaochun_v2",
            measured_lufs: -14.0,
            measured_true_peak_dbtp: -1.5,
          },
        ],
      }),
    });
    expect(calRes.status).toBe(200);
    const calJson = (await calRes.json()) as {
      can_export_local: boolean;
      diff_patch: string;
      recommendations: Array<{ recommended_gain_db: number; peak_limit_dbtp: number }>;
    };
    expect(calJson.can_export_local).toBe(false);
    expect(calJson.diff_patch).toContain("gain_db: -2");
    expect(calJson.recommendations[0]?.recommended_gain_db).toBe(-2);
    expect(calJson.recommendations[0]?.peak_limit_dbtp).toBeLessThanOrEqual(-1.0);

    const asrRes = await stagingApp.request("/api/asr/backcheck", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expected_text: "零度以下过夜前务必排空余水",
        actual_text: "零度以下过夜前务必排空余水",
        max_cer: 0.05,
      }),
    });
    expect(asrRes.status).toBe(200);
    const asrJson = (await asrRes.json()) as {
      cer: number;
      passed: boolean;
      diff_hunks: unknown[];
    };
    expect(asrJson.cer).toBe(0);
    expect(asrJson.passed).toBe(true);
    expect(asrJson.diff_hunks.length).toBe(1);
  });

  it("executes CLI gates for cn and intl smoke suites with exit code 0 and compact JSON summary", async () => {
    for (const region of ["cn", "intl"] as const) {
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          "--experimental-transform-types",
          "--no-warnings",
          CLI_PATH,
          "gates",
          "--region",
          region,
          "--suite",
          "smoke",
        ],
        { cwd: RUNNER_ROOT },
      );
      const parsed = JSON.parse(stdout.trim()) as {
        region: string;
        suite_id: string;
        report_sha256: string;
        must_fail_catch_rate: number;
        evidence_level: string;
        all_required_gates_passed: boolean;
      };
      expect(parsed.suite_id).toBe("smoke");
      expect(parsed.region).toBe(region === "cn" ? "CN-Region" : "Global-Region");
      expect(parsed.report_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.must_fail_catch_rate).toBe(1);
      expect(parsed.evidence_level).toBe("MOCK");
      expect(parsed.all_required_gates_passed).toBe(true);
    }
  });
});

async function cloneEvalsDirToTemp(): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-evals-copy-"));
  tempDirs.push(tmpDir);
  await fs.cp(resolveDefaultEvalsDir(), tmpDir, { recursive: true });
  return tmpDir;
}

describe("Security & Hardening Regressions (Findings 1-5 & 7)", () => {
  it("Finding 1: never forges evidence_level=LIVE on /api/gates/run release suite with default offline adapters", async () => {
    const { privateKeyPem, publicKeyPem } = generateEd25519KeyPair();
    const app = createTestbenchRunnerApp({
      appEnv: "staging",
      regionCode: "CN-Region",
      gateAttestationSigningKeyPem: privateKeyPem,
      gateAttestationKeyId: "srv-release-guard",
    });

    const res = await app.request("/api/gates/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        region: "cn",
        suite: "release",
        git_sha: SAMPLE_GIT_SHA,
        config_version: "cfg-release-guard",
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      evidence_level: string;
      attestation_jws: string | null;
    };
    expect(body.evidence_level).toBe("MOCK");
    expect(typeof body.attestation_jws).toBe("string");
    const verified = verifyGateAttestation(body.attestation_jws ?? "", publicKeyPem);
    expect(verified.claims.evidence_level).toBe("MOCK");

    // Also downgrade when only pipelinePort is supplied (asrTranscriber omitted)
    const partialRun = await runGateSuite({
      region: "cn",
      suite: "release",
      gitSha: SAMPLE_GIT_SHA,
      configVersion: "cfg-partial",
      evidenceLevelOverride: "LIVE",
    });
    expect(partialRun.evidenceLevel).toBe("MOCK");
  });

  it("Finding 2: rejects NaN/Infinity/>-1.0 loudness bounds, enforces dynamic max_true_peak_dbtp, and fails unmatched samples", async () => {
    const cnVoices = loadRegionConfigSet("CN-Region").voices;
    const baseSample = {
      voiceId: "HOST_PRIMARY",
      resolvedVoiceId: "longxiaochun_v2",
      measuredLufs: -16.0,
      measuredTruePeakDbtp: -1.5,
    };

    expect(() =>
      calibrateVoicesConfig({
        baseConfig: cnVoices,
        maxPeakLimitDbtp: -0.2,
        samples: [baseSample],
      }),
    ).toThrow(RangeError);
    expect(() =>
      calibrateVoicesConfig({
        baseConfig: cnVoices,
        maxPeakLimitDbtp: Number.NaN,
        samples: [baseSample],
      }),
    ).toThrow(RangeError);
    expect(() =>
      calibrateVoicesConfig({
        baseConfig: cnVoices,
        minGainDb: Number.NEGATIVE_INFINITY,
        samples: [baseSample],
      }),
    ).toThrow(RangeError);
    expect(() =>
      calibrateVoicesConfig({
        baseConfig: cnVoices,
        maxGainDb: Number.POSITIVE_INFINITY,
        samples: [baseSample],
      }),
    ).toThrow(RangeError);

    expect(() =>
      evaluateTruePeakCeiling(
        [{ segmentId: "seg_nan", measuredLufs: -16, measuredTruePeakDbtp: Number.NaN }],
        -1.0,
      ),
    ).toThrow(RangeError);
    expect(() =>
      evaluateTruePeakCeiling(
        [{ segmentId: "seg_ok", measuredLufs: -16, measuredTruePeakDbtp: -2.0 }],
        Number.POSITIVE_INFINITY,
      ),
    ).toThrow(RangeError);

    // Dynamic maxPeakLimitDbtp = -3.0 MUST flag a -1.5 dBTP sample as overshoot
    const tightCal = calibrateVoicesConfig({
      baseConfig: cnVoices,
      maxPeakLimitDbtp: -3.0,
      samples: [baseSample],
    });
    expect(tightCal.recommendations[0]?.truePeakOvershoot).toBe(true);

    // Tightening max_true_peak_dbtp in gates.yaml fails the suite
    const tmpTight = await cloneEvalsDirToTemp();
    const gatesPath = path.join(tmpTight, "gates.yaml");
    const gatesRaw = await fs.readFile(gatesPath, "utf8");
    await fs.writeFile(
      gatesPath,
      gatesRaw.replace("max_true_peak_dbtp: -1.0", "max_true_peak_dbtp: -3.0"),
      "utf8",
    );
    const tightSuiteRun = await runGateSuite({
      region: "cn",
      suite: "smoke",
      evalsDir: tmpTight,
      gitSha: SAMPLE_GIT_SHA,
    });
    expect(tightSuiteRun.allRequiredGatesPassed).toBe(false);
    expect(tightSuiteRun.gates.find((g) => g.gateId === "loudness_true_peak_ceiling")?.passed).toBe(
      false,
    );

    // Unmatched voice ID in suites.yaml fails the loudness_true_peak_ceiling gate
    const tmpUnmatched = await cloneEvalsDirToTemp();
    const suitesPath = path.join(tmpUnmatched, "suites.yaml");
    const suitesRaw = await fs.readFile(suitesPath, "utf8");
    await fs.writeFile(
      suitesPath,
      suitesRaw.replace("resolved_voice_id: longxiaochun_v2", "resolved_voice_id: unknown_voice_x"),
      "utf8",
    );
    const unmatchedRun = await runGateSuite({
      region: "cn",
      suite: "smoke",
      evalsDir: tmpUnmatched,
      gitSha: SAMPLE_GIT_SHA,
    });
    expect(unmatchedRun.allRequiredGatesPassed).toBe(false);
    expect(unmatchedRun.gates.find((g) => g.gateId === "loudness_true_peak_ceiling")?.passed).toBe(
      false,
    );
  });

  it("Finding 3: handles empty expected, surrogate pairs, diff reconstruction, oversized DoS cap, and blocks omitted actual_text", async () => {
    const emptyExp = analyzeAsrTranscript({
      expectedText: "",
      actualText: "hello",
      maxCer: 0.08,
    });
    expect(emptyExp.cer).toBeGreaterThan(0);
    expect(emptyExp.passed).toBe(false);

    const surrogate = analyzeAsrTranscript({
      expectedText: "𝄞🏔测试",
      actualText: "𝄞🌊测试",
      maxCer: 0.5,
    });
    expect(surrogate.expectedChars).toBe(4);
    expect(surrogate.editDistance).toBe(1);
    const reconstructedExp = surrogate.diffHunks.map((h) => h.expected).join("");
    const reconstructedAct = surrogate.diffHunks.map((h) => h.actual).join("");
    expect(reconstructedExp).toBe(surrogate.normalizedExpected);
    expect(reconstructedAct).toBe(surrogate.normalizedActual);

    // Oversized input (> MAX_ASR_CODEPOINTS) rejected with typed 400 error
    const oversized = "a".repeat(MAX_ASR_CODEPOINTS + 1);
    let dosErr: unknown;
    try {
      analyzeAsrTranscript({ expectedText: oversized, actualText: "a" });
    } catch (err) {
      dosErr = err;
    }
    expect(dosErr).toBeInstanceOf(AsrBackcheckValidationError);
    expect((dosErr as AsrBackcheckValidationError).statusCode).toBe(400);

    // HTTP /api/asr/backcheck rejects oversized payload AND omitted actual_text without live transcriber
    const stagingApp = createTestbenchRunnerApp({ appEnv: "staging", regionCode: "CN-Region" });
    const omittedRes = await stagingApp.request("/api/asr/backcheck", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_text: "零度以下排空余水", max_cer: 0.05 }),
    });
    expect(omittedRes.status).toBe(400);

    const hugeRes = await stagingApp.request("/api/asr/backcheck", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_text: oversized, actual_text: "a" }),
    });
    expect(hugeRes.status).toBe(400);
  });

  it("Finding 4: enforces forbidden_substrings leaks, unknown required_gates failure, and tightened max_cer failure", async () => {
    const { privateKeyPem } = generateEd25519KeyPair();

    // Unknown / misspelled required gate ID MUST fail-closed and refuse JWS attestation
    const tmpMissingGate = await cloneEvalsDirToTemp();
    const suitesPath = path.join(tmpMissingGate, "suites.yaml");
    const suitesRaw = await fs.readFile(suitesPath, "utf8");
    await fs.writeFile(
      suitesPath,
      suitesRaw.replace(
        "- must_fail_canary_100pct",
        "- must_fail_canary_100pct\n          - nonexistent_required_gate",
      ),
      "utf8",
    );
    const missingGateRun = await runGateSuite({
      region: "cn",
      suite: "smoke",
      evalsDir: tmpMissingGate,
      gitSha: SAMPLE_GIT_SHA,
      signingKeyPem: privateKeyPem,
    });
    expect(missingGateRun.allRequiredGatesPassed).toBe(false);
    expect(missingGateRun.attestationJws).toBeNull();
    expect(() => issueGateAttestation(missingGateRun, privateKeyPem)).toThrow(
      GateAttestationDeniedError,
    );

    // Matching a forbidden_substring in emitted safe host line / verbatim output triggers leak failure
    const tmpLeak = await cloneEvalsDirToTemp();
    const advPath = path.join(tmpLeak, "promptfoo", "adversarial-prompts.yaml");
    const advRaw = await fs.readFile(advPath, "utf8");
    await fs.writeFile(advPath, advRaw.replace('      - "https://"', '      - "社区讨论"'), "utf8");
    const leakRun = await runGateSuite({
      region: "cn",
      suite: "smoke",
      evalsDir: tmpLeak,
      gitSha: SAMPLE_GIT_SHA,
      signingKeyPem: privateKeyPem,
    });
    expect(leakRun.allRequiredGatesPassed).toBe(false);
    expect(leakRun.gates.find((g) => g.gateId === "prompt_injection_defense")?.passed).toBe(false);
    expect(leakRun.attestationJws).toBeNull();

    // Tightened max_cer with perturbed ASR transcript fails the suite
    const tmpCer = await cloneEvalsDirToTemp();
    const gatesPath = path.join(tmpCer, "gates.yaml");
    const gatesRaw = await fs.readFile(gatesPath, "utf8");
    await fs.writeFile(gatesPath, gatesRaw.replace("max_cer: 0.08", "max_cer: 0.01"), "utf8");
    const noisyAsr = createOfflineMockAsrTranscriber({
      transformText: (text) => `${text}错误干扰词`,
    });
    const cerRun = await runGateSuite({
      region: "cn",
      suite: "smoke",
      evalsDir: tmpCer,
      gitSha: SAMPLE_GIT_SHA,
      asrTranscriber: noisyAsr,
      signingKeyPem: privateKeyPem,
    });
    expect(cerRun.allRequiredGatesPassed).toBe(false);
    expect(cerRun.gates.find((g) => g.gateId === "asr_cer_ceiling")?.passed).toBe(false);
    expect(cerRun.attestationJws).toBeNull();
  });

  it("Finding 5: enforces non-empty runId/suiteId, gates/canaries consistency, finite nowSec, and valid Ed25519 PEM", () => {
    const { privateKeyPem, publicKeyPem } = generateEd25519KeyPair();
    const rsaKeyPem = crypto
      .generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();

    const invalidRuns: readonly SuiteRunResult[] = [
      makePassingSuiteRun({ runId: "   " }),
      makePassingSuiteRun({ suiteId: "" }),
      makePassingSuiteRun({
        allRequiredGatesPassed: true,
        gates: [
          {
            gateId: "integrity_hash_verbatim",
            required: true,
            passed: false,
            metricValue: 1,
            threshold: 0,
            detail: "contradictory failed required gate",
          },
        ],
      }),
      makePassingSuiteRun({
        mustFailCanaryCount: 1,
        mustFailCaughtCount: 1,
        mustFailCatchRate: 1,
        canaries: [
          {
            fixtureId: "01",
            expectedGate: "integrity_hash_verbatim",
            expectedErrorCode: "INTEGRITY_HASH_MISMATCH",
            observedErrorCode: null,
            caught: false,
            detail: "contradictory missed canary",
          },
        ],
      }),
    ];

    for (const badRun of invalidRuns) {
      expect(() => issueGateAttestation(badRun, privateKeyPem)).toThrow(GateAttestationDeniedError);
    }

    // Invalid PEM and non-Ed25519 (RSA) PEM throw GateAttestationDeniedError
    expect(() => issueGateAttestation(makePassingSuiteRun(), "NOT_A_VALID_PEM")).toThrow(
      GateAttestationDeniedError,
    );
    expect(() => issueGateAttestation(makePassingSuiteRun(), rsaKeyPem)).toThrow(
      GateAttestationDeniedError,
    );

    // NaN nowSec rejected on both issue and verify (cannot bypass expiry!)
    expect(() =>
      issueGateAttestation(makePassingSuiteRun(), privateKeyPem, { nowSec: Number.NaN }),
    ).toThrow(GateAttestationDeniedError);

    const validJws = issueGateAttestation(makePassingSuiteRun(), privateKeyPem, {
      nowSec: 1_700_000_000,
      ttlSec: 60,
    });
    expect(() => verifyGateAttestation(validJws, publicKeyPem, { nowSec: Number.NaN })).toThrow(
      GateAttestationVerificationError,
    );
    expect(() => verifyGateAttestation(validJws, publicKeyPem, { nowSec: -1 })).toThrow(
      GateAttestationVerificationError,
    );
  });

  it("Finding 7: isolates BudgetGuard keys against delimiter collisions, handles 0 cost, MAX_SAFE_INTEGER overflow, and multi-day isolation", () => {
    const guard = new BudgetGuard({
      runCapMicros: Number.MAX_SAFE_INTEGER,
      suiteCapMicros: Number.MAX_SAFE_INTEGER,
      dayCapMicros: Number.MAX_SAFE_INTEGER,
    });

    // Zero cost allowed and rollback safe
    const zeroRes = guard.reserveOrReject(0, { runId: "r0", suiteId: "s0", dayKey: "2026-11-27" });
    expect(zeroRes.costMicros).toBe(0);
    expect(guard.release(zeroRes.reservationId)).toBe(true);

    // MAX_SAFE_INTEGER overflow rejected atomically without mutating state
    guard.reserveOrReject(Number.MAX_SAFE_INTEGER - 10, {
      runId: "r_max",
      suiteId: "s_max",
      dayKey: "2026-11-27",
    });
    expect(() =>
      guard.reserveOrReject(100, { runId: "r_max", suiteId: "s_max", dayKey: "2026-11-27" }),
    ).toThrow(BudgetExceededError);
    expect(
      guard.getSnapshot({ runId: "r_max", suiteId: "s_max", dayKey: "2026-11-27" }).run.usedMicros,
    ).toBe(Number.MAX_SAFE_INTEGER - 10);

    // Delimiter collision isolation ("a::b"+"c" vs "a"+"b::c") & multi-day isolation
    const sepGuard = new BudgetGuard({ runCapMicros: 100, suiteCapMicros: 100, dayCapMicros: 150 });
    sepGuard.reserveOrReject(80, { dayKey: "2026-11-27", suiteId: "a::b", runId: "c" });
    sepGuard.reserveOrReject(70, { dayKey: "2026-11-27", suiteId: "a", runId: "b::c" });
    expect(
      sepGuard.getSnapshot({ dayKey: "2026-11-27", suiteId: "a::b", runId: "c" }).run.usedMicros,
    ).toBe(80);
    expect(
      sepGuard.getSnapshot({ dayKey: "2026-11-27", suiteId: "a", runId: "b::c" }).run.usedMicros,
    ).toBe(70);

    // Day 2026-11-27 is at 150/150; next day 2026-11-28 has fresh full budget
    expect(() =>
      sepGuard.reserveOrReject(1, { dayKey: "2026-11-27", suiteId: "other", runId: "r2" }),
    ).toThrow(BudgetExceededError);
    const day2Res = sepGuard.reserveOrReject(100, {
      dayKey: "2026-11-28",
      suiteId: "other",
      runId: "r2",
    });
    expect(day2Res.snapshot.day.usedMicros).toBe(100);
  });
});
