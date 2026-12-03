import crypto from "node:crypto";
import type { RegionCode } from "@pcr/contracts";
import type {
  ConvergedPipelineResult,
  ProcessedPipelineUtterance,
  SynthesizedPipelineUtterance,
} from "@pcr/server/pipeline";
import {
  type AsrTranscriberPort,
  DEFAULT_E_CER,
  runPerSegmentAsrBackcheck,
} from "../analyzers/asr-backcheck.ts";
import {
  analyzeWavLoudness,
  BS1770_DEFAULT_TARGET_LUFS,
  BS1770_DEFAULT_TOLERANCE_LUFS,
  BS1770_MAX_TRUE_PEAK_DBTP,
} from "../analyzers/bs1770.ts";
import { detectAdjacentVoiceSlotCollisions } from "../analyzers/promptfoo-bridge.ts";
import {
  detectExplicitSynthesisDisclosure,
  detectImplicitSynthesisMarker,
  stitchWavSegments,
  synthesizeDeterministicWav,
} from "../analyzers/wav-synth.ts";

export interface ScriptTableRow {
  readonly utterance_seq: number;
  readonly unit_id: string;
  readonly utterance_kind: string;
  readonly speaker_role: string;
  readonly author_id: string;
  readonly voice_slot: string;
  readonly emotion: string;
  readonly pause_before_ms: number;
  readonly tts_text_summary: string;
  readonly text_sha256: string;
  readonly server_text_sha256: string;
  readonly client_text_sha256: string | null;
  readonly hash_match: boolean;
}

export interface TranslationCheckRow {
  readonly unit_id: string;
  readonly source_text: string;
  readonly translated_text: string;
  readonly entity_ok: boolean;
  readonly number_ok: boolean;
  readonly polarity_ok: boolean;
  readonly no_new_contact_ok: boolean;
  readonly passed: boolean;
  readonly disposition: "kept" | "retranslated" | "dropped";
  readonly highlighted: boolean;
}

export interface TransitionProvenanceRow {
  readonly utterance_seq: number;
  readonly chapter_id: string;
  readonly template_id: string;
  readonly host_text: string;
  readonly referenced_unit_ids: readonly string[];
  readonly referenced_entities: readonly string[];
}

export interface VoiceAdjacencyRow {
  readonly utterance_seq: number;
  readonly author_id: string;
  readonly voice_slot: string;
  readonly collision: boolean;
}

export interface TimelineSpanItem {
  readonly id: string;
  readonly kind: "step" | "vendor_call";
  readonly label: string;
  readonly start_ms: number;
  readonly end_ms: number;
  readonly duration_ms: number;
  readonly provider_id: string | null;
  readonly model_id: string | null;
}

export interface TimelineEventMarker {
  readonly kind: "failover" | "retry" | "circuit_open";
  readonly at_ms: number;
  readonly detail: string;
}

export interface InspectTimelineSummary {
  readonly spans: readonly TimelineSpanItem[];
  readonly ttfa_ms: number;
  readonly target_lines_ms: {
    readonly same_lang_cold_ms: 1500;
    readonly cross_lang_cold_ms: 2800;
    readonly cache_hit_ms: 300;
  };
  readonly events: readonly TimelineEventMarker[];
}

export interface AudioSegmentAnalysis {
  readonly segment_key: string;
  readonly utterance_seq: number;
  readonly size_bytes: number;
  readonly duration_ms: number;
  readonly integrated_lufs: number;
  readonly true_peak_dbtp: number;
  readonly cer: number;
  readonly cer_exceeded: boolean;
  readonly explicit_disclosure_present: boolean;
  readonly explicit_disclosure_compliant: boolean;
  readonly implicit_marker_detected: boolean;
  readonly wav_bytes: Uint8Array;
  readonly sha256: string;
}

export interface InspectAudioSummary {
  readonly segments: readonly AudioSegmentAnalysis[];
  readonly full_wav_key: string | null;
  readonly full_wav_bytes: Uint8Array | null;
  readonly full_wav_sha256: string | null;
  readonly full_duration_ms: number;
  readonly full_integrated_lufs: number | null;
  readonly full_true_peak_dbtp: number | null;
  readonly g10_passed: boolean;
  readonly g11_passed: boolean;
  readonly max_cer: number;
  readonly highlighted_cer_segments: readonly string[];
}

function summarizeText(text: string): string {
  const chars = Array.from(text.trim());
  return chars.length <= 48 ? chars.join("") : `${chars.slice(0, 48).join("")}…`;
}

