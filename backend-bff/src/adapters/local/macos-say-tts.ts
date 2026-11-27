import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { synthesizeDeterministicPcmWav, synthesizeSilentPcmWav } from "../../domain/audio-format";
import { bytesToHex, sha256BytesSync } from "../../domain/sha256";
import { sanitizeTtsInputText } from "../../domain/tts-sanitizer";
import type { TtsProviderPort, TtsSynthesisChunk } from "../../ports";

const execFileAsync = promisify(execFile);

export interface MacOsVoicePresetOption {
  readonly voice_id: string;
  readonly label: string;
  readonly lang: string;
}

export interface MacOsNativeTtsStatus {
  readonly available: boolean;
  readonly ffmpeg_available: boolean;
  readonly total_voices: number;
  readonly featured_voices: readonly MacOsVoicePresetOption[];
}

interface ParsedMacOsVoice {
  readonly name: string;
  readonly prefix: string;
  readonly bcp47: string;
  readonly isNovelty: boolean;
}

const NOVELTY_PREFIXES = new Set([
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Good News",
  "Jester",
  "Organ",
  "Superstar",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
]);

const PREFERRED_LANG_ORDER = ["zh-CN", "en-US", "en-GB", "ja-JP", "ko-KR", "de-DE", "fr-FR"];

const EMOTION_SPEECH_RATE_WPM: Readonly<Record<string, number>> = {
  NEUTRAL: 184,
  EMPHATIC: 192,
  SARCASTIC: 176,
  LAUGHING: 196,
  DOUBTFUL: 174,
  SOLEMN: 166,
  EXCITED: 198,
  WHISPER: 164,
};

let cachedProbeResult: {
  readonly status: MacOsNativeTtsStatus;
  readonly voices: readonly ParsedMacOsVoice[];
} | null = null;

function parseSayVoicesOutput(stdoutText: string): ParsedMacOsVoice[] {
  const seen = new Set<string>();
  const voices: ParsedMacOsVoice[] = [];
  for (const rawLine of stdoutText.split("\n")) {
    const match = rawLine.match(/^(.*?)\s+([a-zA-Z]{2,3}_[a-zA-Z0-9_]+)\s+#\s*(.*)$/);
    const rawName = match?.[1]?.trim();
    const rawLocale = match?.[2]?.trim();
    if (!rawName || !rawLocale || seen.has(rawName)) {
      continue;
    }
    seen.add(rawName);
    const prefix = rawName.split(" (")[0]?.trim() ?? rawName;
    voices.push({
      name: rawName,
      prefix,
      bcp47: rawLocale.replace("_", "-"),
      isNovelty: NOVELTY_PREFIXES.has(prefix),
    });
  }
  return voices;
}

function selectFeaturedVoices(voices: readonly ParsedMacOsVoice[]): MacOsVoicePresetOption[] {
  const candidates = voices.filter((v) => !v.isNovelty && PREFERRED_LANG_ORDER.includes(v.bcp47));
  candidates.sort((a, b) => {
    const langDiff = PREFERRED_LANG_ORDER.indexOf(a.bcp47) - PREFERRED_LANG_ORDER.indexOf(b.bcp47);
    return langDiff !== 0 ? langDiff : a.name.localeCompare(b.name);
  });
  return candidates.slice(0, 36).map((v) => ({
    voice_id: v.name,
    label: `${v.name} (${v.bcp47})`,
    lang: v.bcp47,
  }));
}

async function probeMacOsToolsOnce(): Promise<{
  readonly status: MacOsNativeTtsStatus;
  readonly voices: readonly ParsedMacOsVoice[];
}> {
  if (cachedProbeResult) {
    return cachedProbeResult;
  }
  if (process.platform !== "darwin") {
    cachedProbeResult = {
      status: { available: false, ffmpeg_available: false, total_voices: 0, featured_voices: [] },
      voices: [],
    };
    return cachedProbeResult;
  }

  let voices: ParsedMacOsVoice[] = [];
  let ffmpegOk = false;
  try {
    const sayOut = await execFileAsync("say", ["-v", "?"], { timeout: 8_000 });
    voices = parseSayVoicesOutput(sayOut.stdout);
  } catch {
    voices = [];
  }
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 5_000 });
    ffmpegOk = true;
  } catch {
    ffmpegOk = false;
  }

  cachedProbeResult = {
    status: {
      available: voices.length > 0 && ffmpegOk,
      ffmpeg_available: ffmpegOk,
      total_voices: voices.length,
      featured_voices: selectFeaturedVoices(voices),
    },
    voices,
  };
  return cachedProbeResult;
}

