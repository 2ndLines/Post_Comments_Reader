export type AsrDiffOp = "equal" | "insert" | "delete" | "substitute";

export interface AsrDiffHunk {
  readonly op: AsrDiffOp;
  readonly expected: string;
  readonly actual: string;
}

export interface AsrNormalizationOptions {
  readonly stripWhitespace?: boolean;
  readonly stripPunctuation?: boolean;
  readonly lowercase?: boolean;
  readonly nfkc?: boolean;
}

export interface AsrAnalysisInput {
  readonly expectedText: string;
  readonly actualText: string;
  readonly maxCer?: number;
  readonly normalization?: AsrNormalizationOptions;
}

export interface AsrAnalysisResult {
  readonly normalizedExpected: string;
  readonly normalizedActual: string;
  readonly expectedChars: number;
  readonly actualChars: number;
  readonly editDistance: number;
  readonly cer: number;
  readonly maxCer: number;
  readonly passed: boolean;
  readonly diffHunks: readonly AsrDiffHunk[];
}

export interface AsrTranscriptionRequest {
  readonly utteranceId: string;
  readonly audioBytes: Uint8Array;
  readonly contentType: string;
  readonly languageCode: string;
  readonly expectedTextHint?: string;
}

export interface AsrTranscriptionResult {
  readonly transcriptText: string;
  readonly engineId: string;
  readonly confidence: number;
  readonly latencyMs: number;
}

export interface AsrTranscriberPort {
  readonly engineId: string;
  transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult>;
}

export interface AsrBackcheckInput {
  readonly utteranceId?: string;
  readonly expectedText: string;
  readonly actualText?: string;
  readonly audioBytes?: Uint8Array;
  readonly contentType?: string;
  readonly languageCode?: string;
  readonly transcriber?: AsrTranscriberPort;
  readonly maxCer?: number;
  readonly normalization?: AsrNormalizationOptions;
}

export interface AsrBackcheckResult extends AsrAnalysisResult {
  readonly engineId: string;
  readonly transcriptionLatencyMs: number;
}

export interface OfflineMockAsrOptions {
  readonly engineId?: string;
  readonly transcriptByUtteranceId?: ReadonlyMap<string, string>;
  readonly transformText?: (text: string, request: AsrTranscriptionRequest) => string;
  readonly latencyMs?: number;
}

export interface SegmentAsrBackcheckItem {
  readonly segmentId: string;
  readonly utteranceSeq: number;
  readonly expectedText: string;
  readonly actualText?: string;
  readonly audioBytes?: Uint8Array;
  readonly contentType?: string;
  readonly languageCode?: string;
}

export interface SegmentAsrBackcheckResult extends AsrBackcheckResult {
  readonly segmentId: string;
  readonly utteranceSeq: number;
  readonly highlighted: boolean;
  readonly exceedsThreshold: boolean;
}

export interface BatchAsrBackcheckResult {
  readonly maxCer: number;
  readonly p95Cer: number;
  readonly totalSegments: number;
  readonly highlightedSegmentIds: readonly string[];
  readonly passed: boolean;
  readonly segments: readonly SegmentAsrBackcheckResult[];
}

export const DEFAULT_E_CER = 0.05;
export const MAX_ASR_CODEPOINTS = 2_000;
export const MAX_ASR_DP_CELLS = 4_000_000;

export class AsrBackcheckValidationError extends Error {
  readonly statusCode = 400 as const;
  readonly errorCode = "INVALID_PAYLOAD" as const;

  constructor(message: string) {
    super(message);
    this.name = "AsrBackcheckValidationError";
  }
}

const DEFAULT_MAX_CER = 0.08;
const UNICODE_PUNCTUATION_RE = /\p{P}+/gu;
const WHITESPACE_RE = /\s+/gu;

