import { WaveformPlayer } from "@/components/tts/waveform-player";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useWorkbench } from "@/context/workbench-context";
import { apiAuditionTtsVoice } from "@/lib/api-client";
import {
  formatDualCurrencyFromCny,
  formatQuotaMs,
  resolveAuditionPlayableUrl,
} from "@/lib/formatters";
import {
  CACHE_DOMAIN_LABELS,
  EMOTION_LABELS,
  resolveTtsProviderDisplayLabel,
} from "@/lib/ui-labels";
import {
  CURRENCY_CODES,
  type CurrencyCode,
  type SynthesizeScriptResponse,
  type SynthesizedSlice,
  type TtsAuditionResponse,
  type TtsVendorInstance,
} from "@/types/workbench";
import { RefreshCw, Trash2, Volume2 } from "lucide-react";
import { useState } from "react";

export function SynthesizedSliceCard(props: {
  slice: SynthesizedSlice;
  speakerLabel: string;
  ttsVendors: readonly TtsVendorInstance[];
  account: ReturnType<typeof useWorkbench>["activeAccount"];
  usdToCnyRate: number;
  currencyDisplay: CurrencyCode;
  autoPlayTrigger: number;
  stopTrigger: number;
  resynthesizing: boolean;
  isActivePlaying?: boolean;
  onPlaybackStarted?: () => void;
  onPlaybackPaused?: () => void;
  onProgressRatioChange?: (ratio: number) => void;
  onEnded: () => void;
  onResynthesizeSingle: () => void;
}) {
  const { slice } = props;
  const providerDisplay = resolveTtsProviderDisplayLabel(slice.provider_used, props.ttsVendors);
  return (
    <div
      className={`space-y-2.5 px-2 py-4 transition-colors ${
        props.isActivePlaying ? "rounded-lg bg-signal-soft/45 ring-1 ring-primary/35" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
          <span className="measured font-medium text-ink">#{slice.line_seq}</span>
          <span className="text-ink-2">{slice.chapter_title}</span>
          <span aria-hidden="true" className="text-rule-2">
            /
          </span>
          <span>
            <span className="font-medium text-ink-2">{props.speakerLabel}</span>{" "}
            <span>（{slice.voice_used}）</span>
          </span>
          <span aria-hidden="true" className="text-rule-2">
            /
          </span>
          <span>
            {providerDisplay} · {EMOTION_LABELS[slice.emotion]} · 停顿{" "}
            <span className="measured">{slice.pause_before_ms} ms</span>
          </span>
          {slice.cache_hit === true && <Badge variant="default">缓存命中</Badge>}
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-ink-muted">
            耗时 <span className="measured text-ink">{slice.tts_latency_ms} ms</span>，费用{" "}
            <span className="measured text-ink">
              {formatDualCurrencyFromCny(slice.cost_cny, props.usdToCnyRate, props.currencyDisplay)}
            </span>
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.resynthesizing}
            onClick={props.onResynthesizeSingle}
          >
            <RefreshCw
              aria-hidden="true"
              strokeWidth={1.5}
              className={`size-3 text-ink-muted ${props.resynthesizing ? "motion-safe:animate-spin" : ""}`}
            />
            单句重合成
          </Button>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-ink">{slice.display_text}</p>

      <WaveformPlayer
        audioUrl={slice.audio_url}
        fallbackDurationMs={slice.duration_ms}
        account={props.account}
        autoPlayTrigger={props.autoPlayTrigger}
        stopTrigger={props.stopTrigger}
        onPlaybackStarted={props.onPlaybackStarted}
        onPlaybackPaused={props.onPlaybackPaused}
        onProgressRatioChange={props.onProgressRatioChange}
        onPlaybackEnded={props.onEnded}
      />
    </div>
  );
}

export function TtsBillingLedgerCard(props: {
  synthResult: SynthesizeScriptResponse;
  totalReqLatencyMs: number;
  currencyDisplay: CurrencyCode;
  onCurrencyChange: (c: CurrencyCode) => void;
}) {
  const b = props.synthResult.billing_summary;
  return (
    <div className="space-y-3 border-t border-rule pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="font-medium text-ink">本次合成费用与配额核销明细</span>
          <span className="text-ink-muted">
            缓存方式{" "}
            <span className="font-medium text-ink">
              {CACHE_DOMAIN_LABELS[props.synthResult.effective_cache_domain]}
            </span>
          </span>
          <span className="text-ink-muted">
            总耗时 <span className="measured text-ink">{props.totalReqLatencyMs} ms</span>
          </span>
          <span className="text-ink-muted">
            汇率 <span className="measured text-ink">1 USD = {b.usd_to_cny_rate} CNY</span>
          </span>
        </div>
        <Select
          value={props.currencyDisplay}
          onValueChange={(v) => props.onCurrencyChange(v as CurrencyCode)}
        >
          <SelectTrigger size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {CURRENCY_CODES.map((c) => (
              <SelectItem key={c} value={c}>
                显示币种: {c === "CNY" ? "人民币 (CNY)" : "美元 (USD)"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="console-seams grid-cols-2 sm:grid-cols-5">
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">本次合成费用</div>
          <div className="measured mt-1 text-xs font-semibold text-ink">
            {formatDualCurrencyFromCny(
              b.synthesized_cost_cny,
              b.usd_to_cny_rate,
              props.currencyDisplay,
            )}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">缓存节省费用</div>
          <div className="measured mt-1 text-xs font-semibold text-ok">
            {formatDualCurrencyFromCny(
              b.cache_saved_cost_cny,
              b.usd_to_cny_rate,
              props.currencyDisplay,
            )}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">缓存命中句数</div>
          <div className="measured mt-1 text-xs font-semibold text-cool">
            {b.cache_hit_count} / {b.total_slices}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">扣减配额时长</div>
          <div className="measured mt-1 text-xs font-semibold text-ink">
            {formatQuotaMs(b.billed_duration_ms)}
          </div>
        </div>
        <div className="bg-paper-2 p-3">
          <div className="text-[11px] text-ink-muted">剩余可用配额</div>
          <div className="measured mt-1 text-xs font-semibold text-ink">
            {formatQuotaMs(b.remaining_quota_ms)}
          </div>
        </div>
      </div>
    </div>
  );
}

export function TtsJointAuditionCard(props: {
  ttsVendors: readonly TtsVendorInstance[];
  account: ReturnType<typeof useWorkbench>["activeAccount"];
}) {
  const [vendorId, setVendorId] = useState<string>("macos");
  const [hostVoice, setHostVoice] = useState("stella");
  const [guestVoice, setGuestVoice] = useState("orion");
  const [results, setResults] = useState<TtsAuditionResponse[]>([]);
  const [busy, setBusy] = useState(false);

  const runJointAudition = async () => {
    setBusy(true);
    try {
      const mode = vendorId === "macos" ? "macos" : "vendor";
      const r1 = await apiAuditionTtsVoice({
        ...(mode === "vendor" ? { vendor_id: vendorId } : {}),
        mode,
        voice_id: hostVoice,
        text: "主持人开场：下面来看看社区工程师对这个方案的实测反馈。",
        cache_domain: "PUBLIC",
      });
      const r2 = await apiAuditionTtsVoice({
        ...(mode === "vendor" ? { vendor_id: vendorId } : {}),
        mode,
        voice_id: guestVoice,
        text: "评论跟帖：我们在生产环境压测了两周，声学响度和停顿表现都很稳定。",
        cache_domain: "PUBLIC",
      });
      setResults([r1, r2]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="border-b border-rule pb-2.5">
        <h3 className="flex items-center gap-2 text-sm font-medium text-ink">
          <Volume2 aria-hidden="true" className="size-4 text-cool" />
          双角色交替音色对比试听
        </h3>
        <p className="mt-0.5 text-xs text-ink-muted">
          试听主持人与评论角色交替播报时的音色区分度与听感衔接。
        </p>
      </div>
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-3">
          <Select value={vendorId} onValueChange={setVendorId}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="macos">macOS 本机语音</SelectItem>
              {props.ttsVendors.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.display_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={hostVoice}
            onChange={(e) => setHostVoice(e.target.value)}
            placeholder="主持人音色名称"
            className="text-xs"
          />
          <Input
            value={guestVoice}
            onChange={(e) => setGuestVoice(e.target.value)}
            placeholder="评论角色音色名称"
            className="text-xs"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void runJointAudition();
            }}
          >
            {busy ? "正在生成双角色试听…" : "生成双角色交替试听"}
          </Button>
          {results.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setResults([])}
            >
              <Trash2 className="mr-1.5 size-3.5" />
              清空试听结果
            </Button>
          )}
        </div>

        {results.map((r, i) => (
          <div key={`${r.voice_used}-${i}`} className="space-y-1.5">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-medium text-ink">
                {i === 0 ? "主持人" : "评论角色"}（{r.voice_used}，
                <span className="measured">{r.duration_ms} ms</span>）
              </span>
              {r.cache_hit === true && <Badge variant="default">缓存命中</Badge>}
            </div>
            {(r.audio_base64 || r.audio_url) && (
              <WaveformPlayer
                audioUrl={resolveAuditionPlayableUrl(r)}
                fallbackDurationMs={r.duration_ms}
                account={props.account}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TtsAcousticRatingCard() {
  const { draft, updateDraft } = useWorkbench();
  const ev = draft.ttsAcousticEval;

  return (
    <div className="space-y-3 p-4">
      <div className="border-b border-rule pb-2.5">
        <h3 className="text-sm font-medium text-ink">语音听感主观评分（本地自动保存）</h3>
        <p className="mt-0.5 text-xs text-ink-muted">
          按响度平稳度、口语自然度、停顿节奏与角色区分度打分（1 至 5 分）。
        </p>
      </div>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor="ac-loud" className="text-xs">
              响度平稳度（1 至 5）
            </Label>
            <Input
              id="ac-loud"
              type="number"
              min={1}
              max={5}
              value={ev.loudnessScore}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  ttsAcousticEval: {
                    ...p.ttsAcousticEval,
                    loudnessScore: Number(e.target.value) || 5,
                  },
                }))
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ac-pros" className="text-xs">
              口语自然度（1 至 5）
            </Label>
            <Input
              id="ac-pros"
              type="number"
              min={1}
              max={5}
              value={ev.prosodyScore}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  ttsAcousticEval: {
                    ...p.ttsAcousticEval,
                    prosodyScore: Number(e.target.value) || 5,
                  },
                }))
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ac-pause" className="text-xs">
              停顿节奏感（1 至 5）
            </Label>
            <Input
              id="ac-pause"
              type="number"
              min={1}
              max={5}
              value={ev.pauseScore}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  ttsAcousticEval: {
                    ...p.ttsAcousticEval,
                    pauseScore: Number(e.target.value) || 5,
                  },
                }))
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ac-sep" className="text-xs">
              角色区分度（1 至 5）
            </Label>
            <Input
              id="ac-sep"
              type="number"
              min={1}
              max={5}
              value={ev.voiceSeparationScore}
              onChange={(e) =>
                updateDraft((p) => ({
                  ...p,
                  ttsAcousticEval: {
                    ...p.ttsAcousticEval,
                    voiceSeparationScore: Number(e.target.value) || 5,
                  },
                }))
              }
            />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="ac-notes" className="text-xs">
            声学听感问题记录
          </Label>
          <Textarea
            id="ac-notes"
            rows={3}
            value={ev.notes}
            onChange={(e) =>
              updateDraft((p) => ({
                ...p,
                ttsAcousticEval: { ...p.ttsAcousticEval, notes: e.target.value },
              }))
            }
            placeholder="记录尾音截断、呼吸感、多语种混读或情绪贴合度细节…"
          />
        </div>
      </div>
    </div>
  );
}
