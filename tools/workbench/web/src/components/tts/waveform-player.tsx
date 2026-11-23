import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { signFallbackBearerToken } from "@/lib/crypto-signer";
import { formatDurationMs } from "@/lib/formatters";
import type { WorkbenchUserAccount } from "@/types/workbench";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const BAR_COUNT = 68;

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
    return Array.from({ length: bucketCount }, () => 0.08);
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
  return rawPeaks.map((p) => Math.max(0.08, Math.min(1, p / maxPeak)));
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
    peaks: extractWaveformPeaks(decoded, BAR_COUNT),
    durationMs,
  };
}

export interface WaveformPlayerProps {
  audioUrl: string;
  fallbackDurationMs: number;
  account: WorkbenchUserAccount;
  autoPlayTrigger?: number;
  stopTrigger?: number;
  onPlaybackEnded?: () => void;
}

function appleRubberband(overshootPx: number, dimensionPx: number, constant = 0.55): number {
  if (dimensionPx <= 0 || overshootPx === 0) {
    return 0;
  }
  return (overshootPx * dimensionPx * constant) / (dimensionPx + constant * Math.abs(overshootPx));
}

export function WaveformPlayer({
  audioUrl,
  fallbackDurationMs,
  account,
  autoPlayTrigger = 0,
  stopTrigger = 0,
  onPlaybackEnded,
}: WaveformPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrubbingRef = useRef(false);
  const [blobUrl, setBlobUrl] = useState<string>("");
  const [peaks, setPeaks] = useState<number[]>(() => Array.from({ length: BAR_COUNT }, () => 0.12));
  const [playing, setPlaying] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [rubberOffsetPx, setRubberOffsetPx] = useState(0);
  const [currentMs, setCurrentMs] = useState(0);
  const [totalDurationMs, setTotalDurationMs] = useState(fallbackDurationMs);
  const [decodeErr, setDecodeErr] = useState<string | null>(null);

  useEffect(() => {
    setTotalDurationMs(fallbackDurationMs);
  }, [fallbackDurationMs]);

  useEffect(() => {
    if (!audioUrl) {
      setBlobUrl("");
      return;
    }
    let cancelled = false;
    let activeObjectUrl = "";

    setBlobUrl("");
    setDecodeErr(null);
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

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) {
      return;
    }
    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const progressRatio =
      totalDurationMs > 0 ? Math.min(1, Math.max(0, currentMs / totalDurationMs)) : 0;
    const barGap = 2;
    const barWidth = Math.max(2, (width - barGap * (peaks.length - 1)) / peaks.length);

    const styles = getComputedStyle(document.documentElement);
    const playedFill = styles.getPropertyValue("--color-accent").trim() || "currentColor";
    const idleFill = styles.getPropertyValue("--color-rule-2").trim() || "currentColor";

    peaks.forEach((amp, idx) => {
      const barHeight = Math.max(4, Math.round(amp * (height - 6)));
      const x = idx * (barWidth + barGap);
      const y = Math.round((height - barHeight) / 2);
      ctx.fillStyle = idx / peaks.length <= progressRatio ? playedFill : idleFill;
      ctx.beginPath();
      ctx.roundRect(x, y, barWidth, barHeight, Math.min(2, barWidth / 2));
      ctx.fill();
    });
  }, [peaks, currentMs, totalDurationMs]);

  useEffect(() => {
    drawWaveform();
    const observer = new MutationObserver(() => {
      drawWaveform();
    });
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
    if (!el) {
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

  const trackPointerScrub = (clientX: number, rect: DOMRect) => {
    const rawX = clientX - rect.left;
    const width = Math.max(1, rect.width);
    const ratio = Math.min(1, Math.max(0, rawX / width));
    handleSeekMs(Math.round(ratio * totalDurationMs));
    if (rawX < 0) {
      setRubberOffsetPx(Math.max(-14, appleRubberband(rawX, width * 0.35)));
    } else if (rawX > width) {
      setRubberOffsetPx(Math.min(14, appleRubberband(rawX - width, width * 0.35)));
    } else {
      setRubberOffsetPx(0);
    }
  };

  return (
    <div className="space-y-2 rounded-[8px] bg-paper-2/80 px-3 py-2.5">
      <audio
        ref={audioRef}
        preload="none"
        src={blobUrl || undefined}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          if (!scrubbingRef.current) {
            setCurrentMs(Math.round(e.currentTarget.currentTime * 1000));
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
          onPlaybackEnded?.();
        }}
      >
        <track kind="captions" />
      </audio>

      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className="shrink-0 rounded-full"
          onClick={togglePlay}
          aria-label={playing ? "暂停播放" : "开始播放"}
        >
          {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        </Button>

        <canvas
          ref={canvasRef}
          width={420}
          height={36}
          tabIndex={0}
          aria-label="真实解码音频振幅波形（支持 1:1 拖拽、点击或方向键快进快退）"
          style={{
            transform:
              rubberOffsetPx !== 0 ? `translateX(${rubberOffsetPx.toFixed(1)}px)` : undefined,
            transition: scrubbing ? "none" : "transform 280ms var(--ease-out)",
          }}
          className="h-9 flex-1 touch-none cursor-grab rounded-md active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            scrubbingRef.current = true;
            setScrubbing(true);
            trackPointerScrub(e.clientX, e.currentTarget.getBoundingClientRect());
          }}
          onPointerMove={(e) => {
            if (!scrubbingRef.current) {
              return;
            }
            trackPointerScrub(e.clientX, e.currentTarget.getBoundingClientRect());
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
            scrubbingRef.current = false;
            setScrubbing(false);
            setRubberOffsetPx(0);
          }}
          onPointerCancel={() => {
            scrubbingRef.current = false;
            setScrubbing(false);
            setRubberOffsetPx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") {
              handleSeekMs(currentMs + 1000);
            } else if (e.key === "ArrowLeft") {
              handleSeekMs(currentMs - 1000);
            }
          }}
        />

        <span className="measured w-28 shrink-0 text-right text-[11px] text-ink-muted">
          {formatDurationMs(currentMs)} / {formatDurationMs(totalDurationMs)}
        </span>
      </div>

      <Slider
        aria-label="音频播放进度控制条"
        min={0}
        max={Math.max(100, totalDurationMs)}
        step={50}
        value={[Math.min(currentMs, Math.max(100, totalDurationMs))]}
        onValueChange={(vals) => {
          handleSeekMs(vals[0] ?? 0);
        }}
      />

      {decodeErr && <div className="text-[11px] text-destructive">{decodeErr}</div>}
    </div>
  );
}
