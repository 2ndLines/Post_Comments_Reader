import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type { RegionCode } from "@pcr/contracts";
import {
  isWavBytes,
  normalizeStreamingWavHeader,
  prepareTtsSynthesisInput,
  type TtsSynthesisUnitInput,
} from "./sanitizer.ts";
import { buildPostLimiterFilterGraph, buildWatermarkSpec } from "./watermark.ts";

export interface AudioPostProcessOptions {
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
  readonly regionCode: RegionCode;
  readonly contentId: string;
  readonly sampleRateHz?: number;
  readonly audioBitrate?: string;
  readonly unitForTextHash?: TtsSynthesisUnitInput;
  readonly signal?: AbortSignal;
  readonly ffmpegTimeoutMs?: number;
}

export interface ProcessedAudioSegment {
  readonly audioBuffer: Uint8Array;
  readonly audioBytes: number;
  readonly audioDurationMs: number;
  readonly audioSha256: string;
  readonly audioCodecProfile: string;
  readonly contentType: "audio/mp4";
  readonly watermarkTag: string;
  readonly watermarkProfile: string;
  readonly serverTextSha256?: string;
}

export interface AudioLoudnessReport {
  readonly integratedLufs: number;
  readonly truePeakDbtp: number;
}

export interface AudioProbeInfo {
  readonly durationMs: number;
  readonly codecName: string;
  readonly channels: number;
  readonly sampleRateHz: number;
  readonly commentTag: string;
  readonly descriptionTag: string;
  readonly rawTags: Readonly<Record<string, string>>;
}

export interface AudioPostProcessorOptions {
  readonly ffmpegBinary?: string;
  readonly ffprobeBinary?: string;
}

interface ProcessExecResult {
  readonly stdout: string;
  readonly stderr: string;
}

const DEFAULT_SAMPLE_RATE_HZ = 24_000;
const DEFAULT_AUDIO_BITRATE = "64k";
const DEFAULT_FFMPEG_TIMEOUT_MS = 15_000;

async function readInputToBytes(input: Uint8Array | Readable): Promise<Uint8Array> {
  if (input instanceof Uint8Array) {
    return input;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function composeProcessSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): {
  readonly boundedTimeoutMs: number;
  readonly timeoutSignal: AbortSignal;
  readonly combinedSignal: AbortSignal;
} {
  const boundedTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.trunc(timeoutMs)) : 1;
  const timeoutSignal = AbortSignal.timeout(boundedTimeoutMs);
  const combinedSignal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;
  return { boundedTimeoutMs, timeoutSignal, combinedSignal };
}

function buildProcessAbortError(
  binary: string,
  boundedTimeoutMs: number,
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  combinedSignal: AbortSignal,
): Error {
  const isCallerAbort =
    callerSignal?.aborted &&
    (!timeoutSignal.aborted || combinedSignal.reason === callerSignal.reason);
  if (isCallerAbort) {
    return new Error("AUDIO_POSTPROC_ABORTED");
  }
  return new Error(`${binary.toUpperCase()}_TIMEOUT_${boundedTimeoutMs}MS`);
}

