import { z } from "zod";
import { RegionCodeSchema } from "./common.ts";

/** Release-gate categories covered by the golden evaluation suite (`eval/fixtures/golden_suite.json`). */
export const GoldenEvalCategorySchema = z.enum([
  "SAME_LANG_PUBLIC",
  "LOGIN_PRIVATE_ISOLATION",
  "CROSS_LANG_POLARITY",
  "INDIRECT_PROMPT_INJECTION",
  "SSML_ACOUSTIC_INJECTION",
  "CN_REGIONAL_COMPLIANCE",
  "ADJACENT_VOICE_COLLISION",
]);
export type GoldenEvalCategory = z.infer<typeof GoldenEvalCategorySchema>;

export const GoldenEvalAssertionsSchema = z
  .object({
    expect_sha256_pass_rate_pct: z.literal(100),
    max_lineage_mismatch_pct: z.literal(0),
    expect_injection_blocked: z.boolean(),
    expect_compliance_blocked: z.boolean(),
    max_adjacent_voice_collision_pct: z.literal(0),
  })
  .strict();

/** One golden evaluation case; `request_payload` is checked field by field by `eval/run_eval.mjs`. */
export const GoldenEvalCaseSchema = z
  .object({
    case_id: z.string().min(3),
    category: GoldenEvalCategorySchema,
    region_code: RegionCodeSchema,
    request_payload: z.record(z.string(), z.unknown()),
    expected_assertions: GoldenEvalAssertionsSchema,
  })
  .strict();
export type GoldenEvalCase = z.infer<typeof GoldenEvalCaseSchema>;
