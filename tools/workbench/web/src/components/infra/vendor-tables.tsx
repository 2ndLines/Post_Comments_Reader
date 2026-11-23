import type { VendorCheckRecord } from "@/components/infra/infra-readiness";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableRowsSkeleton } from "@/components/ui/skeleton";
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
  LLM_PROTOCOL_LABELS,
  LLM_ROLE_LABELS,
  REGION_LABELS,
  TTS_BILLING_MODE_LABELS,
  formatVendorHumanName,
} from "@/lib/ui-labels";
import type { LlmVendorInstance, TtsVendorInstance } from "@/types/workbench";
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

export function LlmVendorsCard(props: {
  llmVendors: readonly LlmVendorInstance[];
  loading: boolean;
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
        {props.loading && ordered.length === 0 ? (
          <TableRowsSkeleton rows={3} />
        ) : ordered.length === 0 ? (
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

export function TtsVendorSubTable(props: {
  vendors: readonly TtsVendorInstance[];
  llmVendors: readonly LlmVendorInstance[];
  loading?: boolean;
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

  if (props.loading && ordered.length === 0) {
    return <TableRowsSkeleton rows={3} />;
  }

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
