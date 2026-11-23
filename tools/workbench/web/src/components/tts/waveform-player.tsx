import { Button } from "@/components/ui/button";
import { signFallbackBearerToken } from "@/lib/crypto-signer";
import type { WorkbenchUserAccount } from "@/types/workbench";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const PEAK_SAMPLE_COUNT = 96;
const BAR_WIDTH_PX = 2.5;
const BAR_GAP_PX = 2.5;
const CANVAS_HEIGHT_PX = 34;

function matchesFourCc(view: DataView, offsetBytes: number, tag: string): boolean {
  if (offsetBytes + 4 > view.byteLength) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    if (view.getUint8(offsetBytes + i) !== tag.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

function isUnboundedChunkLength(chunkBytes: number, maxAllowedBytes: number): boolean {
  return chunkBytes === 0 || chunkBytes === 0xffffffff || chunkBytes > maxAllowedBytes;
}

function patchWavDataSubchunk(view: DataView): void {
  let offsetBytes = 12;
  while (offsetBytes + 8 <= view.byteLength) {
    const subSizeBytes = view.getUint32(offsetBytes + 4, true);
    const remainingBytes = view.byteLength - (offsetBytes + 8);
    if (matchesFourCc(view, offsetBytes, "data")) {
      if (isUnboundedChunkLength(subSizeBytes, remainingBytes)) {
        view.setUint32(offsetBytes + 4, remainingBytes, true);
      }
      return;
    }
    if (subSizeBytes === 0xffffffff || subSizeBytes > remainingBytes) {
      return;
    }
    offsetBytes += 8 + subSizeBytes + (subSizeBytes % 2);
  }
}

export function normalizeStreamingWavHeaderBytes(rawBuffer: ArrayBuffer): ArrayBuffer {
  if (rawBuffer.byteLength < 44) {
    return rawBuffer;
  }
  const copy = rawBuffer.slice(0);
  const view = new DataView(copy);
  if (!matchesFourCc(view, 0, "RIFF") || !matchesFourCc(view, 8, "WAVE")) {
    return copy;
  }
  const expectedRiffBytes = copy.byteLength - 8;
  if (isUnboundedChunkLength(view.getUint32(4, true), expectedRiffBytes)) {
    view.setUint32(4, expectedRiffBytes, true);
  }
  patchWavDataSubchunk(view);
  return copy;
}

function extractWaveformPeaks(audioBuffer: AudioBuffer, bucketCount: number): number[] {
  const channelData = audioBuffer.getChannelData(0);
  if (channelData.length === 0) {
    return Array.from({ length: bucketCount }, () => 0.1);
  }
  const samplesPerBucket = Math.max(1, Math.floor(channelData.length / bucketCount));
  const rawPeaks: number[] = [];
  let maxPeak = 0.01;

  for (let i = 0; i < bucketCount; i++) {
    const start = i * samplesPerBucket;
    const end = Math.min(channelData.length, start + samplesPerBucket);
    let peak = 0;
    for (let j = start; j < end; j++) {
      const amp = Math.abs(channelData[j] ?? 0);
      if (amp > peak) {
        peak = amp;
      }
    }
    rawPeaks.push(peak);
    if (peak > maxPeak) {
      maxPeak = peak;
    }
  }
  return rawPeaks.map((p) => Math.max(0.1, Math.min(1, p / maxPeak)));
}

function resamplePeaks(peaks: readonly number[], targetCount: number): number[] {
  if (peaks.length === 0 || targetCount <= 0) {
    return [];
  }
  if (peaks.length === targetCount) {
    return [...peaks];
  }
  const out: number[] = [];
  const step = peaks.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let maxVal = 0.1;
    for (let j = start; j < end && j < peaks.length; j++) {
      const val = peaks[j] ?? 0.1;
      if (val > maxVal) {
        maxVal = val;
      }
    }
    out.push(maxVal);
  }
  return out;
}

function formatCompactAudioClock(ms: number, useMinuteFormat: boolean): string {
  const safeMs = Math.max(0, ms);
  if (useMinuteFormat) {
    const totalSec = Math.floor(safeMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }
  return `${(safeMs / 1000).toFixed(1)}s`;
}

async function fetchAudioBytesWithAuth(
  audioUrl: string,
  account: WorkbenchUserAccount,
): Promise<{ rawBytes: ArrayBuffer; mimeType: string }> {
  const headers: Record<string, string> = {};
  if (audioUrl.includes("/private/")) {
    const token =
      account.session?.accessToken ||
      (await signFallbackBearerToken({
        accountId: account.accountId,
        homeRegion: account.homeRegion,
        subscriptionTier: account.subscriptionTier,
      }));
    headers.Authorization = `Bearer ${token}`;
    headers["X-Region-Code"] = account.homeRegion;
  }
  const resp = await fetch(audioUrl, { headers });
  if (!resp.ok) {
    throw new Error(`音频流拉取失败 HTTP ${resp.status}`);
  }
  const mimeType = resp.headers.get("Content-Type") || "audio/wav";
  const rawBytes = await resp.arrayBuffer();
  return { rawBytes: normalizeStreamingWavHeaderBytes(rawBytes), mimeType };
}

let sharedDecodeContext: AudioContext | null = null;

function getSharedAudioContext(): AudioContext {
  if (!sharedDecodeContext) {
    sharedDecodeContext = new window.AudioContext();
  }
  return sharedDecodeContext;
}

async function fetchAndDecodeWaveform(
  audioUrl: string,
  account: WorkbenchUserAccount,
): Promise<{ objectUrl: string; peaks: number[]; durationMs: number }> {
  const { rawBytes, mimeType } = await fetchAudioBytesWithAuth(audioUrl, account);
  const objectUrl = URL.createObjectURL(new Blob([rawBytes], { type: mimeType }));
  const decoded = await getSharedAudioContext().decodeAudioData(rawBytes.slice(0));
  const durationMs =
    decoded.duration > 0 && Number.isFinite(decoded.duration)
      ? Math.round(decoded.duration * 1000)
      : 0;
  return {
    objectUrl,
    peaks: extractWaveformPeaks(decoded, PEAK_SAMPLE_COUNT),
    durationMs,
  };
}

function resolveBarFillColor(
  barCenterRatio: number,
  progressRatio: number,
  hoverRatio: number | null,
  palette: { played: string; hover: string; idle: string },
): string {
  if (barCenterRatio <= progressRatio) {
    return palette.played;
  }
  if (hoverRatio !== null && barCenterRatio <= hoverRatio) {
    return palette.hover;
  }
  return palette.idle;
}

function renderWaveformToCanvas(params: {
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
  peaks: readonly number[];
  progressRatio: number;
  hoverRatio: number | null;
}): void {
  const ctx = params.canvas.getContext("2d");
  if (!ctx || params.cssWidth <= 0 || params.cssHeight <= 0) {
    return;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelW = Math.max(1, Math.round(params.cssWidth * dpr));
  const pixelH = Math.max(1, Math.round(params.cssHeight * dpr));
  if (params.canvas.width !== pixelW || params.canvas.height !== pixelH) {
    params.canvas.width = pixelW;
    params.canvas.height = pixelH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, params.cssWidth, params.cssHeight);

  const pitch = BAR_WIDTH_PX + BAR_GAP_PX;
  const barCount = Math.max(12, Math.floor((params.cssWidth + BAR_GAP_PX) / pitch));
  const bars = resamplePeaks(params.peaks, barCount);
  const totalDrawWidth = barCount * BAR_WIDTH_PX + (barCount - 1) * BAR_GAP_PX;
  const startX = Math.max(0, (params.cssWidth - totalDrawWidth) / 2);

  const styles = getComputedStyle(document.documentElement);
  const palette = {
    played: styles.getPropertyValue("--color-accent").trim() || "oklch(0.580 0.095 155)",
    idle: styles.getPropertyValue("--color-rule-2").trim() || "oklch(0.840 0.010 85)",
    hover: styles.getPropertyValue("--color-muted").trim() || "oklch(0.520 0.015 255)",
  };

  for (let i = 0; i < bars.length; i++) {
    const amp = bars[i] ?? 0.1;
    const barHeight = Math.max(4, Math.round(amp * (params.cssHeight - 6)));
    const x = startX + i * pitch;
    const y = (params.cssHeight - barHeight) / 2;
    ctx.fillStyle = resolveBarFillColor(
      (i + 0.5) / bars.length,
      params.progressRatio,
      params.hoverRatio,
      palette,
    );
    ctx.beginPath();
    ctx.roundRect(x, y, BAR_WIDTH_PX, barHeight, BAR_WIDTH_PX / 2);
    ctx.fill();
  }

  if (params.hoverRatio !== null) {
    const hoverX = Math.min(params.cssWidth - 1, Math.max(1, params.hoverRatio * params.cssWidth));
    ctx.fillStyle = palette.played;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(hoverX - 0.5, 2, 1, params.cssHeight - 4);
    ctx.globalAlpha = 1;
  }
}

export interface WaveformPlayerProps {
  audioUrl: string;
  fallbackDurationMs: number;
  account: WorkbenchUserAccount;
  autoPlayTrigger?: number;
  stopTrigger?: number;
  onPlaybackStarted?: () => void;
  onPlaybackPaused?: () => void;
  onPlaybackEnded?: () => void;
  onProgressRatioChange?: (ratio: number) => void;
}

export function WaveformPlayer({
  audioUrl,
  fallbackDurationMs,
  account,
  autoPlayTrigger = 0,
  stopTrigger = 0,
  onPlaybackStarted,
  onPlaybackPaused,
  onPlaybackEnded,
  onProgressRatioChange,
}: WaveformPlayerProps) {
  const trackWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrubbingRef = useRef(false);

  const [trackWidthPx, setTrackWidthPx] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string>("");
  const [peaks, setPeaks] = useState<number[]>(() =>
    Array.from({ length: PEAK_SAMPLE_COUNT }, () => 0.14),
  );
  const [playing, setPlaying] = useState(false);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [totalDurationMs, setTotalDurationMs] = useState(fallbackDurationMs);
  const [decodeErr, setDecodeErr] = useState<string | null>(null);

  useEffect(() => {
    setTotalDurationMs(fallbackDurationMs);
  }, [fallbackDurationMs]);

  useEffect(() => {
    const wrap = trackWrapRef.current;
    if (!wrap) {
      return;
    }
    const updateWidth = () => {
      const nextWidth = Math.floor(wrap.getBoundingClientRect().width);
      setTrackWidthPx((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!audioUrl) {
      setBlobUrl("");
      return;
    }
    let cancelled = false;
    let activeObjectUrl = "";

    setBlobUrl("");
    setDecodeErr(null);
    setCurrentMs(0);
    void fetchAndDecodeWaveform(audioUrl, account)
      .then((res) => {
        if (cancelled) {
          URL.revokeObjectURL(res.objectUrl);
          return;
        }
        activeObjectUrl = res.objectUrl;
        setBlobUrl(res.objectUrl);
        setPeaks(res.peaks);
        if (res.durationMs > 0) {
          setTotalDurationMs(res.durationMs);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDecodeErr(err instanceof Error ? err.message : "波形解码异常");
        }
      });

    return () => {
      cancelled = true;
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
      }
    };
  }, [audioUrl, account]);

  const progressRatio =
    totalDurationMs > 0 ? Math.min(1, Math.max(0, currentMs / totalDurationMs)) : 0;

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || trackWidthPx <= 0) {
      return;
    }
    renderWaveformToCanvas({
      canvas,
      cssWidth: trackWidthPx,
      cssHeight: CANVAS_HEIGHT_PX,
      peaks,
      progressRatio,
      hoverRatio,
    });
  }, [trackWidthPx, peaks, progressRatio, hoverRatio]);

  useEffect(() => {
    drawWaveform();
    const observer = new MutationObserver(drawWaveform);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-mode"],
    });
    return () => {
      observer.disconnect();
    };
  }, [drawWaveform]);

  useEffect(() => {
    if (autoPlayTrigger <= 0 || !blobUrl) {
      return;
    }
    const el = audioRef.current;
    if (el) {
      el.currentTime = 0;
      void el.play().catch(() => setPlaying(false));
    }
  }, [autoPlayTrigger, blobUrl]);

  useEffect(() => {
    if (stopTrigger <= 0) {
      return;
    }
    const el = audioRef.current;
    if (el) {
      el.pause();
    }
  }, [stopTrigger]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el || !blobUrl) {
      return;
    }
    if (playing) {
      el.pause();
    } else {
      void el.play().catch(() => setPlaying(false));
    }
  };

  const handleSeekMs = (targetMs: number) => {
    const clampedMs = Math.min(totalDurationMs, Math.max(0, targetMs));
    setCurrentMs(clampedMs);
    if (audioRef.current) {
      audioRef.current.currentTime = clampedMs / 1000;
    }
  };

  const computeRatioFromClientX = (clientX: number, rect: DOMRect): number => {
    const width = Math.max(1, rect.width);
    return Math.min(1, Math.max(0, (clientX - rect.left) / width));
  };

  const useMinuteFormat = totalDurationMs >= 60_000;
  const currentClock = formatCompactAudioClock(currentMs, useMinuteFormat);
  const totalClock = formatCompactAudioClock(totalDurationMs, useMinuteFormat);

  return (
    <div
      className={`w-full min-w-0 overflow-hidden rounded-[10px] border px-2.5 py-2 transition-colors ${
        playing
          ? "border-signal/35 bg-signal-soft/35"
          : "border-rule bg-paper-2/70 hover:border-rule-2"
      }`}
    >
      <audio
        ref={audioRef}
        preload="none"
        src={blobUrl || undefined}
        onPlay={() => {
          setPlaying(true);
          onPlaybackStarted?.();
        }}
        onPause={() => {
          setPlaying(false);
          onPlaybackPaused?.();
        }}
        onTimeUpdate={(e) => {
          if (!scrubbingRef.current) {
            const nextMs = Math.round(e.currentTarget.currentTime * 1000);
            setCurrentMs(nextMs);
            if (totalDurationMs > 0) {
              onProgressRatioChange?.(Math.min(1, Math.max(0, nextMs / totalDurationMs)));
            }
          }
        }}
        onLoadedMetadata={(e) => {
          const durSec = e.currentTarget.duration;
          if (Number.isFinite(durSec) && durSec > 0) {
            setTotalDurationMs(Math.round(durSec * 1000));
          }
        }}
        onEnded={() => {
          setPlaying(false);
          setCurrentMs(totalDurationMs);
          onProgressRatioChange?.(1);
          onPlaybackEnded?.();
        }}
      >
        <track kind="captions" />
      </audio>

      <div className="flex w-full min-w-0 items-center gap-2.5">
        <Button
          type="button"
          variant={playing ? "default" : "outline"}
          size="icon-sm"
          disabled={!blobUrl}
          className="size-8 shrink-0 rounded-full"
          onClick={togglePlay}
          aria-label={playing ? "暂停播放" : "开始播放"}
        >
          {playing ? (
            <Pause aria-hidden="true" className="size-3.5" />
          ) : (
            <Play aria-hidden="true" className="ml-0.5 size-3.5" />
          )}
        </Button>

        <div ref={trackWrapRef} className="relative h-[34px] min-w-0 flex-1 overflow-hidden">
          <canvas
            ref={canvasRef}
            role="slider"
            tabIndex={0}
            aria-label="真实解码音频振幅波形（点击、拖拽或按左右方向键调整播放位置）"
            aria-valuemin={0}
            aria-valuemax={Math.max(1, totalDurationMs)}
            aria-valuenow={currentMs}
            aria-valuetext={`${currentClock} / ${totalClock}`}
            className="block h-full w-full touch-none cursor-pointer rounded-[6px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              scrubbingRef.current = true;
              const ratio = computeRatioFromClientX(
                e.clientX,
                e.currentTarget.getBoundingClientRect(),
              );
              setHoverRatio(ratio);
              handleSeekMs(Math.round(ratio * totalDurationMs));
            }}
            onPointerMove={(e) => {
              const ratio = computeRatioFromClientX(
                e.clientX,
                e.currentTarget.getBoundingClientRect(),
              );
              setHoverRatio(ratio);
              if (scrubbingRef.current) {
                handleSeekMs(Math.round(ratio * totalDurationMs));
              }
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
              scrubbingRef.current = false;
            }}
            onPointerLeave={() => {
              if (!scrubbingRef.current) {
                setHoverRatio(null);
              }
            }}
            onPointerCancel={() => {
              scrubbingRef.current = false;
              setHoverRatio(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                handleSeekMs(currentMs + 1000);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                handleSeekMs(currentMs - 1000);
              }
            }}
          />
        </div>

        <span
          className="measured shrink-0 whitespace-nowrap text-right text-[11px] text-ink-muted"
          title={`${currentMs} ms / ${totalDurationMs} ms`}
        >
          <span className={playing ? "font-medium text-ink" : "text-ink-2"}>{currentClock}</span>
          <span aria-hidden="true" className="mx-0.5 text-rule-2">
            /
          </span>
          <span>{totalClock}</span>
        </span>
      </div>

      {decodeErr && <div className="mt-1.5 text-[11px] text-destructive">{decodeErr}</div>}
    </div>
  );
}