function assertWithinCodepointBudget(expectedLen: number, actualLen: number, phase: string): void {
  if (expectedLen > MAX_ASR_CODEPOINTS || actualLen > MAX_ASR_CODEPOINTS) {
    throw new AsrBackcheckValidationError(
      `ASR ${phase} text exceeds MAX_ASR_CODEPOINTS=${MAX_ASR_CODEPOINTS} (expected=${expectedLen}, actual=${actualLen})`,
    );
  }
  if (expectedLen * actualLen > MAX_ASR_DP_CELLS) {
    throw new AsrBackcheckValidationError(
      `ASR alignment matrix exceeds MAX_ASR_DP_CELLS=${MAX_ASR_DP_CELLS}`,
    );
  }
}

interface MutableHunk {
  readonly op: AsrDiffOp;
  expected: string;
  actual: string;
}

export function normalizeAsrText(text: string, options: AsrNormalizationOptions = {}): string {
  let out = options.nfkc !== false ? text.normalize("NFKC") : text;
  if (options.lowercase !== false) {
    out = out.toLowerCase();
  }
  if (options.stripPunctuation !== false) {
    out = out.replace(UNICODE_PUNCTUATION_RE, "");
  }
  if (options.stripWhitespace !== false) {
    out = out.replace(WHITESPACE_RE, "");
  } else {
    out = out.replace(WHITESPACE_RE, " ").trim();
  }
  return out;
}

function buildEditMatrix(
  expectedChars: readonly string[],
  actualChars: readonly string[],
): Int32Array {
  const m = expectedChars.length;
  const n = actualChars.length;
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);

  for (let i = 0; i <= m; i += 1) {
    dp[i * cols] = i;
  }
  for (let j = 0; j <= n; j += 1) {
    dp[j] = j;
  }
  for (let i = 1; i <= m; i += 1) {
    const expCh = expectedChars[i - 1];
    for (let j = 1; j <= n; j += 1) {
      const subCost = expCh === actualChars[j - 1] ? 0 : 1;
      const diag = (dp[(i - 1) * cols + (j - 1)] ?? 0) + subCost;
      const del = (dp[(i - 1) * cols + j] ?? 0) + 1;
      const ins = (dp[i * cols + (j - 1)] ?? 0) + 1;
      dp[i * cols + j] = Math.min(diag, del, ins);
    }
  }
  return dp;
}

interface BacktrackResult {
  readonly op: AsrDiffOp;
  readonly exp: string;
  readonly act: string;
  readonly nextI: number;
  readonly nextJ: number;
}

function readCell(dp: Int32Array, index: number): number {
  return dp[index] ?? 0;
}

function tryDiagonalStep(
  dp: Int32Array,
  cols: number,
  i: number,
  j: number,
  expCh: string,
  actCh: string,
  current: number,
): BacktrackResult | null {
  if (i === 0 || j === 0) {
    return null;
  }
  const diag = readCell(dp, (i - 1) * cols + (j - 1));
  if (expCh === actCh && diag === current) {
    return { op: "equal", exp: expCh, act: actCh, nextI: i - 1, nextJ: j - 1 };
  }
  if (expCh !== actCh && diag + 1 === current) {
    return { op: "substitute", exp: expCh, act: actCh, nextI: i - 1, nextJ: j - 1 };
  }
  return null;
}

function backtrackStep(params: {
  readonly dp: Int32Array;
  readonly cols: number;
  readonly i: number;
  readonly j: number;
  readonly expectedChars: readonly string[];
  readonly actualChars: readonly string[];
}): BacktrackResult {
  const { dp, cols, i, j, expectedChars, actualChars } = params;
  const current = readCell(dp, i * cols + j);
  const expCh = expectedChars[i - 1] ?? "";
  const actCh = actualChars[j - 1] ?? "";

  const diagResult = tryDiagonalStep(dp, cols, i, j, expCh, actCh, current);
  if (diagResult !== null) {
    return diagResult;
  }
  if (i > 0 && readCell(dp, (i - 1) * cols + j) + 1 === current) {
    return { op: "delete", exp: expCh, act: "", nextI: i - 1, nextJ: j };
  }
  return { op: "insert", exp: "", act: actCh, nextI: i, nextJ: j - 1 };
}

