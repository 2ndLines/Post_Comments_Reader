import { RegionCodeSchema, ThresholdApproveRequestSchema } from "@pcr/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import { MAX_ASR_CODEPOINTS, runAsrBackcheck } from "../analyzers/asr-backcheck.ts";
import {
  calibrateVoicesConfig,
  comparePrimaryBackupLoudness,
  loadVoicesConfigForRegion,
} from "../analyzers/loudness-calibrator.ts";
import {
  assertStagingPolicyAllows,
  ExportableConfigDomainSchema,
  exportConfigYamlToLocalDir,
} from "../env-policy.ts";
import { mapRunnerError, parseJsonBody, sendErrorJson, type TestbenchRouteDeps } from "./shared.ts";

const ExportToConfigBodySchema = z
  .object({
    domain: ExportableConfigDomainSchema,
    relative_path: z.string().min(1).max(256),
    yaml_content: z.string().min(1).max(512_000),
  })
  .strict();

const VoiceCalibrationSampleBodySchema = z
  .object({
    voice_id: z.string().min(1).max(64),
    resolved_voice_id: z.string().min(1).max(128),
    provider_id: z.string().min(1).max(64).optional(),
    measured_lufs: z.number().finite(),
    measured_true_peak_dbtp: z.number().finite(),
  })
  .strict();

const CalibratorVoicesBodySchema = z
  .object({
    region_code: RegionCodeSchema.optional(),
    target_loudness_lufs: z.number().min(-24).max(-10).optional(),
    max_peak_limit_dbtp: z.number().finite().min(-6).max(-1).optional(),
    samples: z.array(VoiceCalibrationSampleBodySchema).min(1).max(128),
  })
  .strict();

const AsrBackcheckBodySchema = z
  .object({
    utterance_id: z.string().min(1).max(128).optional(),
    expected_text: z.string().max(MAX_ASR_CODEPOINTS),
    actual_text: z.string().max(MAX_ASR_CODEPOINTS).optional(),
    language_code: z.string().min(2).max(16).optional(),
    max_cer: z.number().min(0).max(1).optional(),
    strip_whitespace: z.boolean().optional(),
    strip_punctuation: z.boolean().optional(),
    lowercase: z.boolean().optional(),
  })
  .strict();

function buildAsrBackcheckInput(
  req: z.infer<typeof AsrBackcheckBodySchema>,
  deps: TestbenchRouteDeps,
): Parameters<typeof runAsrBackcheck>[0] {
  return {
    expectedText: req.expected_text,
    ...(req.actual_text !== undefined ? { actualText: req.actual_text } : {}),
    ...(req.utterance_id !== undefined ? { utteranceId: req.utterance_id } : {}),
    ...(req.language_code !== undefined ? { languageCode: req.language_code } : {}),
    ...(req.max_cer !== undefined ? { maxCer: req.max_cer } : {}),
    ...(deps.options.asrTranscriber !== undefined
      ? { transcriber: deps.options.asrTranscriber }
      : {}),
    normalization: {
      ...(req.strip_whitespace !== undefined ? { stripWhitespace: req.strip_whitespace } : {}),
      ...(req.strip_punctuation !== undefined ? { stripPunctuation: req.strip_punctuation } : {}),
      ...(req.lowercase !== undefined ? { lowercase: req.lowercase } : {}),
    },
  };
}

function formatCalibrationResponse(
  req: z.infer<typeof CalibratorVoicesBodySchema>,
  deps: TestbenchRouteDeps,
) {
  const targetRegion = req.region_code ?? deps.regionCode;
  const baseConfig = loadVoicesConfigForRegion(targetRegion, deps.configDir);
  const comparison = comparePrimaryBackupLoudness({
    baseConfig,
    ...(req.target_loudness_lufs !== undefined
      ? { targetLoudnessLufs: req.target_loudness_lufs }
      : {}),
    ...(req.max_peak_limit_dbtp !== undefined ? { maxPeakLimitDbtp: req.max_peak_limit_dbtp } : {}),
    samples: req.samples.map((s) => ({
      voiceId: s.voice_id,
      resolvedVoiceId: s.resolved_voice_id,
      ...(s.provider_id !== undefined ? { providerId: s.provider_id } : {}),
      measuredLufs: s.measured_lufs,
      measuredTruePeakDbtp: s.measured_true_peak_dbtp,
    })),
  });
  const result = comparison.calibration;
  return {
    region_code: result.regionCode,
    export_relative_path: result.exportRelativePath,
    can_export_local: deps.policy.capabilities.export_to_config,
    target_loudness_lufs: result.targetLoudnessLufs,
    max_peak_limit_dbtp: result.maxPeakLimitDbtp,
    updated_yaml: result.updatedYaml,
    diff_patch: result.diffPatch,
    updated_yaml_sha256: result.updatedYamlSha256,
    recommendations: result.recommendations.map((r) => ({
      voice_id: r.voiceId,
      provider_id: r.providerId,
      resolved_voice_id: r.resolvedVoiceId,
      target_lang: r.targetLang,
      previous_gain_db: r.previousGainDb,
      measured_lufs: r.measuredLufs,
      measured_true_peak_dbtp: r.measuredTruePeakDbtp,
      raw_gain_db: r.rawGainDb,
      recommended_gain_db: r.recommendedGainDb,
      clamped: r.clamped,
      peak_limit_dbtp: r.peakLimitDbtp,
      projected_true_peak_dbtp: r.projectedTruePeakDbtp,
      true_peak_overshoot: r.truePeakOvershoot,
      limiter_engaged: r.limiterEngaged,
    })),
    unmatched_samples: result.unmatchedSamples.map((u) => ({
      voice_id: u.voiceId,
      resolved_voice_id: u.resolvedVoiceId,
    })),
    primary_vs_backup: comparison.comparisons.map((c) => ({
      voice_id: c.voiceId,
      target_lang: c.targetLang,
      primary_provider_id: c.primaryProviderId,
      primary_resolved_voice_id: c.primaryResolvedVoiceId,
      primary_measured_lufs: c.primaryMeasuredLufs,
      primary_recommended_gain_db: c.primaryRecommendedGainDb,
      backup_provider_id: c.backupProviderId,
      backup_resolved_voice_id: c.backupResolvedVoiceId,
      backup_measured_lufs: c.backupMeasuredLufs,
      backup_recommended_gain_db: c.backupRecommendedGainDb,
      loudness_delta_lufs: c.loudnessDeltaLufs,
      gain_delta_db: c.gainDeltaDb,
      peak_delta_dbtp: c.peakDeltaDbtp,
    })),
    comparison_diff_summary: comparison.comparisonDiffSummary,
  };
}