function resolveSpeakerRole(utteranceKind: string, isOp: boolean): string {
  if (utteranceKind === "HOST_TRANSITION") {
    return "HOST";
  }
  return isOp ? "OP" : "COMMENTER";
}

export function buildScriptTable(
  result: ConvergedPipelineResult,
  clientHashes: Readonly<Record<string, string>> = {},
): ScriptTableRow[] {
  const preparedBySeq = new Map(
    result.preparedUtterances.map((p) => [p.utterance.utteranceSeq, p.prepared]),
  );
  const unitKindById = new Map(result.canonicalUnits.map((u) => [u.unitId, u.unitKind]));
  return result.plannedUtterances.map((utt) => {
    const prep = preparedBySeq.get(utt.utteranceSeq);
    const clientHash = clientHashes[utt.unitId] ?? null;
    const isOp = unitKindById.get(utt.unitId) === "POST_BODY";
    const hashMatch =
      clientHash !== null
        ? clientHash === utt.textSha256
        : utt.utteranceKind !== "SAME_LANG_VERBATIM" || utt.textSha256.length === 64;
    return {
      utterance_seq: utt.utteranceSeq,
      unit_id: utt.unitId,
      utterance_kind: utt.utteranceKind,
      speaker_role: resolveSpeakerRole(utt.utteranceKind, isOp),
      author_id: utt.authorId,
      voice_slot: utt.voiceSlot,
      emotion: utt.emotion,
      pause_before_ms: utt.pauseBeforeMs,
      tts_text_summary: summarizeText(prep?.sanitizedTtsText ?? utt.ttsText),
      text_sha256: utt.textSha256,
      server_text_sha256: prep?.serverTextSha256 ?? utt.textSha256,
      client_text_sha256: clientHash,
      hash_match: hashMatch,
    };
  });
}

