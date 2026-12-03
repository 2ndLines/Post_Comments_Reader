import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  UtteranceSynthesizeInput,
  UtteranceSynthesizeOutput,
  UtteranceSynthesizerPort,
} from "../stream-coordinator/index.ts";
import { parseWavDurationMs } from "../tts-substrate/index.ts";
import { isProductionEnv } from "./types.ts";

export type LocalTtsMode = "say" | "tone";

export interface LocalDevTtsSynthesizerOptions {
  readonly mode?: LocalTtsMode;
  readonly env?: NodeJS.ProcessEnv;
  readonly sayBinaryPath?: string;
  readonly sayTimeoutMs?: number;
}

const DEFAULT_SAY_BINARY = "/usr/bin/say";
const DEFAULT_SAY_TIMEOUT_MS = 10_000;
const LOCAL_SAMPLE_RATE_HZ = 24_000;
const LOCAL_BITS_PER_SAMPLE = 16;
const LOCAL_CHANNELS = 1;
const LOCAL_BYTES_PER_SAMPLE = LOCAL_BITS_PER_SAMPLE / 8;
const LOCAL_BYTE_RATE = LOCAL_SAMPLE_RATE_HZ * LOCAL_CHANNELS * LOCAL_BYTES_PER_SAMPLE;
const LOCAL_AUDIO_CODEC_PROFILE = "pcm_s16le_24k_mono";
const MIN_TONE_DURATION_MS = 400;
const MAX_TONE_DURATION_MS = 2_500;
const MS_PER_CHAR_ESTIMATE = 45;

export function resolveLocalTtsMode(
  explicitMode: LocalTtsMode | undefined,
  env: NodeJS.ProcessEnv = process.env,
  sayBinaryPath = DEFAULT_SAY_BINARY,
): LocalTtsMode {
  if (explicitMode !== undefined) {
    return explicitMode;
  }
  const envMode = env.PCR_LOCAL_TTS_MODE?.trim().toLowerCase();
  if (envMode === "tone" || envMode === "say") {
    return envMode;
  }
  return fs.existsSync(sayBinaryPath) ? "say" : "tone";
}

function resolveToneDurationMs(text: string): number {
  const chars = Array.from(text.trim()).length;
  const rawMs = chars * MS_PER_CHAR_ESTIMATE;
  return Math.min(MAX_TONE_DURATION_MS, Math.max(MIN_TONE_DURATION_MS, rawMs));
}

export function buildToneWavBuffer(text: string): {
  readonly buffer: Uint8Array;
  readonly durationMs: number;
} {
  const durationMs = resolveToneDurationMs(text);
  const sampleCount = Math.max(1, Math.round((durationMs * LOCAL_SAMPLE_RATE_HZ) / 1000));
  const dataBytes = sampleCount * LOCAL_BYTES_PER_SAMPLE;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(LOCAL_CHANNELS, 22);
  buf.writeUInt32LE(LOCAL_SAMPLE_RATE_HZ, 24);
  buf.writeUInt32LE(LOCAL_BYTE_RATE, 28);
  buf.writeUInt16LE(LOCAL_CHANNELS * LOCAL_BYTES_PER_SAMPLE, 32);
  buf.writeUInt16LE(LOCAL_BITS_PER_SAMPLE, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  const fadeSamples = Math.min(
    Math.floor(LOCAL_SAMPLE_RATE_HZ * 0.025),
    Math.floor(sampleCount / 4),
  );
  for (let idx = 0; idx < sampleCount; idx += 1) {
    const tSec = idx / LOCAL_SAMPLE_RATE_HZ;
    const envelope =
      idx < fadeSamples
        ? idx / Math.max(1, fadeSamples)
        : idx > sampleCount - fadeSamples
          ? (sampleCount - idx) / Math.max(1, fadeSamples)
          : 1;
    const carrier =
      0.65 * Math.sin(2 * Math.PI * 261.63 * tSec) + 0.35 * Math.sin(2 * Math.PI * 392.0 * tSec);
    const sample = Math.round(carrier * envelope * 0.14 * 32_767);
    buf.writeInt16LE(Math.max(-32_768, Math.min(32_767, sample)), 44 + idx * 2);
  }

  return { buffer: new Uint8Array(buf), durationMs };
}

function composeSaySignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { readonly timeoutSignal: AbortSignal; readonly combinedSignal: AbortSignal } {
  const boundedTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.trunc(timeoutMs)) : 1;
  const timeoutSignal = AbortSignal.timeout(boundedTimeoutMs);
  const combinedSignal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : timeoutSignal;
  return { timeoutSignal, combinedSignal };
}

