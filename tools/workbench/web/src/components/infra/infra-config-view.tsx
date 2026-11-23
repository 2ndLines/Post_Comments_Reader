import { LlmVendorDialog } from "@/components/infra/llm-vendor-dialog";
import { MacosAndCachePanel } from "@/components/infra/macos-and-cache-panel";
import { TtsVendorDialog } from "@/components/infra/tts-vendor-dialog";
import { AppleSegmented, type SegmentedOption } from "@/components/shared/apple-segmented";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableNumCell,
  TableNumHead,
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
  apiSaveLlmVendor,
  apiSaveTtsVendor,
} from "@/lib/api-client";
import { FALLBACK_LLM_PRESETS, FALLBACK_TTS_PRESETS } from "@/lib/fallback-catalogs";
import { formatBytes, resolveAuditionPlayableUrl } from "@/lib/formatters";
import {
  LLM_PROTOCOL_LABELS,
  LLM_ROLE_LABELS,
  REGION_LABELS,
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
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Edit3,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
  Volume2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type InfraCategoryTab = "llm" | "neural_tts" | "llm_tts" | "macos_cache";

interface VendorCheckRecord {
  readonly ok: boolean;
  readonly summary: string;
}

interface PendingDeleteVendor {
  readonly kind: "llm" | "tts";
  readonly id: string;
  readonly displayName: string;
  readonly modelId: string;
}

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

function sortVendorsByActivePriority<T extends { enabled: boolean; priority: number }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    if (a.enabled !== b.enabled) {
      return a.enabled ? -1 : 1;
    }
    return a.priority - b.priority;
  });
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
    if (item.region === "CN-Region") {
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

function InfraReadinessStrip(props: {
  llmVendors: readonly LlmVendorInstance[];
  ttsVendors: readonly TtsVendorInstance[];
  macosNative: MacosNativeStatus;
  cacheStats: PublicAudioCacheStats;
  activeCategory: InfraCategoryTab;
  onSelectCategory: (tab: InfraCategoryTab) => void;
}) {
  const llmStat = countReadyByRegion(props.llmVendors);
  const ttsStat = countReadyByRegion(props.ttsVendors);
  const ttsActive = props.activeCategory === "neural_tts" || props.activeCategory === "llm_tts";

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <button
        type="button"
        onClick={() => props.onSelectCategory("llm")}
        className={`rounded-[10px] border p-3.5 text-left transition-colors ${
          props.activeCategory === "llm"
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

function DeleteVendorConfirmDialog(props: {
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
          <DialogTitle>确认删除供应商配置</DialogTitle>
          <DialogDescription>
            删除后将永久移除「{props.target?.displayName}」（模型 {props.target?.modelId}
            ）及其存储密钥，且无法恢复。若仅需临时停用，建议使用列表行内的开关直接停用。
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

function VendorProbeStatusBadge({ check }: { check: VendorCheckRecord | undefined }) {
  if (!check) {
    return null;
  }
  return (
    <div className="mt-1 flex items-center gap-1 text-[10px]">
      {check.ok ? (
        <span className="inline-flex items-center gap-1 text-ok">
          <CheckCircle2 aria-hidden="true" className="size-3" />
          <span className="measured">{check.summary}</span>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-bad">
          <AlertTriangle aria-hidden="true" className="size-3" />
          <span>{check.summary}</span>
        </span>
      )}
    </div>
  );
}

function VendorKeyCell(props: {
  enabled: boolean;
  hasApiKey: boolean;
  maskedKey: string;
  linkedLabel?: string;
}) {
  if (props.enabled && !props.hasApiKey && !props.linkedLabel) {
    return (
      <Badge variant="warn" className="text-[10px]">
        缺少密钥
      </Badge>
    );
  }
  if (props.linkedLabel) {
    return (
      <Badge variant="outline" className="text-[10px]">
        共享 {props.linkedLabel}
      </Badge>
    );
  }
  if (props.hasApiKey) {
    return <span className="measured text-ink-2">{props.maskedKey}</span>;
  }
  return <span className="text-ink-muted">未配置</span>;
}

function LlmVendorRow(props: {
  vendor: LlmVendorInstance;
  isProbing: boolean;
  isToggling: boolean;
  check: VendorCheckRecord | undefined;
  onToggleEnabled: (enabled: boolean) => void;
  onProbe: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
}) {
  const { vendor: v } = props;
  const billingText =
    v.billing.billing_mode === "PER_1M_TOKENS"
      ? `${v.billing.currency} ${v.billing.input_price_per_1m_tokens} / ${v.billing.output_price_per_1m_tokens}（百万 Token）`
      : `${v.billing.currency} ${v.billing.price_per_call} / 次`;

  return (
    <TableRow className={v.enabled ? "" : "opacity-60"}>
      <TableCell className="px-1.5 py-2">
        <div className="flex items-center gap-2">
          <Switch
            checked={v.enabled}
            disabled={props.isToggling}
            aria-label={`启用或停用 ${v.display_name}`}
            onCheckedChange={props.onToggleEnabled}
          />
          <span className="measured text-[11px] text-ink-muted">
            {v.enabled ? `P${v.priority}` : "停用"}
          </span>
        </div>
      </TableCell>
      <TableCell className="max-w-[230px] px-1.5 py-2 whitespace-normal">
        <div className="font-medium leading-snug text-ink">{v.display_name}</div>
        <div className="measured text-[11px] text-ink-muted break-all">
          {v.model_id} · {LLM_PROTOCOL_LABELS[v.protocol]}
        </div>
        <VendorProbeStatusBadge check={props.check} />
      </TableCell>
      <TableCell className="px-1.5 py-2 text-[11px] whitespace-normal">
        <div className="font-medium text-ink-2">{REGION_LABELS[v.region]}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {v.roles.map((role) => (
            <Badge key={role} variant="outline" className="text-[10px]">
              {LLM_ROLE_LABELS[role] ?? role}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableNumCell className="px-1.5 py-2 text-[11px] whitespace-normal text-ink-2">
        {billingText}
      </TableNumCell>
      <TableCell className="px-1.5 py-2 text-[11px]">
        <VendorKeyCell
          enabled={v.enabled}
          hasApiKey={v.has_api_key}
          maskedKey={v.masked_key_preview}
        />
      </TableCell>
      <TableCell className="px-1.5 py-2 text-right">
        <div className="inline-flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.isProbing}
            onClick={props.onProbe}
          >
            <Activity aria-hidden="true" className="size-3" />
            {props.isProbing ? "检测中…" : "连通测试"}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`更多操作 ${v.display_name}`}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={props.onEdit}>
                <Edit3 aria-hidden="true" />
                编辑配置
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => props.onToggleEnabled(!v.enabled)}>
                <RefreshCw aria-hidden="true" />
                {v.enabled ? "停用该模型" : "启用该模型"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={props.onRequestDelete}>
                <Trash2 aria-hidden="true" />
                删除配置
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}

function LlmVendorsCard(props: {
  llmVendors: readonly LlmVendorInstance[];
  probingIds: ReadonlySet<string>;
  togglingId: string | null;
  batchProbing: boolean;
  checkMap: Readonly<Record<string, VendorCheckRecord>>;
  onAdd: () => void;
  onBatchProbe: () => void;
  onToggleEnabled: (v: LlmVendorInstance, enabled: boolean) => void;
  onProbe: (v: LlmVendorInstance) => void;
  onEdit: (v: LlmVendorInstance) => void;
  onRequestDelete: (v: LlmVendorInstance) => void;
}) {
  const ordered = sortVendorsByActivePriority(props.llmVendors);
  const enabledCount = ordered.filter((v) => v.enabled).length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">大模型供应商</CardTitle>
            <CardDescription>
              用于选片编导、跨语种译制与提示词对比优化；行内可直接启停或检测连通性。
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {enabledCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={props.batchProbing}
                onClick={props.onBatchProbe}
              >
                <Activity aria-hidden="true" className="size-3.5" />
                {props.batchProbing ? "正在批量检测…" : `批量检测已启用（${enabledCount}）`}
              </Button>
            )}
            <Button type="button" size="sm" onClick={props.onAdd}>
              <Plus aria-hidden="true" className="size-3.5" />
              新增大模型
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {ordered.length === 0 ? (
          <div className="rounded-md bg-paper-2 py-8 text-center text-xs text-ink-muted">
            当前尚未添加大模型供应商，点击右上角「新增大模型」从预设模板或自定义配置添加。
          </div>
        ) : (
          <Table className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="w-24 px-1.5">启用 / 顺序</TableHead>
                <TableHead className="px-1.5">名称与模型</TableHead>
                <TableHead className="px-1.5">区域与角色</TableHead>
                <TableNumHead className="px-1.5">计费标准</TableNumHead>
                <TableHead className="px-1.5">密钥状态</TableHead>
                <TableHead className="px-1.5 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ordered.map((v) => (
                <LlmVendorRow
                  key={v.id}
                  vendor={v}
                  isProbing={props.probingIds.has(v.id)}
                  isToggling={props.togglingId === v.id}
                  check={props.checkMap[v.id]}
                  onToggleEnabled={(checked) => props.onToggleEnabled(v, checked)}
                  onProbe={() => props.onProbe(v)}
                  onEdit={() => props.onEdit(v)}
                  onRequestDelete={() => props.onRequestDelete(v)}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function TtsVendorRow(props: {
  vendor: TtsVendorInstance;
  llmVendors: readonly LlmVendorInstance[];
  isAuditioning: boolean;
  isToggling: boolean;
  check: VendorCheckRecord | undefined;
  onToggleEnabled: (enabled: boolean) => void;
  onAudition: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
}) {
  const { vendor: v } = props;
  const linkedLabel = v.linked_llm_vendor_id
    ? resolveLinkedLlmDisplayName(v.linked_llm_vendor_id, props.llmVendors)
    : undefined;

  return (
    <TableRow className={v.enabled ? "" : "opacity-60"}>
      <TableCell className="px-1.5 py-2">
        <div className="flex items-center gap-2">
          <Switch
            checked={v.enabled}
            disabled={props.isToggling}
            aria-label={`启用或停用 ${v.display_name}`}
            onCheckedChange={props.onToggleEnabled}
          />
          <span className="measured text-[11px] text-ink-muted">
            {v.enabled ? `P${v.priority}` : "停用"}
          </span>
        </div>
      </TableCell>
      <TableCell className="max-w-[230px] px-1.5 py-2 whitespace-normal">
        <div className="text-xs font-medium leading-snug text-ink">{v.display_name}</div>
        <div className="measured text-[11px] text-ink-muted break-all">{v.model_id}</div>
        <VendorProbeStatusBadge check={props.check} />
      </TableCell>
      <TableNumCell className="px-1.5 py-2 text-[11px] whitespace-normal">
        <div className="font-sans font-medium text-ink-2">{REGION_LABELS[v.region]}</div>
        <div className="text-ink-muted">
          <span>
            {v.billing.currency} {v.billing.price_rate}
          </span>
          （{TTS_BILLING_MODE_LABELS[v.billing.billing_mode]}）
        </div>
      </TableNumCell>
      <TableCell className="px-1.5 py-2 text-[11px] whitespace-normal">
        <VendorKeyCell
          enabled={v.enabled}
          hasApiKey={v.has_api_key}
          maskedKey={v.masked_key_preview}
          linkedLabel={linkedLabel}
        />
      </TableCell>
      <TableCell className="px-1.5 py-2 text-right">
        <div className="inline-flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={props.isAuditioning}
            onClick={props.onAudition}
          >
            <Volume2 aria-hidden="true" className="size-3" />
            {props.isAuditioning ? "试听中…" : "试听"}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`更多操作 ${v.display_name}`}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={props.onEdit}>
                <Edit3 aria-hidden="true" />
                编辑配置
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => props.onToggleEnabled(!v.enabled)}>
                <RefreshCw aria-hidden="true" />
                {v.enabled ? "停用该供应商" : "启用该供应商"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={props.onRequestDelete}>
                <Trash2 aria-hidden="true" />
                删除配置
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}

function TtsVendorSubTable(props: {
  vendors: readonly TtsVendorInstance[];
  llmVendors: readonly LlmVendorInstance[];
  emptyText: string;
  auditioningId: string | null;
  togglingId: string | null;
  checkMap: Readonly<Record<string, VendorCheckRecord>>;
  onToggleEnabled: (v: TtsVendorInstance, enabled: boolean) => void;
  onAudition: (v: TtsVendorInstance) => void;
  onEdit: (v: TtsVendorInstance) => void;
  onRequestDelete: (v: TtsVendorInstance) => void;
}) {
  const ordered = sortVendorsByActivePriority(props.vendors);

  if (ordered.length === 0) {
    return (
      <div className="rounded-md bg-paper-2 py-8 text-center text-xs text-ink-muted">
        {props.emptyText}
      </div>
    );
  }

  return (
    <Table className="text-xs">
      <TableHeader>
        <TableRow>
          <TableHead className="w-24 px-1.5">启用 / 顺序</TableHead>
          <TableHead className="px-1.5">名称与模型</TableHead>
          <TableNumHead className="px-1.5">区域与计费</TableNumHead>
          <TableHead className="px-1.5">密钥状态</TableHead>
          <TableHead className="px-1.5 text-right">操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ordered.map((v) => (
          <TtsVendorRow
            key={v.id}
            vendor={v}
            llmVendors={props.llmVendors}
            isAuditioning={props.auditioningId === v.id}
            isToggling={props.togglingId === v.id}
            check={props.checkMap[v.id]}
            onToggleEnabled={(checked) => props.onToggleEnabled(v, checked)}
            onAudition={() => props.onAudition(v)}
            onEdit={() => props.onEdit(v)}
            onRequestDelete={() => props.onRequestDelete(v)}
          />
        ))}
      </TableBody>
    </Table>
  );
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
        text: `大模型批量巡检完成：${passed} / ${enabledList.length} 个已启用供应商连通正常。`,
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
      if (pendingDelete.kind === "llm") {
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
    { value: "llm", label: "大模型", count: llmVendors.length },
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
            查看全链路服务就绪状态，分类维护大模型、语音合成、本机离线语音与公开共享音频缓存池。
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

      {activeCategory === "llm" && (
        <LlmVendorsCard
          llmVendors={llmVendors}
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
              emptyText="尚未添加神经语音供应商，点击右上角「新增神经语音」从模板或自定义配置添加。"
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