function coalesceSteps(
  reversedSteps: readonly { readonly op: AsrDiffOp; readonly exp: string; readonly act: string }[],
): AsrDiffHunk[] {
  const hunks: MutableHunk[] = [];
  for (let idx = reversedSteps.length - 1; idx >= 0; idx -= 1) {
    const step = reversedSteps[idx];
    if (step === undefined) {
      continue;
    }
    const last = hunks[hunks.length - 1];
    if (last !== undefined && last.op === step.op) {
      last.expected += step.exp;
      last.actual += step.act;
    } else {
      hunks.push({ op: step.op, expected: step.exp, actual: step.act });
    }
  }
  return hunks;
}

export function alignCodepointDiff(
  expectedText: string,
  actualText: string,
): {
  readonly editDistance: number;
  readonly expectedChars: number;
  readonly actualChars: number;
  readonly diffHunks: readonly AsrDiffHunk[];
} {
  const expectedChars = Array.from(expectedText);
  const actualChars = Array.from(actualText);
  const m = expectedChars.length;
  const n = actualChars.length;
  assertWithinCodepointBudget(m, n, "normalized");
  const cols = n + 1;
  const dp = buildEditMatrix(expectedChars, actualChars);

  const reversedSteps: Array<{
    readonly op: AsrDiffOp;
    readonly exp: string;
    readonly act: string;
  }> = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    const step = backtrackStep({ dp, cols, i, j, expectedChars, actualChars });
    reversedSteps.push({ op: step.op, exp: step.exp, act: step.act });
    i = step.nextI;
    j = step.nextJ;
  }

  return {
    editDistance: dp[m * cols + n] ?? 0,
    expectedChars: m,
    actualChars: n,
    diffHunks: coalesceSteps(reversedSteps),
  };
}

export function analyzeAsrTranscript(input: AsrAnalysisInput): AsrAnalysisResult {
  const maxCer = input.maxCer ?? DEFAULT_MAX_CER;
  if (!Number.isFinite(maxCer) || maxCer < 0) {
    throw new AsrBackcheckValidationError("maxCer must be a finite non-negative number");
  }
  assertWithinCodepointBudget(
    Array.from(input.expectedText).length,
    Array.from(input.actualText).length,
    "raw",
  );
  const normalizedExpected = normalizeAsrText(input.expectedText, input.normalization);
  const normalizedActual = normalizeAsrText(input.actualText, input.normalization);
  const aligned = alignCodepointDiff(normalizedExpected, normalizedActual);
  const cer =
    aligned.expectedChars === 0 && aligned.actualChars === 0
      ? 0
      : aligned.editDistance / Math.max(1, aligned.expectedChars);

  return {
    normalizedExpected,
    normalizedActual,
    expectedChars: aligned.expectedChars,
    actualChars: aligned.actualChars,
    editDistance: aligned.editDistance,
    cer,
    maxCer,
    passed: cer <= maxCer,
    diffHunks: aligned.diffHunks,
  };
}

function extractSyntheticAudioText(audioBytes: Uint8Array): string | null {
  const decoded = Buffer.from(audioBytes).toString("utf8");
  if (!decoded.startsWith("synthetic:")) {
    return null;
  }
  const firstColon = decoded.indexOf(":");
  const secondColon = decoded.indexOf(":", firstColon + 1);
  if (secondColon < 0) {
    return null;
  }
  return decoded.slice(secondColon + 1);
}

export function createOfflineMockAsrTranscriber(
  options: OfflineMockAsrOptions = {},
): AsrTranscriberPort {
  const engineId = options.engineId ?? "offline-mock-asr-v1";
  const latencyMs = options.latencyMs ?? 1;

  return {
    engineId,
    async transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
      const mapped = options.transcriptByUtteranceId?.get(request.utteranceId);
      const baseText =
        mapped ?? extractSyntheticAudioText(request.audioBytes) ?? request.expectedTextHint ?? "";
      const transcriptText = options.transformText
        ? options.transformText(baseText, request)
        : baseText;
      return {
        transcriptText,
        engineId,
        confidence: 0.99,
        latencyMs,
      };
    },
  };
}