export async function inspectMacOsNativeTts(): Promise<MacOsNativeTtsStatus> {
  const probed = await probeMacOsToolsOnce();
  return probed.status;
}

function pickVoiceForSlotAndLang(
  voices: readonly ParsedMacOsVoice[],
  targetLang: string,
  voiceSlot: string,
): string {
  const langPrefix = (targetLang.split("-")[0] ?? "zh").toLowerCase();
  const exactPool = voices.filter(
    (v) => !v.isNovelty && v.bcp47.toLowerCase() === targetLang.toLowerCase(),
  );
  const broadPool =
    exactPool.length > 0
      ? exactPool
      : voices.filter((v) => !v.isNovelty && v.bcp47.toLowerCase().startsWith(langPrefix));
  const pool = broadPool.length > 0 ? broadPool : voices.filter((v) => !v.isNovelty);
  if (pool.length === 0) {
    return "Tingting";
  }
  const slotOrder = [
    "HOST_PRIMARY",
    "OP_DEDICATED",
    "NETIZEN_SLOT_0",
    "NETIZEN_SLOT_1",
    "NETIZEN_SLOT_2",
    "NETIZEN_SLOT_3",
  ];
  const idx = Math.max(0, slotOrder.indexOf(voiceSlot));
  return pool[idx % pool.length]?.name ?? "Tingting";
}

function readChunkTag4(wavBytes: Uint8Array, offsetBytes: number): string {
  return String.fromCharCode(
    wavBytes[offsetBytes] ?? 0,
    wavBytes[offsetBytes + 1] ?? 0,
    wavBytes[offsetBytes + 2] ?? 0,
    wavBytes[offsetBytes + 3] ?? 0,
  );
}

function scanWavByteRateAndDataBytes(
  wavBytes: Uint8Array,
  view: DataView,
): { readonly byteRate: number; readonly dataBytes: number } {
  let offsetBytes = 12;
  let byteRate = 0;
  while (offsetBytes + 8 <= wavBytes.byteLength) {
    const tag = readChunkTag4(wavBytes, offsetBytes);
    const chunkBytes = view.getUint32(offsetBytes + 4, true);
    const remainingBytes = Math.max(0, wavBytes.byteLength - (offsetBytes + 8));
    if (tag === "fmt " && offsetBytes + 20 <= wavBytes.byteLength) {
      byteRate = view.getUint32(offsetBytes + 16, true);
    } else if (tag === "data") {
      const resolvedDataBytes =
        chunkBytes === 0 || chunkBytes === 0xffffffff || chunkBytes > remainingBytes
          ? remainingBytes
          : chunkBytes;
      return { byteRate, dataBytes: resolvedDataBytes };
    }
    if (chunkBytes > remainingBytes) {
      break;
    }
    offsetBytes += 8 + chunkBytes + (chunkBytes % 2);
  }
  return { byteRate, dataBytes: 0 };
}

function parsePcmWavDurationMs(wavBytes: Uint8Array): number {
  if (wavBytes.byteLength < 44) {
    return 1000;
  }
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  const { byteRate, dataBytes } = scanWavByteRateAndDataBytes(wavBytes, view);
  if (byteRate <= 0 || dataBytes <= 0) {
    return 1000;
  }
  return Math.max(150, Math.round((dataBytes / byteRate) * 1000));
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore temp file cleanup error
  }
}

export class MacOsSayTtsAdapter implements TtsProviderPort {
  public readonly providerName: string;
  public lastVoiceUsed = "macos-default";
  private readonly explicitVoiceOverride: string | null;

  constructor(options: { readonly name?: string; readonly voiceOverride?: string } = {}) {
    this.providerName = options.name ?? "macos-native-say";
    this.explicitVoiceOverride = options.voiceOverride?.trim() || null;
  }

