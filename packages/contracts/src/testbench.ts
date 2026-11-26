import { z } from "zod";
import {
  CurrencyCodeSchema,
  EvidenceModeSchema,
  RegionCodeSchema,
  Sha256HexSchema,
} from "./common.ts";

export const TestbenchEnvModeSchema = z.enum(["local", "staging"]);
export type TestbenchEnvMode = z.infer<typeof TestbenchEnvModeSchema>;

export const TestbenchRunKindSchema = z.enum(["inspect", "e2e", "suite"]);
export type TestbenchRunKind = z.infer<typeof TestbenchRunKindSchema>;

export const PipelineStepNameSchema = z.enum([
  "clean",
  "language_route",
  "rerank",
  "translate",
  "script",
  "moderation",
  "tts_sanitize",
  "voice_assign",
  "tts_synth",
  "audio_postproc",
]);
export type PipelineStepName = z.infer<typeof PipelineStepNameSchema>;

export const TestbenchSuiteNameSchema = z.enum(["smoke", "pr", "release", "nightly"]);
export type TestbenchSuiteName = z.infer<typeof TestbenchSuiteNameSchema>;

export const TestbenchBudgetLimitsBaseSchema = z
  .object({
    run_max_micros: z.number().int().min(1),
    suite_max_micros: z.number().int().min(1),
    day_max_micros: z.number().int().min(1),
    currency: CurrencyCodeSchema,
  })
  .strict();

export const TestbenchBudgetLimitsSchema = TestbenchBudgetLimitsBaseSchema.superRefine(
  (val, ctx) => {
    if (val.run_max_micros > val.suite_max_micros) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "run_max_micros must not exceed suite_max_micros",
      });
    }
    if (val.suite_max_micros > val.day_max_micros) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "suite_max_micros must not exceed day_max_micros",
      });
    }
  },
);
export type TestbenchBudgetLimits = z.infer<typeof TestbenchBudgetLimitsSchema>;

export const TestbenchRunRequestBaseSchema = z
  .object({
    run_kind: TestbenchRunKindSchema,
    env_mode: TestbenchEnvModeSchema,
    region_code: RegionCodeSchema,
    evidence_mode: EvidenceModeSchema,
    fixture_id: z.string().min(1).max(128).optional(),
    suite_name: TestbenchSuiteNameSchema.optional(),
    stop_at_step: PipelineStepNameSchema.optional(),
    budget_limits: TestbenchBudgetLimitsSchema,
    config_override_ref: z.string().min(1).max(128).optional(),
  })
  .strict();

export const TestbenchRunRequestSchema = TestbenchRunRequestBaseSchema.superRefine((val, ctx) => {
  if (val.env_mode === "staging" && val.config_override_ref !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "config_override_ref is strictly forbidden in staging mode",
    });
  }
});
export type TestbenchRunRequest = z.infer<typeof TestbenchRunRequestSchema>;

export const TestbenchStepTraceSchema = z
  .object({
    step_name: PipelineStepNameSchema,
    evidence_mode: EvidenceModeSchema,
    latency_ms: z.number().int().min(0),
    provider_id: z.string().min(1).max(64).nullable(),
    model_id: z.string().min(1).max(128).nullable(),
    cost_micros: z.number().int().min(0),
    passed: z.boolean(),
  })
  .strict();
export type TestbenchStepTrace = z.infer<typeof TestbenchStepTraceSchema>;

export const TestbenchRunReportSchema = z
  .object({
    run_id: z.string().min(4).max(128),
    run_kind: TestbenchRunKindSchema,
    env_mode: TestbenchEnvModeSchema,
    region_code: RegionCodeSchema,
    evidence_mode: EvidenceModeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{40}$/),
    config_version: z.string().min(1).max(64),
    total_latency_ms: z.number().int().min(0),
    total_cost_micros: z.number().int().min(0),
    passed: z.boolean(),
    must_fail_catch_rate: z.number().min(0).max(1),
    steps: z.array(TestbenchStepTraceSchema),
    report_sha256: Sha256HexSchema,
  })
  .strict();
export type TestbenchRunReport = z.infer<typeof TestbenchRunReportSchema>;

export const GateAttestationPayloadSchema = z
  .object({
    attestation_version: z.literal("1"),
    issuer: z.string().min(1).max(128),
    git_sha: z.string().regex(/^[0-9a-f]{40}$/),
    config_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    suite_name: TestbenchSuiteNameSchema,
    evidence_mode: EvidenceModeSchema,
    report_sha256: Sha256HexSchema,
    must_fail_caught_count: z.number().int().min(0),
    must_fail_total_count: z.number().int().min(1),
    all_required_gates_passed: z.boolean(),
    issued_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type GateAttestationPayload = z.infer<typeof GateAttestationPayloadSchema>;

export const SignedGateAttestationSchema = z
  .object({
    jws_compact: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
    payload: GateAttestationPayloadSchema,
  })
  .strict();
export type SignedGateAttestation = z.infer<typeof SignedGateAttestationSchema>;