function isCallerSayAbort(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  combinedSignal: AbortSignal,
): boolean {
  return Boolean(
    callerSignal?.aborted &&
      (!timeoutSignal.aborted || combinedSignal.reason === callerSignal.reason),
  );
}

function runSayProcess(params: {
  readonly binaryPath: string;
  readonly outPath: string;
  readonly text: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}): Promise<boolean> {
  if (params.signal?.aborted) {
    throw new Error("LOCAL_TTS_ABORTED");
  }
  const { timeoutSignal, combinedSignal } = composeSaySignal(params.timeoutMs, params.signal);
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const child = spawn(
      params.binaryPath,
      ["-o", params.outPath, `--data-format=LEI16@${LOCAL_SAMPLE_RATE_HZ}`, "--", params.text],
      { stdio: "ignore" },
    );

    const finishOk = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      combinedSignal.removeEventListener("abort", onAbort);
      resolve(ok);
    };

    const finishErr = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      combinedSignal.removeEventListener("abort", onAbort);
      reject(err);
    };

    const onAbort = (): void => {
      child.kill("SIGKILL");
      if (isCallerSayAbort(params.signal, timeoutSignal, combinedSignal)) {
        finishErr(new Error("LOCAL_TTS_ABORTED"));
        return;
      }
      finishOk(false);
    };

    combinedSignal.addEventListener("abort", onAbort, { once: true });
    child.once("error", () => finishOk(false));
    child.once("exit", (code) => {
      if (params.signal?.aborted) {
        finishErr(new Error("LOCAL_TTS_ABORTED"));
        return;
      }
      finishOk(code === 0);
    });
  });
}

export class LocalDevTtsSynthesizer implements UtteranceSynthesizerPort {
  readonly #mode: LocalTtsMode;
  readonly #sayBinaryPath: string;
  readonly #sayTimeoutMs: number;

  constructor(options: LocalDevTtsSynthesizerOptions = {}) {
    const env = options.env ?? process.env;
    if (isProductionEnv(env)) {
      throw new Error("LOCAL_DEV_TTS_FORBIDDEN_IN_PRODUCTION");
    }
    this.#sayBinaryPath = options.sayBinaryPath ?? DEFAULT_SAY_BINARY;
    this.#sayTimeoutMs = Math.max(500, options.sayTimeoutMs ?? DEFAULT_SAY_TIMEOUT_MS);
    this.#mode = resolveLocalTtsMode(options.mode, env, this.#sayBinaryPath);
  }

  get mode(): LocalTtsMode {
    return this.#mode;
  }

  async synthesize(input: UtteranceSynthesizeInput): Promise<UtteranceSynthesizeOutput> {
    if (input.signal?.aborted) {
      throw new Error("LOCAL_TTS_ABORTED");
    }
    const sayBytes =
      this.#mode === "say"
        ? await this.#trySynthesizeWithSay(input.sanitizedText, input.signal)
        : null;
    const toneResult = sayBytes === null ? buildToneWavBuffer(input.sanitizedText) : null;
    const audioBuffer = sayBytes ?? toneResult?.buffer ?? new Uint8Array();
    const audioDurationMs =
      sayBytes !== null
        ? (parseWavDurationMs(sayBytes) ?? resolveToneDurationMs(input.sanitizedText))
        : (toneResult?.durationMs ?? MIN_TONE_DURATION_MS);
    const audioSha256 = crypto.createHash("sha256").update(audioBuffer).digest("hex");

    return {
      audioBuffer,
      audioBytes: audioBuffer.byteLength,
      audioDurationMs: Math.max(1, audioDurationMs),
      audioSha256,
      audioCodecProfile: LOCAL_AUDIO_CODEC_PROFILE,
      contentType: "audio/wav",
      providerId: input.providerId,
      modelId: input.modelId,
      resolvedVoiceId: input.resolvedVoiceId,
      billedChars: input.billedChars,
      billedTokens: 0,
      failoverFrom: null,
      failoverFromModelId: null,
    };
  }

  async #trySynthesizeWithSay(text: string, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (!fs.existsSync(this.#sayBinaryPath)) {
      return null;
    }
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pcr_local_say_"));
    const outPath = path.join(tmpDir, "speech.wav");
    try {
      const ok = await runSayProcess({
        binaryPath: this.#sayBinaryPath,
        outPath,
        text: text.trim().length > 0 ? text : " ",
        timeoutMs: this.#sayTimeoutMs,
        signal,
      });
      if (!ok || !fs.existsSync(outPath)) {
        return null;
      }
      const bytes = new Uint8Array(await fs.promises.readFile(outPath));
      return bytes.byteLength >= 44 ? bytes : null;
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  }
}