  public async resolveVoiceName(
    targetLang: string,
    voiceSlot: string,
    explicitVoiceId?: string,
  ): Promise<string> {
    const explicitVoice = explicitVoiceId?.trim() || this.explicitVoiceOverride;
    if (explicitVoice) {
      return explicitVoice;
    }
    const probed = await probeMacOsToolsOnce();
    return pickVoiceForSlotAndLang(probed.voices, targetLang, voiceSlot);
  }

  public async resolveVoiceId(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): Promise<string> {
    return this.resolveVoiceName(params.targetLang, params.voiceSlot);
  }

  public async synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly explicitVoiceId?: string;
    readonly signal?: AbortSignal;
  }): Promise<TtsSynthesisChunk> {
    if (params.signal?.aborted) {
      throw new Error("macOS native TTS aborted");
    }
    const probed = await probeMacOsToolsOnce();
    const cleanText = sanitizeTtsInputText(params.text);
    const chosenVoice = await this.resolveVoiceName(
      params.targetLang,
      params.voiceSlot,
      params.explicitVoiceId,
    );
    this.lastVoiceUsed = chosenVoice;

    if (cleanText.length === 0) {
      const silentBytes = synthesizeSilentPcmWav({ durationMs: 300 });
      return {
        audioBytes: silentBytes,
        durationMs: 300,
        audioSha256: bytesToHex(sha256BytesSync(silentBytes)),
      };
    }

    if (!probed.status.available) {
      const durationMs = Math.min(45_000, Math.max(800, cleanText.length * 125));
      const wavBytes = synthesizeDeterministicPcmWav({
        seedText: `${chosenVoice}|${params.emotion}|${cleanText}`,
        durationMs,
      });
      return {
        audioBytes: wavBytes,
        durationMs,
        audioSha256: bytesToHex(sha256BytesSync(wavBytes)),
      };
    }

    const rateWpm = EMOTION_SPEECH_RATE_WPM[params.emotion] ?? 184;
    const nonceHex = crypto.randomBytes(6).toString("hex");
    const tmpDir = os.tmpdir();
    const aiffPath = path.join(tmpDir, `pcr_say_${params.ephemeralTaskId}_${nonceHex}.aiff`);
    const wavPath = path.join(tmpDir, `pcr_say_${params.ephemeralTaskId}_${nonceHex}.wav`);

    try {
      await execFileAsync(
        "say",
        ["-v", chosenVoice, "-r", String(rateWpm), "-o", aiffPath, cleanText],
        { timeout: 25_000, signal: params.signal },
      );
      await execFileAsync(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          aiffPath,
          "-af",
          "loudnorm=I=-16:TP=-1.0:LRA=11",
          "-ar",
          "24000",
          "-ac",
          "1",
          wavPath,
        ],
        { timeout: 25_000, signal: params.signal },
      );

      const audioBytes = new Uint8Array(fs.readFileSync(wavPath));
      return {
        audioBytes,
        durationMs: parsePcmWavDurationMs(audioBytes),
        audioSha256: bytesToHex(sha256BytesSync(audioBytes)),
      };
    } finally {
      safeUnlink(aiffPath);
      safeUnlink(wavPath);
    }
  }
}

export class DeterministicWavTtsProvider implements TtsProviderPort {
  public readonly providerName: string;

  constructor(name = "deterministic-wav-fallback") {
    this.providerName = name;
  }

  public resolveVoiceId(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): string {
    return `pcm_${params.voiceSlot.toLowerCase()}`;
  }

  public async synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly signal?: AbortSignal;
  }): Promise<TtsSynthesisChunk> {
    if (params.signal?.aborted) {
      throw new Error("TTS synthesis aborted");
    }
    const cleanText = sanitizeTtsInputText(params.text);
    if (cleanText.length === 0) {
      const silentBytes = synthesizeSilentPcmWav({ durationMs: 300 });
      return {
        audioBytes: silentBytes,
        durationMs: 300,
        audioSha256: bytesToHex(sha256BytesSync(silentBytes)),
      };
    }
    const durationMs = Math.min(45_000, Math.max(800, cleanText.length * 120));
    const audioBytes = synthesizeDeterministicPcmWav({
      seedText: `${this.providerName}|${params.targetLang}|${params.voiceSlot}|${params.emotion}|${cleanText}`,
      durationMs,
    });
    return {
      audioBytes,
      durationMs,
      audioSha256: bytesToHex(sha256BytesSync(audioBytes)),
    };
  }
}