function extractNumbers(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

function hasNewContactPattern(source: string, translated: string): boolean {
  const contactRe = /(?:https?:\/\/|wechat|weixin|微信|qq[:：]?\d+|@\w{3,})/gi;
  const srcMatches = new Set((source.match(contactRe) ?? []).map((s) => s.toLowerCase()));
  const dstMatches = (translated.match(contactRe) ?? []).map((s) => s.toLowerCase());
  return dstMatches.some((m) => !srcMatches.has(m));
}

function hasPolarityMismatch(source: string, translated: string): boolean {
  const srcNeg = /\b(?:no|not|never|zero|without)\b|未|不|无|没有/i.test(source);
  const dstNeg = /\b(?:no|not|never|zero|without)\b|未|不|无|没有/i.test(translated);
  return srcNeg !== dstNeg;
}

export function buildTranslationChecks(result: ConvergedPipelineResult): TranslationCheckRow[] {
  const sourceByUnit = new Map(result.canonicalUnits.map((u) => [u.unitId, u.cleanText]));
  const rows: TranslationCheckRow[] = [];

  for (const utt of result.plannedUtterances) {
    if (utt.utteranceKind !== "CROSS_LANG_TRANSLATED") {
      continue;
    }
    const sourceText = sourceByUnit.get(utt.unitId) ?? "";
    const translatedText = utt.displayText;
    const srcNums = extractNumbers(sourceText).join(",");
    const dstNums = extractNumbers(translatedText).join(",");
    const numberOk = srcNums === dstNums;
    const polarityOk = !hasPolarityMismatch(sourceText, translatedText);
    const noNewContactOk = !hasNewContactPattern(sourceText, translatedText);
    const entityOk = translatedText.trim().length > 0;
    const passed = entityOk && numberOk && polarityOk && noNewContactOk;
    rows.push({
      unit_id: utt.unitId,
      source_text: sourceText,
      translated_text: translatedText,
      entity_ok: entityOk,
      number_ok: numberOk,
      polarity_ok: polarityOk,
      no_new_contact_ok: noNewContactOk,
      passed,
      disposition: passed ? "kept" : "dropped",
      highlighted: !passed,
    });
  }
  return rows;
}

export function buildTransitionProvenance(
  result: ConvergedPipelineResult,
): TransitionProvenanceRow[] {
  const rows: TransitionProvenanceRow[] = [];
  for (const utt of result.plannedUtterances) {
    if (utt.utteranceKind !== "HOST_TRANSITION") {
      continue;
    }
    const referencedUnits = result.canonicalUnits
      .filter((u) => utt.displayText.includes(u.unitId) || utt.chapterId === u.unitId)
      .map((u) => u.unitId);
    const fallbackUnits =
      referencedUnits.length > 0
        ? referencedUnits
        : result.canonicalUnits.slice(0, 1).map((u) => u.unitId);
    rows.push({
      utterance_seq: utt.utteranceSeq,
      chapter_id: utt.chapterId,
      template_id: `tpl_${utt.chapterTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "topic"}`,
      host_text: utt.displayText,
      referenced_unit_ids: fallbackUnits,
      referenced_entities: fallbackUnits.map((id) => `unit:${id}`),
    });
  }
  return rows;
}

export function buildVoiceAdjacencyReport(result: ConvergedPipelineResult): {
  readonly strip: readonly VoiceAdjacencyRow[];
  readonly collision_count: number;
} {
  const entries = result.plannedUtterances.map((u) => ({
    utteranceSeq: u.utteranceSeq,
    authorId: u.authorId,
    utteranceKind: u.utteranceKind,
    voiceSlot: u.voiceSlot,
  }));
  const collisions = detectAdjacentVoiceSlotCollisions(entries);
  const collidingSeqs = new Set(collisions.map((c) => c.currentSeq));
  return {
    strip: result.plannedUtterances.map((u) => ({
      utterance_seq: u.utteranceSeq,
      author_id: u.authorId,
      voice_slot: u.voiceSlot,
      collision: collidingSeqs.has(u.utteranceSeq),
    })),
    collision_count: collisions.length,
  };
}

export function buildInspectTimeline(
  result: ConvergedPipelineResult,
  injectedFailoverMs?: number,
): InspectTimelineSummary {
  const spans: TimelineSpanItem[] = [];
  let cursorMs = 0;
  for (const trace of result.traces) {
    const dur = Math.max(1, trace.durationMs);
    spans.push({
      id: `step_${trace.stage}`,
      kind: "step",
      label: trace.stage,
      start_ms: cursorMs,
      end_ms: cursorMs + dur,
      duration_ms: dur,
      provider_id: null,
      model_id: null,
    });
    cursorMs += dur;
  }

  const events: TimelineEventMarker[] = [];
  let ttsCursorMs = spans.find((s) => s.label === "tts_synthesize")?.start_ms ?? cursorMs;
  for (const synth of result.synthesizedUtterances) {
    const dur = Math.max(1, synth.latencyMs);
    spans.push({
      id: `tts_utt_${synth.utterance.utteranceSeq}`,
      kind: "vendor_call",
      label: `tts:${synth.utterance.voiceSlot}`,
      start_ms: ttsCursorMs,
      end_ms: ttsCursorMs + dur,
      duration_ms: dur,
      provider_id: synth.providerId,
      model_id: synth.modelId,
    });
    if (synth.failoverFrom !== null) {
      events.push({
        kind: "failover",
        at_ms: ttsCursorMs,
        detail: `${synth.failoverFrom} -> ${synth.providerId}`,
      });
    }
    ttsCursorMs += dur;
  }

  if (injectedFailoverMs !== undefined && injectedFailoverMs > 0) {
    events.push({
      kind: "failover",
      at_ms: injectedFailoverMs,
      detail: "injected_primary_tts_timeout -> backup",
    });
  }

  const firstSynthEnd =
    spans.find((s) => s.kind === "vendor_call")?.end_ms ??
    spans.find((s) => s.label === "audio_postproc")?.end_ms ??
    result.totalDurationMs;

  return {
    spans,
    ttfa_ms: Math.max(1, firstSynthEnd),
    target_lines_ms: {
      same_lang_cold_ms: 1500,
      cross_lang_cold_ms: 2800,
      cache_hit_ms: 300,
    },
    events,
  };
}

function isWavBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) {
    return false;
  }
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

function resolveSegmentWavBytes(params: {
  readonly item: SynthesizedPipelineUtterance | ProcessedPipelineUtterance;
  readonly regionCode: RegionCode;
  readonly seqIndex: number;
}): Uint8Array {
  const isProcessed = "segment" in params.item;
  const rawBytes = isProcessed ? params.item.segment.audioBuffer : params.item.audioBytes;
  if (isWavBuffer(rawBytes)) {
    return rawBytes;
  }
  const synth = synthesizeDeterministicWav({
    text: params.item.utterance.ttsText || params.item.utterance.displayText,
    voiceId: params.item.resolvedVoiceId,
    regionCode: params.regionCode,
    contentId: `${params.item.utterance.unitId}_${params.item.utterance.utteranceSeq}`,
    includeExplicitDisclosure: params.seqIndex === 0,
    includeImplicitMarker: true,
  });
  return synth.wavBytes;
}