export function registerCalibrationRoutes(app: Hono, deps: TestbenchRouteDeps): void {
  // Re-export check helper to guarantee calibrateVoicesConfig stays tree-shake clean
  void calibrateVoicesConfig;

  app.post("/api/calibrator/voices", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    try {
      assertStagingPolicyAllows(deps.policy, "/api/calibrator/voices", parsedBody.data);
      const validated = CalibratorVoicesBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid voice calibration payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      return c.json(formatCalibrationResponse(validated.data, deps), 200);
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.post("/api/calibrator/voices/compare", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    try {
      assertStagingPolicyAllows(deps.policy, "/api/calibrator/voices/compare", parsedBody.data);
      const validated = CalibratorVoicesBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid voice calibration payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      return c.json(formatCalibrationResponse(validated.data, deps), 200);
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.post("/api/asr/backcheck", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    try {
      assertStagingPolicyAllows(deps.policy, "/api/asr/backcheck", parsedBody.data);
      const validated = AsrBackcheckBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid ASR backcheck payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      const req = validated.data;
      if (req.actual_text === undefined && deps.options.asrTranscriber === undefined) {
        return sendErrorJson(
          c,
          400,
          "INVALID_PAYLOAD",
          "actual_text is required when no live ASR transcriber is configured on the runner",
        );
      }
      const result = await runAsrBackcheck(buildAsrBackcheckInput(req, deps));
      return c.json(
        {
          engine_id: result.engineId,
          transcription_latency_ms: result.transcriptionLatencyMs,
          normalized_expected: result.normalizedExpected,
          normalized_actual: result.normalizedActual,
          expected_chars: result.expectedChars,
          actual_chars: result.actualChars,
          edit_distance: result.editDistance,
          cer: result.cer,
          max_cer: result.maxCer,
          passed: result.passed,
          diff_hunks: result.diffHunks,
        },
        200,
      );
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.post("/local/export-to-config", async (c) => {
    try {
      assertStagingPolicyAllows(deps.policy, "/local/export-to-config");
      const parsedBody = await parseJsonBody(c);
      if ("error" in parsedBody) {
        return parsedBody.error;
      }
      const validated = ExportToConfigBodySchema.safeParse(parsedBody.data);
      if (!validated.success) {
        const issue = validated.error.issues[0]?.message ?? "Invalid config export payload";
        return sendErrorJson(c, 400, "INVALID_PAYLOAD", issue);
      }
      const result = await exportConfigYamlToLocalDir(deps.policy, {
        configDir: deps.configDir,
        domain: validated.data.domain,
        relativePath: validated.data.relative_path,
        yamlContent: validated.data.yaml_content,
      });
      return c.json(result, 200);
    } catch (err) {
      return mapRunnerError(c, err);
    }
  });

  app.get("/api/v1/thresholds", async (c) => {
    const items = await deps.store.thresholds.list(deps.regionCode);
    return c.json({ items }, 200);
  });

  app.post("/api/v1/thresholds/:thresholdId/approve", async (c) => {
    const parsedBody = await parseJsonBody(c);
    if ("error" in parsedBody) {
      return parsedBody.error;
    }
    const validated = ThresholdApproveRequestSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return sendErrorJson(c, 400, "INVALID_PAYLOAD", "Invalid threshold approve payload");
    }
    const existing = await deps.store.thresholds.getById(c.req.param("thresholdId"));
    if (existing === null) {
      return sendErrorJson(c, 404, "RESOURCE_NOT_FOUND", "Threshold record not found");
    }
    const updated = await deps.store.thresholds.upsert({
      ...existing,
      previous_value: existing.value,
      value: validated.data.proposed_value,
      status: "active",
      calibration_report_ref: validated.data.calibration_report_ref,
      approved_by: validated.data.approver_id,
      effective_at_epoch_ms: deps.nowMs(),
    });
    return c.json({ threshold: updated }, 200);
  });
}
