import { useT } from "@pcr/ui";
import { useEffect, useRef, useState } from "react";
import { LoudnessBadge } from "@/components/LoudnessBadge.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import {
  type AudioSegmentItemDto,
  type ExplicitDisclosureStatusDto,
  fetchAudioBlobUrl,
} from "@/lib/api/run.ts";
import { computeWaveformBarsFromBytes, formatCerPercent } from "@/lib/testbench-helpers.ts";

export interface AudioSegmentStripProps {
  readonly segments: readonly AudioSegmentItemDto[];
  readonly explicitDisclosure: ExplicitDisclosureStatusDto;
  readonly cerCeiling?: number;
}

interface LoadedBlobEntry {
  readonly blobUrl: string;
  readonly bars: readonly number[];
}

function resolveAudioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext;
}

async function decodePeaksWithWebAudio(bytes: Uint8Array): Promise<readonly number[] | null> {
  const Ctor = resolveAudioContextCtor();
  if (!Ctor) {
    return null;
  }
  const ctx = new Ctor();
  try {
    const decoded = await ctx.decodeAudioData(bytes.slice().buffer);
    const channel = decoded.getChannelData(0);
    const bucketCount = 32;
    const step = Math.max(1, Math.floor(channel.length / bucketCount));
    const bars: number[] = [];
    for (let i = 0; i < bucketCount; i += 1) {
      const sample = Math.abs(channel[i * step] ?? 0);
      bars.push(Math.max(12, Math.min(100, Math.round(sample * 100))));
    }
    return bars;
  } catch {
    return null;
  } finally {
    void ctx.close().catch(() => undefined);
  }
}

function WaveformCanvas({ bars }: { readonly bars: readonly number[] }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;
    if (!canvas || !ctx) {
      return;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barWidth = Math.max(2, Math.floor(canvas.width / Math.max(1, bars.length)) - 2);
    ctx.fillStyle = "#b45309";
    bars.forEach((pct, index) => {
      const clamped = Math.max(12, Math.min(100, pct));
      const barH = Math.round((clamped / 100) * (canvas.height - 4));
      ctx.fillRect(index * (barWidth + 2), canvas.height - barH - 2, barWidth, barH);
    });
  }, [bars]);

  return (
    <div className="rounded bg-paper-2 px-2 py-1" aria-hidden="true">
      <canvas ref={canvasRef} width={320} height={36} className="h-8 w-full" />
    </div>
  );
}

