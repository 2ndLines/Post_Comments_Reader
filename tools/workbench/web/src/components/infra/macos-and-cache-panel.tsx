import { TextCachePolicyCard } from "@/components/shared/text-cache-policy-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WorkbenchApiError, apiAuditionTtsVoice, apiClearPublicAudioCache } from "@/lib/api-client";
import { formatBytes, resolveAuditionPlayableUrl } from "@/lib/formatters";
import type {
  MacosNativeStatus,
  PublicAudioCacheStats,
  TtsAuditionResponse,
} from "@/types/workbench";
import { Database, Laptop, Trash2, Volume2 } from "lucide-react";
import { useEffect, useState } from "react";

export interface MacosAndCachePanelProps {
  macosNative: MacosNativeStatus;
  cacheStats: PublicAudioCacheStats;
  onCacheStatsUpdated: (stats: PublicAudioCacheStats) => void;
}

export function MacosAndCachePanel({
  macosNative,
  cacheStats,
  onCacheStatsUpdated,
}: MacosAndCachePanelProps) {
  const [selectedVoice, setSelectedVoice] = useState<string>(
    macosNative.featured_voices[0]?.voice_id ?? "",
  );
  const [sampleText, setSampleText] = useState(
    "本机离线语音已就绪，可在零云端算力成本下完成顺畅朗读与续播。",
  );
  const [auditionRes, setAuditionRes] = useState<TtsAuditionResponse | null>(null);
  const [busy, setBusy] = useState<"audition" | "clear" | null>(null);
  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    const voices = macosNative.featured_voices;
    if (voices.length === 0) {
      return;
    }
    const matched = voices.some((v) => v.voice_id === selectedVoice);
    if (!matched && voices[0]) {
      setSelectedVoice(voices[0].voice_id);
    }
  }, [macosNative.featured_voices, selectedVoice]);

  const handleMacAudition = async () => {
    setBusy("audition");
    setErrMsg(null);
    setAuditionRes(null);
    try {
      const res = await apiAuditionTtsVoice({
        mode: "macos",
        voice_id: selectedVoice,
        text: sampleText.trim(),
        cache_domain: "PUBLIC",
      });
      setAuditionRes(res);
      if (!res.ok) {
        setErrMsg(res.error_detail || "本机语音试听未返回有效音频。");
      }
    } catch (err) {
      setErrMsg(
        err instanceof WorkbenchApiError
          ? `[${err.httpStatus} ${err.errorCode}] ${err.message}`
          : err instanceof Error
            ? err.message
            : "试听请求失败",
      );
    } finally {
      setBusy(null);
    }
  };

  const handleClearPublicCache = async () => {
    setBusy("clear");
    setErrMsg(null);
    try {
      const nextStats = await apiClearPublicAudioCache();
      onCacheStatsUpdated(nextStats);
      setClearDialogOpen(false);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "清空公开共享音频缓存失败");
    } finally {
      setBusy(null);
    }
  };

  const clampedHitRate = Math.min(100, Math.max(0, cacheStats.hit_rate_pct));

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Database aria-hidden="true" className="size-4 text-cool" />
                公开共享音频缓存池
              </CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null || cacheStats.entry_count === 0}
                onClick={() => setClearDialogOpen(true)}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                清空公开缓存
              </Button>
            </div>
            <CardDescription>
              缓存公开帖子的已合成语音片段，相同语句直接复用音频并合并并发重复请求。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-[8px] border border-rule bg-paper-2/60 p-3">
                <div className="text-[11px] text-ink-muted">已缓存音频数</div>
                <div className="measured mt-1 text-base font-semibold text-ink">
                  {cacheStats.entry_count}
                </div>
              </div>
              <div className="rounded-[8px] border border-rule bg-paper-2/60 p-3">
                <div className="text-[11px] text-ink-muted">存储占用空间</div>
                <div className="measured mt-1 text-base font-semibold text-ink">
                  {formatBytes(cacheStats.total_bytes)}
                </div>
              </div>
              <div className="rounded-[8px] border border-rule bg-paper-2/60 p-3">
                <div className="text-[11px] text-ink-muted">命中 / 回源</div>
                <div className="measured mt-1 text-base font-semibold text-ink">
                  {cacheStats.hit_count} / {cacheStats.miss_count}
                </div>
              </div>
              <div className="rounded-[8px] border border-rule bg-paper-2/60 p-3">
                <div className="text-[11px] text-ink-muted">公开命中率</div>
                <div className="measured mt-1 text-base font-semibold text-cool">
                  {cacheStats.hit_rate_pct.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-ink-muted">
                <span>缓存复用效率</span>
                <span className="measured text-ink-2">{clampedHitRate.toFixed(1)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-3">
                <div
                  className="h-full rounded-full bg-cool transition-[width] duration-300"
                  style={{ width: `${clampedHitRate}%` }}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Laptop aria-hidden="true" className="size-4 text-primary" />
                本机离线语音（macOS 系统语音）
              </CardTitle>
              <Badge variant={macosNative.available ? "ok" : "secondary"}>
                {macosNative.available
                  ? `已就绪（${macosNative.total_voices} 种音色）`
                  : "当前设备未启用"}
              </Badge>
            </div>
            <CardDescription>
              用于免费版离线朗读、云端服务超时兜底及配额耗尽后的端侧无缝续播。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {errMsg && (
              <Alert variant="destructive">
                <AlertTitle>操作异常</AlertTitle>
                <AlertDescription>{errMsg}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              {macosNative.featured_voices.length > 0 ? (
                <Select value={selectedVoice} onValueChange={setSelectedVoice}>
                  <SelectTrigger className="w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {macosNative.featured_voices.map((v) => (
                      <SelectItem key={v.voice_id} value={v.voice_id}>
                        {v.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  value={selectedVoice}
                  onChange={(e) => setSelectedVoice(e.target.value)}
                  placeholder="系统音色名称（如 Tingting / Samantha）"
                  className="w-52 text-xs"
                />
              )}
              <Input
                value={sampleText}
                onChange={(e) => setSampleText(e.target.value)}
                className="min-w-[180px] flex-1 text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  void handleMacAudition();
                }}
              >
                <Volume2 aria-hidden="true" className="mr-1.5 size-3.5" />
                {busy === "audition" ? "合成中…" : "离线试听"}
              </Button>
            </div>

            {auditionRes?.ok && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rule bg-paper-2/60 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
                  <span>
                    音色 <span className="font-medium text-ink">{auditionRes.voice_used}</span>
                  </span>
                  <span>
                    时长 <span className="measured text-ink">{auditionRes.duration_ms} ms</span>
                  </span>
                  <span>
                    耗时 <span className="measured text-ink">{auditionRes.tts_latency_ms} ms</span>
                  </span>
                  {auditionRes.cache_hit === true && <Badge variant="ok">缓存命中</Badge>}
                </div>
                {(auditionRes.audio_base64 || auditionRes.audio_url) && (
                  <audio
                    controls
                    src={resolveAuditionPlayableUrl(auditionRes)}
                    className="h-8 max-w-[240px]"
                  >
                    <track kind="captions" />
                  </audio>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>确认清空公开共享音频缓存</DialogTitle>
              <DialogDescription>
                将清除当前缓存池中的 {cacheStats.entry_count} 条公开语音片段（共{" "}
                {formatBytes(cacheStats.total_bytes)}），后续相同公开贴文将重新触发语音合成。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy === "clear"}
                onClick={() => setClearDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy === "clear"}
                onClick={() => {
                  void handleClearPublicCache();
                }}
              >
                {busy === "clear" ? "正在清空…" : "确认清空缓存"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <TextCachePolicyCard />
    </div>
  );
}
