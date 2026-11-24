import { AttachModelDialog } from "@/components/infra/attach-model-dialog";
import {
  DeleteVendorConfirmDialog,
  type InfraCategoryTab,
  InfraReadinessStrip,
  type PendingDeleteVendor,
  type VendorCheckRecord,
} from "@/components/infra/infra-readiness";
import { LlmVendorDialog } from "@/components/infra/llm-vendor-dialog";
import { MacosAndCachePanel } from "@/components/infra/macos-and-cache-panel";
import { ProviderAccountDialog } from "@/components/infra/provider-account-dialog";
import { ProviderCenterPanel } from "@/components/infra/provider-center-panel";
import { TtsVendorDialog } from "@/components/infra/tts-vendor-dialog";
import { LlmVendorsCard, TtsVendorSubTable } from "@/components/infra/vendor-tables";
import { AppleSegmented, type SegmentedOption } from "@/components/shared/apple-segmented";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  WorkbenchApiError,
  apiAuditionTtsVoice,
  apiDeleteLlmVendor,
  apiDeleteProviderAccount,
  apiDeleteTtsVendor,
  apiDiscoverProviderModels,
  apiFetchLlmCatalog,
  apiFetchProviderHub,
  apiFetchTtsCatalog,
  apiListLlmVendors,
  apiListTtsVendors,
  apiProbeLlmVendor,
  apiSaveLlmVendor,
  apiSaveTtsVendor,
} from "@/lib/api-client";
import { FALLBACK_LLM_PRESETS, FALLBACK_TTS_PRESETS } from "@/lib/fallback-catalogs";
import { resolveAuditionPlayableUrl } from "@/lib/formatters";
import { useUrlQueryParam } from "@/lib/url-state";
import type {
  LlmCatalogPreset,
  LlmVendorInstance,
  MacosNativeStatus,
  ModelCapabilityKind,
  ProviderAccountView,
  PublicAudioCacheStats,
  StoredModelMetadata,
  TtsCatalogPreset,
  TtsVendorCategory,
  TtsVendorInstance,
  UnifiedVendorCatalogEntry,
} from "@/types/workbench";
import { Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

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

const VALID_INFRA_TABS: readonly InfraCategoryTab[] = [
  "providers",
  "llm",
  "neural_tts",
  "llm_tts",
  "macos_cache",
];

interface AttachDialogState {
  open: boolean;
  provider: ProviderAccountView | null;
  capability: ModelCapabilityKind;
  editingLlm: LlmVendorInstance | null;
  editingTts: TtsVendorInstance | null;
}

export function InfraConfigView() {
  const [activeCategory, setActiveCategory] = useUrlQueryParam(
    "infra_tab",
    VALID_INFRA_TABS,
    "providers",
  );
  const [catalogVendors, setCatalogVendors] = useState<UnifiedVendorCatalogEntry[]>([]);
  const [providers, setProviders] = useState<ProviderAccountView[]>([]);
  const [storedModels, setStoredModels] = useState<StoredModelMetadata[]>([]);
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
  const [discoveringProviderId, setDiscoveringProviderId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [probingIds, setProbingIds] = useState<Set<string>>(new Set());
  const [batchProbing, setBatchProbing] = useState(false);
  const [auditioningId, setAuditioningId] = useState<string | null>(null);
  const [checkMap, setCheckMap] = useState<Record<string, VendorCheckRecord>>({});
  const [bannerAlert, setBannerAlert] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [auditionAudioUrl, setAuditionAudioUrl] = useState<{
    label: string;
    url: string;
    cacheHit: boolean;
  } | null>(null);

  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ProviderAccountView | null>(null);
  const [attachState, setAttachState] = useState<AttachDialogState>({
    open: false,
    provider: null,
    capability: "llm",
    editingLlm: null,
    editingTts: null,
  });

  const [llmDialogOpen, setLlmDialogOpen] = useState(false);
  const [editingLlm, setEditingLlm] = useState<LlmVendorInstance | null>(null);
  const [ttsDialogOpen, setTtsDialogOpen] = useState(false);
  const [ttsDefaultCategory, setTtsDefaultCategory] = useState<TtsVendorCategory>("NEURAL_TTS");
  const [editingTts, setEditingTts] = useState<TtsVendorInstance | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteVendor | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAllInfra = useCallback(async () => {
    setLoading(true);
    try {
      const [hubRes, llmCatRes, llmListRes, ttsCatRes, ttsListRes] = await Promise.allSettled([
        apiFetchProviderHub(),
        apiFetchLlmCatalog(),
        apiListLlmVendors(),
        apiFetchTtsCatalog(),
        apiListTtsVendors(),
      ]);
      if (hubRes.status === "fulfilled") {
        setCatalogVendors(hubRes.value.catalog_vendors);
        setProviders(hubRes.value.providers);
        setStoredModels(hubRes.value.stored_models);
      }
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

  const handleDiscoverProviderModels = async (provider: ProviderAccountView) => {
    setDiscoveringProviderId(provider.id);
    setBannerAlert(null);
    try {
      const res = await apiDiscoverProviderModels(provider.id);
      setStoredModels(res.stored_models);
      setBannerAlert({
        kind: res.ok ? "ok" : "err",
        text: res.ok
          ? res.notice ||
            `「${provider.display_name}」已同步 ${res.discovered_count} 个模型并写入本地模型库。`
          : `「${provider.display_name}」模型同步失败：${res.error_detail || "上游未返回模型列表"}`,
      });
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    } finally {
      setDiscoveringProviderId(null);
    }
  };

  const probeSingleLlm = async (
    vendor: LlmVendorInstance,
    showBanner: boolean,
  ): Promise<boolean> => {
    setProbingIds((prev) => new Set(prev).add(vendor.id));
    try {
      const res = await apiProbeLlmVendor({ vendor_id: vendor.id });
      if (!res.ok) {
        const msg = res.error_detail || "上游未就绪";
        setCheckMap((prev) => ({ ...prev, [vendor.id]: { ok: false, summary: "连通失败" } }));
        if (showBanner) {
          setBannerAlert({ kind: "err", text: `${vendor.display_name} 连通测试失败：${msg}` });
        }
        return false;
      }
      setCheckMap((prev) => ({
        ...prev,
        [vendor.id]: { ok: true, summary: `连通正常 · ${res.latency_ms} ms` },
      }));
      if (showBanner) {
        setBannerAlert({
          kind: "ok",
          text: `${vendor.display_name}（${res.model_id}）连通正常 · 耗时 ${res.latency_ms} ms · 单次预估 ${res.estimated_cost.currency} ${res.estimated_cost.amount.toFixed(6)}`,
        });
      }
      return true;
    } catch (err) {
      setCheckMap((prev) => ({ ...prev, [vendor.id]: { ok: false, summary: "请求异常" } }));
      if (showBanner) {
        setBannerAlert({ kind: "err", text: formatInfraError(err) });
      }
      return false;
    } finally {
      setProbingIds((prev) => {
        const next = new Set(prev);
        next.delete(vendor.id);
        return next;
      });
    }
  };

  const handleBatchProbeLlm = async () => {
    const enabledList = llmVendors.filter((v) => v.enabled);
    if (enabledList.length === 0) {
      return;
    }
    setBatchProbing(true);
    setBannerAlert(null);
    try {
      const results = await Promise.all(enabledList.map((v) => probeSingleLlm(v, false)));
      const passed = results.filter(Boolean).length;
      setBannerAlert({
        kind: passed === enabledList.length ? "ok" : "err",
        text: `大模型批量巡检完成：${passed} / ${enabledList.length} 个已启用模型连通正常。`,
      });
    } finally {
      setBatchProbing(false);
    }
  };

  const handleToggleLlmEnabled = async (vendor: LlmVendorInstance, nextEnabled: boolean) => {
    setTogglingId(vendor.id);
    setBannerAlert(null);
    try {
      const saved = await apiSaveLlmVendor({
        id: vendor.id,
        ...(vendor.provider_id ? { provider_id: vendor.provider_id } : {}),
        preset_vendor_key: vendor.preset_vendor_key,
        display_name: vendor.display_name,
        region: vendor.region,
        protocol: vendor.protocol,
        base_url: vendor.base_url,
        model_id: vendor.model_id,
        enabled: nextEnabled,
        priority: vendor.priority,
        roles: vendor.roles,
        timeout_ms: vendor.timeout_ms,
        billing: vendor.billing,
        inference_params: vendor.inference_params,
        ...(vendor.supported_languages ? { supported_languages: vendor.supported_languages } : {}),
      });
      setLlmVendors((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggleTtsEnabled = async (vendor: TtsVendorInstance, nextEnabled: boolean) => {
    setTogglingId(vendor.id);
    setBannerAlert(null);
    try {
      const saved = await apiSaveTtsVendor({
        id: vendor.id,
        ...(vendor.provider_id ? { provider_id: vendor.provider_id } : {}),
        preset_vendor_key: vendor.preset_vendor_key,
        vendor_category: vendor.vendor_category,
        display_name: vendor.display_name,
        region: vendor.region,
        protocol: vendor.protocol,
        base_url: vendor.base_url,
        ...(vendor.app_id ? { app_id: vendor.app_id } : {}),
        ...(vendor.group_id ? { group_id: vendor.group_id } : {}),
        model_id: vendor.model_id,
        enabled: nextEnabled,
        priority: vendor.priority,
        timeout_ms: vendor.timeout_ms,
        billing: vendor.billing,
        linked_llm_vendor_id: vendor.linked_llm_vendor_id,
        voice_map: vendor.voice_map,
        ...(vendor.supported_languages ? { supported_languages: vendor.supported_languages } : {}),
      });
      setTtsVendors((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    } finally {
      setTogglingId(null);
    }
  };

  const handleAuditionSavedTts = async (vendor: TtsVendorInstance) => {
    setAuditioningId(vendor.id);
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
        setCheckMap((prev) => ({ ...prev, [vendor.id]: { ok: false, summary: "试听异常" } }));
        setBannerAlert({
          kind: "err",
          text: `${vendor.display_name} 试听失败：${res.error_detail || "上游语音合成异常"}`,
        });
        return;
      }
      setCheckMap((prev) => ({
        ...prev,
        [vendor.id]: { ok: true, summary: `试听正常 · ${res.tts_latency_ms} ms` },
      }));
      setAuditionAudioUrl({
        label: `${vendor.display_name}（音色 ${res.voice_used}，时长 ${res.duration_ms} ms，耗时 ${res.tts_latency_ms} ms）`,
        url: resolveAuditionPlayableUrl(res),
        cacheHit: res.cache_hit === true,
      });
      void loadAllInfra();
    } catch (err) {
      setCheckMap((prev) => ({ ...prev, [vendor.id]: { ok: false, summary: "试听异常" } }));
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    } finally {
      setAuditioningId(null);
    }
  };

  const handleConfirmDeleteVendor = async () => {
    if (!pendingDelete) {
      return;
    }
    setDeleting(true);
    setBannerAlert(null);
    try {
      if (pendingDelete.kind === "provider") {
        await apiDeleteProviderAccount(pendingDelete.id);
      } else if (pendingDelete.kind === "llm") {
        await apiDeleteLlmVendor(pendingDelete.id);
      } else {
        await apiDeleteTtsVendor(pendingDelete.id);
      }
      setPendingDelete(null);
      await loadAllInfra();
    } catch (err) {
      setBannerAlert({ kind: "err", text: formatInfraError(err) });
    } finally {
      setDeleting(false);
    }
  };

  const neuralTtsList = ttsVendors.filter((v) => v.vendor_category === "NEURAL_TTS");
  const llmTtsList = ttsVendors.filter((v) => v.vendor_category === "LLM_TTS");

  const categoryOptions: ReadonlyArray<SegmentedOption<InfraCategoryTab>> = [
    { value: "providers", label: "厂商与模型中心", count: providers.length },
    { value: "llm", label: "大模型明细", count: llmVendors.length },
    { value: "neural_tts", label: "神经语音合成", count: neuralTtsList.length },
    { value: "llm_tts", label: "大模型原生语音", count: llmTtsList.length },
    { value: "macos_cache", label: "本机语音与缓存池", count: cacheStats.entry_count },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-ink">基础设施管理</h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-muted">
            统一管理厂商凭证与专项模型元数据库（Base
            URL、音色、语种与计价），同时提供本机离线语音与公开音频缓存池监控。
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
          刷新服务状态
        </Button>
      </div>

      <InfraReadinessStrip
        llmVendors={llmVendors}
        ttsVendors={ttsVendors}
        macosNative={macosNative}
        cacheStats={cacheStats}
        activeCategory={activeCategory}
        onSelectCategory={setActiveCategory}
      />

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
          <AlertTitle>{bannerAlert.kind === "err" ? "服务异常提示" : "巡检结果"}</AlertTitle>
          <AlertDescription className="break-all">{bannerAlert.text}</AlertDescription>
        </Alert>
      )}

      {auditionAudioUrl && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-ok/30 bg-ok-soft/50 px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium text-ink">在线试听就绪：{auditionAudioUrl.label}</span>
            {auditionAudioUrl.cacheHit && <Badge variant="ok">缓存命中</Badge>}
          </div>
          <audio controls autoPlay src={auditionAudioUrl.url} className="h-8">
            <track kind="captions" />
          </audio>
        </div>
      )}

      {activeCategory === "providers" && (
        <ProviderCenterPanel
          providers={providers}
          storedModels={storedModels}
          llmVendors={llmVendors}
          ttsVendors={ttsVendors}
          loading={loading}
          discoveringProviderId={discoveringProviderId}
          probingIds={probingIds}
          batchProbing={batchProbing}
          auditioningId={auditioningId}
          togglingId={togglingId}
          checkMap={checkMap}
          onAddProvider={() => {
            setEditingProvider(null);
            setProviderDialogOpen(true);
          }}
          onEditProvider={(p) => {
            setEditingProvider(p);
            setProviderDialogOpen(true);
          }}
          onDeleteProvider={(p, modelCount) =>
            setPendingDelete({
              kind: "provider",
              id: p.id,
              displayName: p.display_name,
              modelId: `${modelCount} 个挂载模型`,
            })
          }
          onDiscoverProvider={(p) => {
            void handleDiscoverProviderModels(p);
          }}
          onAttachModel={(p, cap) =>
            setAttachState({
              open: true,
              provider: p,
              capability: cap,
              editingLlm: null,
              editingTts: null,
            })
          }
          onEditAttachedLlm={(p, m) =>
            setAttachState({
              open: true,
              provider: p,
              capability: "llm",
              editingLlm: m,
              editingTts: null,
            })
          }
          onEditAttachedTts={(p, m) =>
            setAttachState({
              open: true,
              provider: p,
              capability: "tts",
              editingLlm: null,
              editingTts: m,
            })
          }
          onEditLegacyLlm={(m) => {
            setEditingLlm(m);
            setLlmDialogOpen(true);
          }}
          onEditLegacyTts={(m) => {
            setEditingTts(m);
            setTtsDefaultCategory(m.vendor_category);
            setTtsDialogOpen(true);
          }}
          onAddLegacyLlm={() => {
            setEditingLlm(null);
            setLlmDialogOpen(true);
          }}
          onBatchProbeLlm={() => {
            void handleBatchProbeLlm();
          }}
          onToggleLlm={(m, next) => {
            void handleToggleLlmEnabled(m, next);
          }}
          onToggleTts={(m, next) => {
            void handleToggleTtsEnabled(m, next);
          }}
          onProbeLlm={(m) => {
            setBannerAlert(null);
            void probeSingleLlm(m, true);
          }}
          onAuditionTts={(m) => {
            void handleAuditionSavedTts(m);
          }}
          onDeleteLlm={(m) =>
            setPendingDelete({
              kind: "llm",
              id: m.id,
              displayName: m.display_name,
              modelId: m.model_id,
            })
          }
          onDeleteTts={(m) =>
            setPendingDelete({
              kind: "tts",
              id: m.id,
              displayName: m.display_name,
              modelId: m.model_id,
            })
          }
        />
      )}

      {activeCategory === "llm" && (
        <LlmVendorsCard
          llmVendors={llmVendors}
          loading={loading}
          probingIds={probingIds}
          togglingId={togglingId}
          batchProbing={batchProbing}
          checkMap={checkMap}
          onAdd={() => {
            setEditingLlm(null);
            setLlmDialogOpen(true);
          }}
          onBatchProbe={() => {
            void handleBatchProbeLlm();
          }}
          onToggleEnabled={(v, enabled) => {
            void handleToggleLlmEnabled(v, enabled);
          }}
          onProbe={(v) => {
            setBannerAlert(null);
            void probeSingleLlm(v, true);
          }}
          onEdit={(v) => {
            setEditingLlm(v);
            setLlmDialogOpen(true);
          }}
          onRequestDelete={(v) =>
            setPendingDelete({
              kind: "llm",
              id: v.id,
              displayName: v.display_name,
              modelId: v.model_id,
            })
          }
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
              loading={loading}
              emptyText="尚未添加神经语音供应商，建议优先在「厂商与模型中心」挂载，或点击右上角单独添加。"
              auditioningId={auditioningId}
              togglingId={togglingId}
              checkMap={checkMap}
              onToggleEnabled={(v, enabled) => {
                void handleToggleTtsEnabled(v, enabled);
              }}
              onAudition={(v) => {
                void handleAuditionSavedTts(v);
              }}
              onEdit={(v) => {
                setEditingTts(v);
                setTtsDefaultCategory("NEURAL_TTS");
                setTtsDialogOpen(true);
              }}
              onRequestDelete={(v) =>
                setPendingDelete({
                  kind: "tts",
                  id: v.id,
                  displayName: v.display_name,
                  modelId: v.model_id,
                })
              }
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
                  管理支持直接输出音频的原生语音模型（如千问 Qwen3-TTS /
                  Qwen-Audio-3.1、DeepSeek、Gemini）。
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
              loading={loading}
              emptyText="尚未添加大模型原生语音供应商，建议在「厂商与模型中心」选择对应厂商并挂载语音模型。"
              auditioningId={auditioningId}
              togglingId={togglingId}
              checkMap={checkMap}
              onToggleEnabled={(v, enabled) => {
                void handleToggleTtsEnabled(v, enabled);
              }}
              onAudition={(v) => {
                void handleAuditionSavedTts(v);
              }}
              onEdit={(v) => {
                setEditingTts(v);
                setTtsDefaultCategory("LLM_TTS");
                setTtsDialogOpen(true);
              }}
              onRequestDelete={(v) =>
                setPendingDelete({
                  kind: "tts",
                  id: v.id,
                  displayName: v.display_name,
                  modelId: v.model_id,
                })
              }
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

      <DeleteVendorConfirmDialog
        target={pendingDelete}
        deleting={deleting}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => {
          void handleConfirmDeleteVendor();
        }}
      />

      <ProviderAccountDialog
        open={providerDialogOpen}
        onOpenChange={setProviderDialogOpen}
        catalogVendors={catalogVendors}
        editingProvider={editingProvider}
        onSaved={() => {
          void loadAllInfra();
        }}
      />

      <AttachModelDialog
        open={attachState.open}
        onOpenChange={(open) => setAttachState((prev) => ({ ...prev, open }))}
        provider={attachState.provider}
        initialCapability={attachState.capability}
        storedModels={storedModels}
        editingLlm={attachState.editingLlm}
        editingTts={attachState.editingTts}
        onStoredModelsUpdated={setStoredModels}
        onSaved={() => {
          void loadAllInfra();
        }}
      />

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
