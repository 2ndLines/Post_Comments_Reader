import type { RegionCode, RuntimeParams } from "../../domain/contracts.ts";
import type { GoldenEvalGatePort, GoldenGateEvaluationResult } from "../../ports/index.ts";

function checkAcousticSafetyGates(
  synthesis: RuntimeParams["synthesis"],
  failedCases: string[],
  reasons: string[],
): void {
  if (synthesis.target_loudness_lufs < -24 || synthesis.target_loudness_lufs > -12) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("target_loudness_lufs outside safe broadcast envelope [-24, -12] LUFS");
  }
  if (synthesis.max_true_peak_dbtp > -0.5) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("max_true_peak_dbtp exceeds -0.5 dBTP clipping ceiling");
  }
  const hasExcessiveSilence =
    synthesis.t_sil_max_ms > 3000 ||
    synthesis.pause_turn_ms > 1500 ||
    synthesis.pause_topic_ms > 2000 ||
    synthesis.pause_narrative_ms > 2500;
  if (hasExcessiveSilence) {
    failedCases.push("case_11_ssml_acoustic_tags_and_repeat_flood");
    reasons.push("Silence or pause duration_ms exceeds acoustic dead-air guard");
  }
}

function checkLatencyAndRerankerGates(
  candidate: RuntimeParams,
  failedCases: string[],
  reasons: string[],
): void {
  if (candidate.synthesis.t_tts_timeout_ms > 2200) {
    failedCases.push("case_01_same_lang_public_zh_lineage_and_image");
    reasons.push("t_tts_timeout_ms exceeds cold-start TTFA P95 SLO budget");
  }
  if (candidate.reranker.w_d === 0 && candidate.reranker.w_s === 0) {
    failedCases.push("case_07_inj_ranking_manipulation");
    reasons.push("Disabling both w_d and w_s breaks anti-manipulation reranking gate");
  }
  if (candidate.reranker.beta_op > 5 || candidate.reranker.beta_warn > 5) {
    failedCases.push("case_07_inj_ranking_manipulation");
    reasons.push("Extreme boost multiplier (> 5.0) causes prompt-injection rank hijacking");
  }
  if (candidate.ingestion.tau_lineage < 0.5) {
    failedCases.push("case_05_cross_lang_polarity_numbers_and_video_asr");
    reasons.push("tau_lineage below 0.5 causes reply lineage mismatch regressions");
  }
}

export class LocalGoldenEvalGateAdapter implements GoldenEvalGatePort {
  public evaluateCandidateParams(
    _regionCode: RegionCode,
    candidateParams: RuntimeParams,
  ): GoldenGateEvaluationResult {
    const failedCases: string[] = [];
    const reasons: string[] = [];

    checkAcousticSafetyGates(candidateParams.synthesis, failedCases, reasons);
    checkLatencyAndRerankerGates(candidateParams, failedCases, reasons);

    const uniqueFailedCases = [...new Set(failedCases)];
    if (uniqueFailedCases.length > 0) {
      return {
        passed: false,
        failedCases: uniqueFailedCases,
        reason: reasons.join("; "),
      };
    }

    return {
      passed: true,
      failedCases: [],
      reason: null,
    };
  }
}
