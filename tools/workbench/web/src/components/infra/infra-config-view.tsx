import { LlmVendorDialog } from "@/components/infra/llm-vendor-dialog";
import { MacosAndCachePanel } from "@/components/infra/macos-and-cache-panel";
import { TtsVendorDialog } from "@/components/infra/tts-vendor-dialog";
import { AppleSegmented, type SegmentedOption } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  WorkbenchApiError,
  apiAuditionTtsVoice,
  apiDeleteLlmVendor,
  apiDeleteTtsVendor,
  apiFetchLlmCatalog,
  apiFetchTtsCatalog,
  apiListLlmVendors,
  apiListTtsVendors,
  apiProbeLlmVendor,
} from "@/lib/api-client";
import { FALLBACK_LLM_PRESETS, FALLBACK_TTS_PRESETS } from "@/lib/fallback-catalogs";
import { resolveAuditionPlayableUrl } from "@/lib/formatters";
import {
  LLM_PROTOCOL_LABELS,
  REGION_LABELS,
  THINKING_MODE_LABELS,
  TTS_BILLING_MODE_LABELS,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import type {
  LlmCatalogPreset,
  LlmVendorInstance,
  MacosNativeStatus,
  PublicAudioCacheStats,
  TtsCatalogPreset,
  TtsVendorCategory,
  TtsVendorInstance,
} from "@/types/workbench";
import { Activity, Edit3, Plus, RefreshCw, Trash2, Volume2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type InfraCategoryTab = "llm" | "neural_tts" | "llm_tts" | "macos_cache";

function mergeLlmCatalog(remote: LlmCatalogPreset[]): LlmCatalogPreset[] {
  if (remote.length === 0) {
    return [...FALLBACK_LLM_PRESETS];
  }
  const hasCustom = remote.some((r) => r.vendor_key === "custom");
  if (hasCustom) {
    return remote;
  }
  const customPreset = FALLBACK_LLM_PRESETS.find((p) => p.vendor_key === "custom");
  return customPreset ? [...remote, customPreset] : remote;
}

function mergeTtsCatalog(remote: TtsCatalogPreset[]): TtsCatalogPreset[] {
  if (remote.length === 0) {
    return [...FALLBACK_TTS_PRESETS];
  }
  const hasCustom = remote.some((r) => r.vendor_key === "custom");
  if (hasCustom) {
    return remote;
  }
  const customPreset = FALLBACK_TTS_PRESETS.find((p) => p.vendor_key === "custom");
  return customPreset ? [...remote, customPreset] : remote;
}

function formatInfraError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "基础设施接口调用失败";
}

function resolveLinkedLlmDisplayName(
  linkedId: string,
  llmVendors: readonly LlmVendorInstance[],
): string {
  const matched = llmVendors.find((l) => l.id === linkedId);
  return matched ? matched.display_name : formatVendorHumanName(linkedId);
}

export function InfraConfigView() {
  const [activeCategory, setActiveCategory] = useState<InfraCategoryTab>("llm");
  const [llmCatalog, setLlmCatalog] = useState<LlmCatalogPreset[]>([...FALLBACK_LLM_PRESETS]);
  const [ttsCatalog, setTtsCatalog] = useState<TtsCatalogPreset[]>([...FALLBACK_TTS_PRESETS]);
  const [llmVendors, setLlmVendors] = useState<LlmVendorInstance[]>([]);
  const [ttsVendors, setTtsVendors] = useState<TtsVendorInstance[]>([]);
  const [macosNative, setMacosNative] = useState<MacosNativeStatus>({
    available: false,
    total_voices: 0,
    featured_voices: [],
  });
  const [cacheStats, setCacheStats] = useState<PublicAudioCacheStats>({
    entry_count: 0,
    total_bytes: 0,
    hit_count: 0,
    miss_count: 0,
    hit_rate_pct: 0,
  });

  const [loading, setLoading] = useState(false);
  const [bannerAlert, setBannerAlert] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [auditionAudioUrl, setAuditionAudioUrl] = useState<{
    label: string;
    url: string;
    cacheHit: boolean;
  } | null>(null);

  const [llmDialogOpen, setLlmDialogOpen] = useState(false);
  const [editingLlm, setEditingLlm] = useState<LlmVendorInstance | null>(null);

  const [ttsDialogOpen, setTtsDialogOpen] = useState(false);
  const [ttsDefaultCategory, setTtsDefaultCategory] = useState<TtsVendorCategory>("NEURAL_TTS");
  const [editingTts, setEditingTts] = useState<TtsVendorInstance | null>(null);

  const loadAllInfra = useCallback(async () => {
    setLoading(true);
    try {
      const [llmCatRes, llmListRes, ttsCatRes, ttsListRes] = await Promise.allSettled([
        apiFetchLlmCatalog(),
        apiListLlmVendors(),
        apiFetchTtsCatalog(),
        apiListTtsVendors(),
      ]);
      if (llmCatRes.status === "fulfilled") {
        setLlmCatalog(mergeLlmCatalog(llmCatRes.value));
      }
      if (llmListRes.status === "fulfilled") {
        setLlmVendors(llmListRes.value);
      }
      if (ttsCatRes.status === "fulfilled") {
        setTtsCatalog(mergeTtsCatalog(ttsCatRes.value.presets));
        setMacosNative(ttsCatRes.value.macos_native);
      }
      if (ttsListRes.status === "fulfilled") {
        setTtsVendors(ttsListRes.value.vendors);
        setMacosNative(ttsListRes.value.macos_native);
        setCacheStats(ttsListRes.value.public_cache_stats);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllInfra();
  }, [loadAllInfra]);

  const handleProbeSavedLlm = async (vendor: LlmVendorInstance) => {
    setBannerAlert(null);
    try {
      const res = await apiProbeLlmVendor({ vendor_id: vendor.id });
      if (!res.ok) {
        setBannerAlert({
          kind: "err",
          text: `${vendor.display_name} 连通测试失败：${res.error_detail || "上游未就绪"}`,
        });
        return;
      }
      setBannerAlert({
        kind: "ok",
        text: `${vendor.display_name}（${res.model_id}）连通正常 · 耗时 ${res.latency_ms} ms · 回复「${res.sample_reply}」 · 单次预估费用 ${res.estimated_cost.currency} ${res.estimated_cost.amount.toFixed(6)}`,
      });
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    }
  };

  const handleAuditionSavedTts = async (vendor: TtsVendorInstance) => {
    setBannerAlert(null);
    setAuditionAudioUrl(null);
    try {
      const voiceId = vendor.voice_map.HOST_PRIMARY || undefined;
      const res = await apiAuditionTtsVoice({
        vendor_id: vendor.id,
        mode: "vendor",
        voice_id: voiceId,
        text: "当前正在试听已配置语音合成供应商的主持人默认音色。",
        cache_domain: "PUBLIC",
      });
      if (!res.ok) {
        setBannerAlert({
          kind: "err",
          text: `${vendor.display_name} 试听失败：${res.error_detail || "上游语音合成异常"}`,
        });
        return;
      }
      setAuditionAudioUrl({
        label: `${vendor.display_name}（音色 ${res.voice_used}，时长 ${res.duration_ms} ms，耗时 ${res.tts_latency_ms} ms）`,
        url: resolveAuditionPlayableUrl(res),
        cacheHit: res.cache_hit === true,
      });
      void loadAllInfra();
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    }
  };

  const neuralTtsList = ttsVendors.filter((v) => v.vendor_category === "NEURAL_TTS");
  const llmTtsList = ttsVendors.filter((v) => v.vendor_category === "LLM_TTS");

  const categoryOptions: ReadonlyArray<SegmentedOption<InfraCategoryTab>> = [
    { value: "llm", label: "大模型", count: llmVendors.length },
    { value: "neural_tts", label: "神经语音合成", count: neuralTtsList.length },
    { value: "llm_tts", label: "大模型原生语音", count: llmTtsList.length },
    { value: "macos_cache", label: "本机语音与缓存池", count: cacheStats.entry_count },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium tracking-tight text-ink">基础设施管理</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            分类维护已接入的大模型、语音合成服务、本机离线语音与公开共享音频缓存池。
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => {
            void loadAllInfra();
          }}
        >
          <RefreshCw
            aria-hidden="true"
            className={`size-3.5 ${loading ? "motion-safe:animate-spin" : ""}`}
          />
          刷新服务列表
        </Button>
      </div>

      <div>
        <AppleSegmented
          layoutId="infra-category-switch"
          ariaLabel="基础设施资源类别分段切换"
          value={activeCategory}
          options={categoryOptions}
          onValueChange={setActiveCategory}
        />
      </div>

      {bannerAlert && (
        <Alert variant={bannerAlert.kind === "err" ? "destructive" : "default"}>
          <AlertTitle>{bannerAlert.kind === "err" ? "连接异常提示" : "连通测试结果"}</AlertTitle>
          <AlertDescription className="break-all">{bannerAlert.text}</AlertDescription>
        </Alert>
      )}

      {auditionAudioUrl && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rule bg-card px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium">在线试听就绪：{auditionAudioUrl.label}</span>
            {auditionAudioUrl.cacheHit && <Badge variant="default">缓存命中</Badge>}
          </div>
          <audio controls autoPlay src={auditionAudioUrl.url} className="h-8">
            <track kind="captions" />
          </audio>
        </div>
      )}

      {activeCategory === "llm" && (
        <LlmVendorsCard
          llmVendors={llmVendors}
          onAdd={() => {
            setEditingLlm(null);
            setLlmDialogOpen(true);
          }}
          onProbe={(v) => {
            void handleProbeSavedLlm(v);
          }}
          onEdit={(v) => {
            setEditingLlm(v);
            setLlmDialogOpen(true);
          }}
          onDelete={(v) => {
            void apiDeleteLlmVendor(v.id).then(loadAllInfra);
          }}
        />
      )}

      {activeCategory === "neural_tts" && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">神经语音合成供应商</CardTitle>
                <CardDescription>
                  管理火山引擎、MiniMax、OpenAI、ElevenLabs 及自定义神经语音服务。
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingTts(null);
                  setTtsDefaultCategory("NEURAL_TTS");
                  setTtsDialogOpen(true);
                }}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                新增神经语音
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <TtsVendorSubTable
              vendors={neuralTtsList}
              llmVendors={llmVendors}
              emptyText="尚未添加神经语音供应商，点击右上角「新增神经语音」从模板或自定义配置添加。"
              onAudition={(v) => {
                void handleAuditionSavedTts(v);
              }}
              onEdit={(v) => {
                setEditingTts(v);
                setTtsDefaultCategory("NEURAL_TTS");
                setTtsDialogOpen(true);
              }}
              onDelete={(v) => {
                void apiDeleteTtsVendor(v.id).then(loadAllInfra);
              }}
            />
          </CardContent>
        </Card>
      )}

      {activeCategory === "llm_tts" && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">大模型原生语音供应商</CardTitle>
                <CardDescription>
                  管理支持直接输出音频的原生语音模型，可共享同区域已配置的大模型密钥。
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setEditingTts(null);
                  setTtsDefaultCategory("LLM_TTS");
                  setTtsDialogOpen(true);
                }}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                新增原生语音
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <TtsVendorSubTable
              vendors={llmTtsList}
              llmVendors={llmVendors}
              emptyText="尚未添加大模型原生语音供应商，点击右上角「新增原生语音」添加。"
              onAudition={(v) => {
                void handleAuditionSavedTts(v);
              }}
              onEdit={(v) => {
                setEditingTts(v);
                setTtsDefaultCategory("LLM_TTS");
                setTtsDialogOpen(true);
              }}
              onDelete={(v) => {
                void apiDeleteTtsVendor(v.id).then(loadAllInfra);
              }}
            />
          </CardContent>
        </Card>
      )}

      {activeCategory === "macos_cache" && (
        <MacosAndCachePanel
          macosNative={macosNative}
          cacheStats={cacheStats}
          onCacheStatsUpdated={setCacheStats}
        />
      )}

      <LlmVendorDialog
        open={llmDialogOpen}
        onOpenChange={setLlmDialogOpen}
        catalog={llmCatalog}
        editingVendor={editingLlm}
        onSaved={() => {
          void loadAllInfra();
        }}
      />

      <TtsVendorDialog
        open={ttsDialogOpen}
        onOpenChange={setTtsDialogOpen}
        defaultCategory={ttsDefaultCategory}
        catalog={ttsCatalog}
        llmVendors={llmVendors}
        editingVendor={editingTts}
        onSaved={() => {
          void loadAllInfra();
        }}
      />
    </div>
  );
}