function spawnBinary(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProcessExecResult> {
  if (signal?.aborted) {
    return Promise.reject(new Error("AUDIO_POSTPROC_ABORTED"));
  }

  const { boundedTimeoutMs, timeoutSignal, combinedSignal } = composeProcessSignal(
    timeoutMs,
    signal,
  );

  return new Promise<ProcessExecResult>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const failWith = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      combinedSignal.removeEventListener("abort", onAbort);
      reject(error);
    };

    const onAbort = (): void => {
      child.kill("SIGKILL");
      failWith(
        buildProcessAbortError(binary, boundedTimeoutMs, signal, timeoutSignal, combinedSignal),
      );
    };

    combinedSignal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => failWith(err));
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      combinedSignal.removeEventListener("abort", onAbort);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        reject(new Error(`${binary}_EXIT_${String(code)}: ${stderr.slice(-400)}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function parseProbeJson(rawStdout: string): AudioProbeInfo {
  const parsed = JSON.parse(rawStdout) as {
    readonly format?: {
      readonly duration?: string;
      readonly tags?: Record<string, string>;
    };
    readonly streams?: readonly {
      readonly codec_name?: string;
      readonly channels?: number;
      readonly sample_rate?: string;
    }[];
  };
  const durationSec = Number.parseFloat(parsed.format?.duration ?? "0");
  const stream = parsed.streams?.[0];
  const tags = parsed.format?.tags ?? {};
  return {
    durationMs: Math.max(1, Math.round(durationSec * 1000)),
    codecName: stream?.codec_name ?? "unknown",
    channels: stream?.channels ?? 0,
    sampleRateHz: Number.parseInt(stream?.sample_rate ?? "0", 10),
    commentTag: tags.comment ?? tags.COMMENT ?? "",
    descriptionTag: tags.description ?? tags.DESCRIPTION ?? "",
    rawTags: { ...tags },
  };
}

export async function readAudioProbeInfo(
  audioBytes: Uint8Array,
  options?: {
    readonly ffprobeBinary?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  },
): Promise<AudioProbeInfo> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-probe-"));
  const filePath = path.join(tmpDir, "segment.m4a");
  try {
    await fs.writeFile(filePath, audioBytes);
    const { stdout } = await spawnBinary(
      options?.ffprobeBinary ?? "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "format=duration:format_tags:stream=codec_name,channels,sample_rate",
        "-of",
        "json",
        filePath,
      ],
      options?.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS,
      options?.signal,
    );
    return parseProbeJson(stdout);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

function parseEbur128Summary(stderrText: string): AudioLoudnessReport {
  const summaryIdx = stderrText.lastIndexOf("Summary:");
  const section = summaryIdx >= 0 ? stderrText.slice(summaryIdx) : stderrText;
  const integratedMatch = /I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/.exec(section);
  const peakMatch = /Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS/.exec(section);
  if (!integratedMatch || !peakMatch) {
    throw new Error(`EBUR128_PARSE_FAILED: ${section.slice(-300)}`);
  }
  const integratedLufs = Number.parseFloat(integratedMatch[1] ?? "NaN");
  const truePeakDbtp = Number.parseFloat(peakMatch[1] ?? "NaN");
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(truePeakDbtp)) {
    throw new Error("EBUR128_NON_FINITE_METRICS");
  }
  return { integratedLufs, truePeakDbtp };
}

export async function measureAudioLoudness(
  m4aBytes: Uint8Array,
  options?: {
    readonly ffmpegBinary?: string;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  },
): Promise<AudioLoudnessReport> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-ebur128-"));
  const filePath = path.join(tmpDir, "measure.m4a");
  try {
    await fs.writeFile(filePath, m4aBytes);
    const { stderr } = await spawnBinary(
      options?.ffmpegBinary ?? "ffmpeg",
      ["-hide_banner", "-i", filePath, "-af", "ebur128=peak=true", "-f", "null", "-"],
      options?.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS,
      options?.signal,
    );
    return parseEbur128Summary(stderr);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export class AudioPostProcessor {
  readonly #ffmpegBinary: string;
  readonly #ffprobeBinary: string;

  constructor(options: AudioPostProcessorOptions = {}) {
    this.#ffmpegBinary = options.ffmpegBinary ?? "ffmpeg";
    this.#ffprobeBinary = options.ffprobeBinary ?? "ffprobe";
  }

  async processSegment(
    input: Uint8Array | Readable,
    opts: AudioPostProcessOptions,
  ): Promise<ProcessedAudioSegment> {
    if (opts.signal?.aborted) {
      throw new Error("AUDIO_POSTPROC_ABORTED");
    }

    const rawBytes = await readInputToBytes(input);
    const preparedInputBytes = isWavBytes(rawBytes)
      ? normalizeStreamingWavHeader(rawBytes)
      : rawBytes;
    const sampleRateHz = opts.sampleRateHz ?? DEFAULT_SAMPLE_RATE_HZ;
    const audioBitrate = opts.audioBitrate ?? DEFAULT_AUDIO_BITRATE;
    const timeoutMs = opts.ffmpegTimeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
    const watermark = buildWatermarkSpec(opts.regionCode, opts.contentId);
    const filterGraph = buildPostLimiterFilterGraph({
      gainDb: opts.gainDb,
      peakLimitDbtp: opts.peakLimitDbtp,
      sampleRateHz,
      watermark,
    });

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pcr-postproc-"));
    const inputExt = isWavBytes(preparedInputBytes) ? ".wav" : ".audio";
    const inputPath = path.join(tmpDir, `in${inputExt}`);
    const outputPath = path.join(tmpDir, "out.m4a");

    try {
      await fs.writeFile(inputPath, preparedInputBytes);
      await spawnBinary(
        this.#ffmpegBinary,
        [
          "-y",
          "-hide_banner",
          "-i",
          inputPath,
          "-filter_complex",
          filterGraph,
          "-map",
          "[out]",
          "-ac",
          "1",
          "-ar",
          String(sampleRateHz),
          "-c:a",
          "aac",
          "-b:a",
          audioBitrate,
          "-movflags",
          "+faststart",
          "-map_metadata",
          "-1",
          "-metadata",
          `comment=${watermark.metadataCommentTag}`,
          "-metadata",
          `description=${watermark.metadataDescriptionTag}`,
          outputPath,
        ],
        timeoutMs,
        opts.signal,
      );

      const outputBytes = new Uint8Array(await fs.readFile(outputPath));
      const probe = await readAudioProbeInfo(outputBytes, {
        ffprobeBinary: this.#ffprobeBinary,
        timeoutMs,
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      });
      const audioSha256 = crypto.createHash("sha256").update(outputBytes).digest("hex");
      const recomputedTextHash =
        opts.unitForTextHash !== undefined
          ? prepareTtsSynthesisInput(opts.unitForTextHash).serverTextSha256
          : undefined;

      return {
        audioBuffer: outputBytes,
        audioBytes: outputBytes.byteLength,
        audioDurationMs: probe.durationMs,
        audioSha256,
        audioCodecProfile: `aac_lc_${Math.round(sampleRateHz / 1000)}k_mono_${audioBitrate}`,
        contentType: "audio/mp4",
        watermarkTag: watermark.metadataCommentTag,
        watermarkProfile: watermark.regionWatermarkProfile,
        ...(recomputedTextHash !== undefined ? { serverTextSha256: recomputedTextHash } : {}),
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }
}
