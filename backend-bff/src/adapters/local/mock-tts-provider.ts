import { sha256HexSync } from "../../domain/sha256";
import type { TtsProviderPort, TtsSynthesisChunk } from "../../ports";

export interface MockTtsProviderOptions {
  readonly name?: string;
  readonly latencyMs?: number;
  readonly fixedDurationMs?: number;
  readonly failWith5xx?: boolean;
  readonly voiceMap?: Readonly<Record<string, string>>;
  readonly onCalled?: (params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
  }) => void;
}

const encoder = new TextEncoder();

export class MockTtsProvider implements TtsProviderPort {
  public readonly providerName: string;
  public callCount = 0;

  private readonly latencyMs: number;
  private readonly fixedDurationMs: number | undefined;
  private readonly failWith5xx: boolean;
  private readonly voiceMap: Readonly<Record<string, string>> | undefined;
  private readonly onCalled: MockTtsProviderOptions["onCalled"];

  constructor(options: MockTtsProviderOptions = {}) {
    this.providerName = options.name ?? "mock-tts-provider";
    this.latencyMs = options.latencyMs ?? 2;
    this.fixedDurationMs = options.fixedDurationMs;
    this.failWith5xx = options.failWith5xx ?? false;
    this.voiceMap = options.voiceMap;
    this.onCalled = options.onCalled;
  }

  public resolveVoiceId(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): string {
    const langScoped = this.voiceMap?.[`${params.targetLang}:${params.voiceSlot}`]?.trim();
    if (langScoped) {
      return langScoped;
    }
    const slotScoped = this.voiceMap?.[params.voiceSlot]?.trim();
    if (slotScoped) {
      return slotScoped;
    }
    return params.voiceSlot;
  }

  public async synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly signal?: AbortSignal;
  }): Promise<TtsSynthesisChunk> {
    this.callCount += 1;
    this.onCalled?.({
      ephemeralTaskId: params.ephemeralTaskId,
      text: params.text,
      targetLang: params.targetLang,
      voiceSlot: params.voiceSlot,
      emotion: params.emotion,
    });

    if (this.latencyMs > 0) {
      await waitWithAbort(this.latencyMs, params.signal);
    }

    if (params.signal?.aborted) {
      throw new Error("TTS request aborted");
    }

    if (this.failWith5xx) {
      throw new Error(`${this.providerName}: upstream 503 TTS synthesis failure`);
    }

    const resolvedVoice = this.resolveVoiceId({
      targetLang: params.targetLang,
      voiceSlot: params.voiceSlot,
    });
    const descriptor = `${this.providerName}|${params.targetLang}|${resolvedVoice}|${params.emotion}|${params.text}`;
    const hashHex = sha256HexSync(descriptor);
    const audioBytes = encoder.encode(`PCR_PCM_V26:${hashHex}:${params.text.slice(0, 24)}`);
    const audioSha256 = sha256HexSync(new TextDecoder().decode(audioBytes));
    const computedDurationMs = Math.min(45_000, Math.max(800, params.text.length * 120));

    return {
      audioBytes,
      durationMs: this.fixedDurationMs ?? computedDurationMs,
      audioSha256,
    };
  }
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("TTS request aborted"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("TTS request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