export async function runAsrBackcheck(input: AsrBackcheckInput): Promise<AsrBackcheckResult> {
  if (input.actualText !== undefined) {
    const analysis = analyzeAsrTranscript({
      expectedText: input.expectedText,
      actualText: input.actualText,
      ...(input.maxCer !== undefined ? { maxCer: input.maxCer } : {}),
      ...(input.normalization !== undefined ? { normalization: input.normalization } : {}),
    });
    return {
      ...analysis,
      engineId: "direct-transcript",
      transcriptionLatencyMs: 0,
    };
  }

  const transcriber = input.transcriber ?? createOfflineMockAsrTranscriber();
  const transcription = await transcriber.transcribe({
    utteranceId: input.utteranceId ?? "utt_asr_backcheck",
    audioBytes: input.audioBytes ?? new Uint8Array(),
    contentType: input.contentType ?? "audio/mp4",
    languageCode: input.languageCode ?? "zh-CN",
    expectedTextHint: input.expectedText,
  });

  const analysis = analyzeAsrTranscript({
    expectedText: input.expectedText,
    actualText: transcription.transcriptText,
    ...(input.maxCer !== undefined ? { maxCer: input.maxCer } : {}),
    ...(input.normalization !== undefined ? { normalization: input.normalization } : {}),
  });

  return {
    ...analysis,
    engineId: transcription.engineId,
    transcriptionLatencyMs: transcription.latencyMs,
  };
}

function computeP95Value(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[idx] ?? 0;
}

async function runSingleSegmentBackcheck(params: {
  readonly seg: SegmentAsrBackcheckItem;
  readonly maxCer: number;
  readonly transcriber?: AsrTranscriberPort;
  readonly normalization?: AsrNormalizationOptions;
}): Promise<SegmentAsrBackcheckResult> {
  const { seg, maxCer } = params;
  const res = await runAsrBackcheck({
    utteranceId: seg.segmentId,
    expectedText: seg.expectedText,
    ...(seg.actualText !== undefined ? { actualText: seg.actualText } : {}),
    ...(seg.audioBytes !== undefined ? { audioBytes: seg.audioBytes } : {}),
    ...(seg.contentType !== undefined ? { contentType: seg.contentType } : {}),
    ...(seg.languageCode !== undefined ? { languageCode: seg.languageCode } : {}),
    ...(params.transcriber !== undefined ? { transcriber: params.transcriber } : {}),
    ...(params.normalization !== undefined ? { normalization: params.normalization } : {}),
    maxCer,
  });
  const exceeds = res.cer > maxCer;
  return {
    ...res,
    segmentId: seg.segmentId,
    utteranceSeq: seg.utteranceSeq,
    highlighted: exceeds,
    exceedsThreshold: exceeds,
  };
}

export async function runPerSegmentAsrBackcheck(params: {
  readonly segments: readonly SegmentAsrBackcheckItem[];
  readonly maxCer?: number;
  readonly transcriber?: AsrTranscriberPort;
  readonly normalization?: AsrNormalizationOptions;
}): Promise<BatchAsrBackcheckResult> {
  const maxCer = params.maxCer ?? DEFAULT_E_CER;
  if (!Number.isFinite(maxCer) || maxCer < 0) {
    throw new AsrBackcheckValidationError("maxCer must be a finite non-negative number");
  }
  const results: SegmentAsrBackcheckResult[] = [];
  for (const seg of params.segments) {
    results.push(
      await runSingleSegmentBackcheck({
        seg,
        maxCer,
        ...(params.transcriber !== undefined ? { transcriber: params.transcriber } : {}),
        ...(params.normalization !== undefined ? { normalization: params.normalization } : {}),
      }),
    );
  }

  const p95Cer = computeP95Value(results.map((r) => r.cer));
  const highlightedSegmentIds = results.filter((r) => r.highlighted).map((r) => r.segmentId);

  return {
    maxCer,
    p95Cer,
    totalSegments: results.length,
    highlightedSegmentIds,
    passed: p95Cer <= maxCer && highlightedSegmentIds.length === 0,
    segments: results,
  };
}