function AudioSegmentRow({
  seg,
  loaded,
  cerCeiling,
  isPlaying,
  onPlaySlice,
}: {
  readonly seg: AudioSegmentItemDto;
  readonly loaded: LoadedBlobEntry | undefined;
  readonly cerCeiling: number;
  readonly isPlaying: boolean;
  readonly onPlaySlice: () => void;
}) {
  const tDetail = useT(RUN_DETAIL_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);
  const bars =
    loaded?.bars ?? computeWaveformBarsFromBytes(new TextEncoder().encode(seg.tts_text), 32);
  const cerExceeded = seg.cer > cerCeiling;
  const rowTone = isPlaying ? "border-signal bg-signal-soft/40" : "border-rule bg-paper";
  const implicitLabel = seg.implicit_disclosure_detected
    ? tDetail("audio.implicit_badge_ok")
    : tDetail("audio.implicit_badge_missing");

  return (
    <div
      data-segment-id={seg.segment_id}
      data-implicit-disclosure={seg.implicit_disclosure_detected ? "true" : "false"}
      className={`space-y-2.5 rounded-lg border p-3 ${rowTone}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="measured font-semibold text-ink">
            #{seg.seq} {seg.speaker_label}
          </span>
          <span className="font-mono text-[11px] text-ink-muted">{seg.voice_slot}</span>
          <span className="measured text-[11px] text-ink-muted">
            {tDetail("audio.pause_label")} {seg.pause_before_ms} {tCommon("term.ms")}
          </span>
          <Badge variant={seg.implicit_disclosure_detected ? "ok" : "destructive"}>
            {implicitLabel}
          </Badge>
          <Badge variant={cerExceeded ? "destructive" : "ok"} className="measured">
            {tCommon("term.cer")} {formatCerPercent(seg.cer)}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <LoudnessBadge lufs={seg.lufs} truePeakDbtp={seg.true_peak_dbtp} />
          <Button size="sm" variant="outline" onClick={onPlaySlice}>
            {loaded ? tDetail("audio.play_slice") : tDetail("audio.fetch_blob")}
          </Button>
        </div>
      </div>

      <WaveformCanvas bars={bars} />

      <audio
        controls
        preload="none"
        src={loaded?.blobUrl || undefined}
        aria-label={tDetail("audio.play_slice")}
        className="h-8 w-full"
      >
        <track kind="captions" />
      </audio>
    </div>
  );
}

export function AudioSegmentStrip({
  segments,
  explicitDisclosure,
  cerCeiling = 0.05,
}: AudioSegmentStripProps) {
  const tDetail = useT(RUN_DETAIL_ZH_CN);
  const [blobs, setBlobs] = useState<Readonly<Record<string, LoadedBlobEntry>>>({});
  const [playlistActive, setPlaylistActive] = useState(false);
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        globalThis.clearTimeout(timerRef.current);
      }
      for (const entry of Object.values(blobs)) {
        if (typeof URL.revokeObjectURL === "function" && entry.blobUrl) {
          URL.revokeObjectURL(entry.blobUrl);
        }
      }
    };
  }, [blobs]);

  async function ensureSegmentBlob(segment: AudioSegmentItemDto): Promise<LoadedBlobEntry> {
    const existing = blobs[segment.segment_id];
    if (existing) {
      return existing;
    }
    try {
      const loaded = await fetchAudioBlobUrl(segment.signed_url);
      const webAudioBars = await decodePeaksWithWebAudio(loaded.bytes);
      const bars = webAudioBars ?? computeWaveformBarsFromBytes(loaded.bytes, 32);
      const entry = { blobUrl: loaded.blobUrl, bars };
      setBlobs((prev) => ({ ...prev, [segment.segment_id]: entry }));
      return entry;
    } catch {
      const fallbackBars = computeWaveformBarsFromBytes(
        new TextEncoder().encode(segment.tts_text),
        32,
      );
      const entry = { blobUrl: "", bars: fallbackBars };
      setBlobs((prev) => ({ ...prev, [segment.segment_id]: entry }));
      return entry;
    }
  }

  function stopPlaylist(): void {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPlaylistActive(false);
    setActiveSegmentId(null);
  }

  function advancePlaylist(index: number): void {
    const seg = segments[index];
    if (!seg) {
      stopPlaylist();
      return;
    }
    const pauseMs = Math.max(0, seg.pause_before_ms);
    timerRef.current = globalThis.setTimeout(() => {
      setActiveSegmentId(seg.segment_id);
      void ensureSegmentBlob(seg);
      timerRef.current = globalThis.setTimeout(
        () => {
          advancePlaylist(index + 1);
        },
        Math.max(300, Math.min(seg.duration_ms, 2000)),
      );
    }, pauseMs);
  }

  function handleStartPlaylist(): void {
    stopPlaylist();
    setPlaylistActive(true);
    advancePlaylist(0);
  }

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{tDetail("page.section_audio")}</CardTitle>
          <CardDescription>
            {tDetail("audio.position_label")}: {explicitDisclosure.position_rule}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={explicitDisclosure.compliant ? "ok" : "destructive"}
            data-explicit-disclosure={explicitDisclosure.present ? "true" : "false"}
          >
            {explicitDisclosure.present
              ? tDetail("audio.explicit_badge_ok")
              : tDetail("audio.explicit_badge_missing")}
          </Badge>
          {playlistActive ? (
            <Button size="sm" variant="destructive" onClick={stopPlaylist}>
              {tDetail("audio.stop_all")}
            </Button>
          ) : (
            <Button size="sm" onClick={handleStartPlaylist}>
              {tDetail("audio.play_all")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {segments.map((seg) => (
          <AudioSegmentRow
            key={seg.segment_id}
            seg={seg}
            loaded={blobs[seg.segment_id]}
            cerCeiling={cerCeiling}
            isPlaying={activeSegmentId === seg.segment_id}
            onPlaySlice={() => {
              setActiveSegmentId(seg.segment_id);
              void ensureSegmentBlob(seg);
            }}
          />
        ))}
      </CardContent>
    </Card>
  );
}