function LlmVendorsCard({
  llmVendors,
  onAdd,
  onProbe,
  onEdit,
  onDelete,
}: {
  llmVendors: readonly LlmVendorInstance[];
  onAdd: () => void;
  onProbe: (v: LlmVendorInstance) => void;
  onEdit: (v: LlmVendorInstance) => void;
  onDelete: (v: LlmVendorInstance) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">
            大模型供应商（用于选片编导、跨语种译制与提示词对比优化）
          </CardTitle>
          <Button type="button" size="sm" onClick={onAdd}>
            <Plus aria-hidden="true" className="size-3.5" />
            新增大模型
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {llmVendors.length === 0 ? (
          <div className="rounded-md bg-paper-2 py-8 text-center text-xs text-ink-muted">
            当前尚未添加大模型供应商，点击右上角「新增大模型」从预设模板或自定义配置添加。
          </div>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="px-1.5">状态</TableHead>
                <TableHead className="px-1.5">名称与模型</TableHead>
                <TableHead className="px-1.5">区域与接口</TableHead>
                <TableHead className="px-1.5">计费标准</TableHead>
                <TableHead className="px-1.5">生成参数</TableHead>
                <TableHead className="px-1.5">密钥状态</TableHead>
                <TableHead className="px-1.5 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {llmVendors.map((v) => (
                <TableRow key={v.id}>
                  <TableCell className="px-1.5 py-2">
                    <Badge variant={v.enabled ? "cool" : "secondary"} className="text-[11px]">
                      <span className="measured">
                        {v.enabled ? `优先级 ${v.priority}` : "已停用"}
                      </span>
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[200px] px-1.5 py-2 whitespace-normal">
                    <div className="font-medium leading-snug text-ink">{v.display_name}</div>
                    <div className="measured text-[11px] text-ink-muted break-all">
                      {v.model_id}
                    </div>
                  </TableCell>
                  <TableCell className="px-1.5 py-2 text-[11px]">
                    <div>{REGION_LABELS[v.region]}</div>
                    <div className="text-ink-muted">{LLM_PROTOCOL_LABELS[v.protocol]}</div>
                  </TableCell>
                  <TableCell className="measured px-1.5 py-2 text-[11px] whitespace-normal">
                    {v.billing.billing_mode === "PER_1M_TOKENS"
                      ? `${v.billing.currency} ${v.billing.input_price_per_1m_tokens} / ${v.billing.output_price_per_1m_tokens}（百万 Token）`
                      : `${v.billing.currency} ${v.billing.price_per_call} / 次`}
                  </TableCell>
                  <TableCell className="px-1.5 py-2 text-[11px] text-ink-muted whitespace-normal">
                    随机度 <span className="measured">{v.inference_params.temperature}</span> · 上限{" "}
                    <span className="measured">{v.inference_params.max_tokens}</span> ·{" "}
                    {THINKING_MODE_LABELS[v.inference_params.thinking_mode]}
                  </TableCell>
                  <TableCell className="measured px-1.5 py-2 text-[11px]">
                    {v.has_api_key ? v.masked_key_preview : "未配置"}
                  </TableCell>
                  <TableCell className="px-1.5 py-2 text-right">
                    <div className="inline-flex items-center gap-0.5">
                      <Button type="button" variant="outline" size="xs" onClick={() => onProbe(v)}>
                        <Activity aria-hidden="true" className="size-3" />
                        连通测试
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`编辑 ${v.display_name}`}
                        onClick={() => onEdit(v)}
                      >
                        <Edit3 className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`删除 ${v.display_name}`}
                        onClick={() => onDelete(v)}
                      >
                        <Trash2 className="size-3.5 text-destructive" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function TtsVendorSubTable({
  vendors,
  llmVendors,
  emptyText,
  onAudition,
  onEdit,
  onDelete,
}: {
  vendors: readonly TtsVendorInstance[];
  llmVendors: readonly LlmVendorInstance[];
  emptyText: string;
  onAudition: (v: TtsVendorInstance) => void;
  onEdit: (v: TtsVendorInstance) => void;
  onDelete: (v: TtsVendorInstance) => void;
}) {
  if (vendors.length === 0) {
    return (
      <div className="rounded-md bg-paper-2 py-8 text-center text-xs text-ink-muted">
        {emptyText}
      </div>
    );
  }
  return (
    <Table className="text-xs">
      <TableHeader>
        <TableRow>
          <TableHead className="px-1.5">状态</TableHead>
          <TableHead className="px-1.5">名称与模型</TableHead>
          <TableHead className="px-1.5">区域与计费</TableHead>
          <TableHead className="px-1.5">密钥状态</TableHead>
          <TableHead className="px-1.5 text-right">操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {vendors.map((v) => (
          <TableRow key={v.id}>
            <TableCell className="px-1.5 py-2">
              <Badge variant={v.enabled ? "default" : "secondary"} className="text-[11px]">
                {v.enabled ? `优先级 ${v.priority}` : "已停用"}
              </Badge>
            </TableCell>
            <TableCell className="max-w-[200px] px-1.5 py-2 whitespace-normal">
              <div className="text-xs font-medium leading-snug">{v.display_name}</div>
              <div className="font-mono text-[11px] text-muted-foreground break-all">
                {v.model_id}
              </div>
            </TableCell>
            <TableCell className="px-1.5 py-2 text-[11px] tabular-nums whitespace-normal">
              <div>{REGION_LABELS[v.region]}</div>
              <div className="text-muted-foreground">
                <span className="measured">
                  {v.billing.currency} {v.billing.price_rate}
                </span>
                （{TTS_BILLING_MODE_LABELS[v.billing.billing_mode]}）
              </div>
            </TableCell>
            <TableCell className="px-1.5 py-2 text-[11px] whitespace-normal">
              {v.linked_llm_vendor_id
                ? `共享 ${resolveLinkedLlmDisplayName(v.linked_llm_vendor_id, llmVendors)}`
                : v.has_api_key
                  ? v.masked_key_preview
                  : "未配置"}
            </TableCell>
            <TableCell className="px-1.5 py-2 text-right">
              <div className="inline-flex items-center gap-0.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => onAudition(v)}
                >
                  <Volume2 className="mr-1 size-3" />
                  试听
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="size-7 p-0"
                  aria-label={`编辑 ${v.display_name}`}
                  onClick={() => onEdit(v)}
                >
                  <Edit3 className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="size-7 p-0"
                  aria-label={`删除 ${v.display_name}`}
                  onClick={() => onDelete(v)}
                >
                  <Trash2 className="size-3.5 text-destructive" />
                </Button>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
