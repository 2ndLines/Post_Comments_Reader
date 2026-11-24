import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes } from "@/lib/formatters";
import type {
  LlmVendorInstance,
  MacosNativeStatus,
  PublicAudioCacheStats,
  TtsVendorInstance,
} from "@/types/workbench";

export type InfraCategoryTab = "providers" | "neural_tts" | "macos_cache";

export interface VendorCheckRecord {
  readonly ok: boolean;
  readonly summary: string;
}

export interface PendingDeleteVendor {
  readonly kind: "provider" | "llm" | "tts";
  readonly id: string;
  readonly displayName: string;
  readonly modelId: string;
}

function countReadyByRegion<
  T extends {
    enabled: boolean;
    region: string;
    has_api_key: boolean;
    linked_llm_vendor_id?: string | null;
  },
>(
  items: readonly T[],
): { enabled: number; cnReady: number; globalReady: number; missingKey: number } {
  let enabled = 0;
  let cnReady = 0;
  let globalReady = 0;
  let missingKey = 0;
  for (const item of items) {
    if (!item.enabled) {
      continue;
    }
    enabled += 1;
    const hasKey = item.has_api_key || Boolean(item.linked_llm_vendor_id);
    if (!hasKey) {
      missingKey += 1;
    }
    if (item.region === "ALL-Regions") {
      cnReady += 1;
      globalReady += 1;
    } else if (item.region === "CN-Region") {
      cnReady += 1;
    } else {
      globalReady += 1;
    }
  }
  return { enabled, cnReady, globalReady, missingKey };
}

function ReadinessBadge(props: {
  missingKey: number;
  enabled: number;
  emptyLabel: string;
}) {
  if (props.missingKey > 0) {
    return (
      <Badge variant="warn" className="text-[10px]">
        {props.missingKey} 项缺密钥
      </Badge>
    );
  }
  return (
    <Badge variant={props.enabled > 0 ? "ok" : "secondary"} className="text-[10px]">
      {props.enabled > 0 ? "已就绪" : props.emptyLabel}
    </Badge>
  );
}

export function InfraReadinessStrip(props: {
  llmVendors: readonly LlmVendorInstance[];
  ttsVendors: readonly TtsVendorInstance[];
  macosNative: MacosNativeStatus;
  cacheStats: PublicAudioCacheStats;
  activeCategory: InfraCategoryTab;
  onSelectCategory: (tab: InfraCategoryTab) => void;
}) {
  const llmStat = countReadyByRegion(props.llmVendors);
  const ttsStat = countReadyByRegion(props.ttsVendors);
  const ttsActive = props.activeCategory === "neural_tts";

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <button
        type="button"
        onClick={() => props.onSelectCategory("providers")}
        className={`rounded-[10px] border p-3.5 text-left transition-colors ${
          props.activeCategory === "providers"
            ? "border-cool/45 bg-cool-soft/35"
            : "border-rule bg-surface hover:bg-paper-2/60"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>大模型可用状态</span>
          <ReadinessBadge
            missingKey={llmStat.missingKey}
            enabled={llmStat.enabled}
            emptyLabel="未配置"
          />
        </div>
        <div className="measured mt-1.5 text-base font-semibold text-ink">
          {llmStat.enabled} / {props.llmVendors.length} 已启用
        </div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          中国内地 {llmStat.cnReady} · 海外通用 {llmStat.globalReady}
        </div>
      </button>

      <button
        type="button"
        onClick={() => props.onSelectCategory("neural_tts")}
        className={`rounded-[10px] border p-3.5 text-left transition-colors ${
          ttsActive
            ? "border-cool/45 bg-cool-soft/35"
            : "border-rule bg-surface hover:bg-paper-2/60"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>云端语音合成状态</span>
          <ReadinessBadge
            missingKey={ttsStat.missingKey}
            enabled={ttsStat.enabled}
            emptyLabel="仅本机兜底"
          />
        </div>
        <div className="measured mt-1.5 text-base font-semibold text-ink">
          {ttsStat.enabled} / {props.ttsVendors.length} 已启用
        </div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          中国内地 {ttsStat.cnReady} · 海外通用 {ttsStat.globalReady}
        </div>
      </button>

      <button
        type="button"
        onClick={() => props.onSelectCategory("macos_cache")}
        className={`rounded-[10px] border p-3.5 text-left transition-colors ${
          props.activeCategory === "macos_cache"
            ? "border-cool/45 bg-cool-soft/35"
            : "border-rule bg-surface hover:bg-paper-2/60"
        }`}
      >
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>本机离线语音</span>
          <Badge variant={props.macosNative.available ? "ok" : "secondary"} className="text-[10px]">
            {props.macosNative.available ? "可用" : "未启用"}
          </Badge>
        </div>
        <div className="measured mt-1.5 text-base font-semibold text-ink">
          {props.macosNative.total_voices} 种系统音色
        </div>
        <div className="mt-0.5 text-[11px] text-ink-muted">免费版与配额耗尽兜底</div>
      </button>

      <button
        type="button"
        onClick={() => props.onSelectCategory("macos_cache")}
        className="rounded-[10px] border border-rule bg-surface p-3.5 text-left transition-colors hover:bg-paper-2/60"
      >
        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>公开共享音频缓存</span>
          <span className="measured font-medium text-cool">
            命中 {props.cacheStats.hit_rate_pct.toFixed(1)}%
          </span>
        </div>
        <div className="measured mt-1.5 text-base font-semibold text-ink">
          {props.cacheStats.entry_count} 条片段
        </div>
        <div className="measured mt-0.5 text-[11px] text-ink-muted">
          占用 {formatBytes(props.cacheStats.total_bytes)}
        </div>
      </button>
    </div>
  );
}

export function DeleteVendorConfirmDialog(props: {
  target: PendingDeleteVendor | null;
  deleting: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={props.target !== null}
      onOpenChange={(open) => {
        if (!open) {
          props.onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {props.target?.kind === "provider" ? "确认删除厂商凭证" : "确认删除模型配置"}
          </DialogTitle>
          <DialogDescription>
            {props.target?.kind === "provider"
              ? `删除后将永久移除厂商「${props.target.displayName}」及其存储密钥，并同步清理该厂商下挂载的所有模型（${props.target.modelId}）。该操作无法恢复。`
              : `删除后将永久移除「${props.target?.displayName}」（模型 ${props.target?.modelId}）及其存储密钥，且无法恢复。若仅需临时停用，建议使用行内开关直接停用。`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={props.deleting} onClick={props.onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={props.deleting}
            onClick={props.onConfirm}
          >
            {props.deleting ? "正在删除…" : "确认删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