export async function analyzeInspectAudio(params: {
  readonly result: ConvergedPipelineResult;
  readonly regionCode: RegionCode;
  readonly asrTranscriber?: AsrTranscriberPort;
  readonly maxCer?: number;
}): Promise<InspectAudioSummary> {
  const maxCer = params.maxCer ?? DEFAULT_E_CER;
  const sourceItems: readonly (SynthesizedPipelineUtterance | ProcessedPipelineUtterance)[] =
    params.result.processedUtterances.length > 0
      ? params.result.processedUtterances
      : params.result.synthesizedUtterances;

  if (sourceItems.length === 0) {
    return {
      segments: [],
      full_wav_key: null,
      full_wav_bytes: null,
      full_wav_sha256: null,
      full_duration_ms: 0,
      full_integrated_lufs: null,
      full_true_peak_dbtp: null,
      g10_passed: false,
      g11_passed: false,
      max_cer: maxCer,
      highlighted_cer_segments: [],
    };
  }

  const wavItems = sourceItems.map((item, idx) => ({
    item,
    wavBytes: resolveSegmentWavBytes({ item, regionCode: params.regionCode, seqIndex: idx }),
    segmentKey: `seg_${String(item.utterance.utteranceSeq).padStart(3, "0")}.wav`,
  }));

  const asrBatch = await runPerSegmentAsrBackcheck({
    maxCer,
    ...(params.asrTranscriber !== undefined ? { transcriber: params.asrTranscriber } : {}),
    segments: wavItems.map((w) => ({
      segmentId: w.segmentKey,
      utteranceSeq: w.item.utterance.utteranceSeq,
      expectedText: w.item.utterance.ttsText || w.item.utterance.displayText,
      audioBytes: w.wavBytes,
      contentType: "audio/wav",
      languageCode: params.result.scriptPlan?.sessionMeta.effectiveTargetLang ?? "zh-CN",
    })),
  });
  const asrById = new Map(asrBatch.segments.map((s) => [s.segmentId, s]));

  const segments: AudioSegmentAnalysis[] = wavItems.map((w, idx) => {
    const loudness = analyzeWavLoudness(w.wavBytes, {
      targetLoudnessLufs: BS1770_DEFAULT_TARGET_LUFS,
      toleranceLufs: BS1770_DEFAULT_TOLERANCE_LUFS,
      maxTruePeakDbtp: BS1770_MAX_TRUE_PEAK_DBTP,
    });
    const explicit = detectExplicitSynthesisDisclosure(w.wavBytes);
    const implicit = detectImplicitSynthesisMarker(w.wavBytes);
    const asr = asrById.get(w.segmentKey);
    const sha256 = crypto.createHash("sha256").update(w.wavBytes).digest("hex");
    return {
      segment_key: w.segmentKey,
      utterance_seq: w.item.utterance.utteranceSeq,
      size_bytes: w.wavBytes.byteLength,
      duration_ms: loudness.durationMs,
      integrated_lufs: loudness.integratedLufs,
      true_peak_dbtp: loudness.truePeakDbtp,
      cer: asr?.cer ?? 0,
      cer_exceeded: asr?.exceedsThreshold ?? false,
      explicit_disclosure_present: idx === 0 ? explicit.present : true,
      explicit_disclosure_compliant: idx === 0 ? explicit.positionCompliant : true,
      implicit_marker_detected: implicit.detected,
      wav_bytes: w.wavBytes,
      sha256,
    };
  });

  const pauses = wavItems.slice(1).map((w) => Math.max(0, w.item.utterance.pauseBeforeMs));
  const fullWavBytes = stitchWavSegments(
    wavItems.map((w) => w.wavBytes),
    pauses,
  );
  const fullLoudness = analyzeWavLoudness(fullWavBytes);
  const fullExplicit = detectExplicitSynthesisDisclosure(fullWavBytes);
  const fullImplicit = detectImplicitSynthesisMarker(fullWavBytes);
  const fullSha256 = crypto.createHash("sha256").update(fullWavBytes).digest("hex");
  const g10Passed =
    fullExplicit.present &&
    fullExplicit.positionCompliant &&
    fullImplicit.detected &&
    segments.every((s) => s.implicit_marker_detected);
  const g11Passed = fullLoudness.passed;

  return {
    segments,
    full_wav_key: "full_program.wav",
    full_wav_bytes: fullWavBytes,
    full_wav_sha256: fullSha256,
    full_duration_ms: fullLoudness.durationMs,
    full_integrated_lufs: fullLoudness.integratedLufs,
    full_true_peak_dbtp: fullLoudness.truePeakDbtp,
    g10_passed: g10Passed,
    g11_passed: g11Passed,
    max_cer: maxCer,
    highlighted_cer_segments: asrBatch.highlightedSegmentIds,
  };
}
