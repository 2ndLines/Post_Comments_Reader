import type { ComplianceModerationRecord } from "@/lib/sample-admin-state.ts";
import type { AdminRole, RegionCode } from "@pcr/contracts";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DetailDrawer,
  ResourceTable,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { ShieldAlert } from "lucide-react";
import { useMemo, useState } from "react";

export interface ComplianceViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly interceptions: readonly ComplianceModerationRecord[];
  readonly complaints: readonly ComplianceModerationRecord[];
}

function buildComplianceColumns(): readonly ColumnDef<ComplianceModerationRecord, unknown>[] {
  return [
    {
      accessorKey: "record_id",
      header: "记录 ID",
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-ink">{row.original.record_id}</span>
      ),
    },
    {
      accessorKey: "category",
      header: "合规类别",
      cell: ({ row }) => <Badge variant="warn">{row.original.category}</Badge>,
    },
    {
      accessorKey: "content_sha256",
      header: "内容摘要（SHA-256）",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink-2">
          {row.original.content_sha256.slice(0, 20)}...
        </span>
      ),
    },
    {
      accessorKey: "decision",
      header: "处置结论",
      cell: ({ row }) => <Badge variant="outline">{row.original.decision}</Badge>,
    },
  ];
}

export function ComplianceView({
  activeRole,
  regionCode,
  interceptions,
  complaints,
}: ComplianceViewProps) {
  const [selectedRecord, setSelectedRecord] = useState<ComplianceModerationRecord | null>(null);
  const columns = useMemo(() => buildComplianceColumns(), []);

  if (regionCode !== "CN-Region") {
    return (
      <Card data-view="compliance" data-compliance-lock="ADMIN_REGION_MISMATCH">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-warn" aria-hidden="true" />
            <CardTitle>区域隔离锁定（ADMIN_REGION_MISMATCH）</CardTitle>
          </div>
          <Badge variant="warn">仅适用于 CN-Region</Badge>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-ink-2">
            合规拦截审计与国内用户投诉队列仅适用于中国大陆隔离区（CN-Region），当前区域{" "}
            <span className="font-mono font-semibold">{regionCode}</span> 不可加载任何合规明细数据。
          </p>
        </CardContent>
      </Card>
    );
  }

  if (activeRole !== "compliance") {
    return (
      <Card data-view="compliance" data-compliance-lock="ROLE_SEPARATION_VIOLATION">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-bad" aria-hidden="true" />
            <CardTitle>角色隔离阻断（ROLE_SEPARATION_VIOLATION）</CardTitle>
          </div>
          <Badge variant="destructive">仅 compliance 角色可访问</Badge>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-ink-2">
            严格职责分离策略已激活：即使当前角色为{" "}
            <span className="font-mono font-semibold">{activeRole}</span>（包括{" "}
            <span className="font-mono">owner</span>），亦禁止在未显式切换至{" "}
            <span className="font-mono font-semibold">compliance</span> 角色并通过 Passkey
            重验前查看合规拦截或投诉记录。
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div data-view="compliance" data-compliance-unlocked="true" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>CN-Region 合规拦截记录</CardTitle>
            <CardDescription>仅展示摘要与处置结论，严禁明文展示原帖与评论正文。</CardDescription>
          </div>
          <Badge variant="ok">compliance 隔离上下文已激活</Badge>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={interceptions}
            columns={columns}
            searchPlaceholder="按记录 ID 或处置结论筛选..."
            emptyMessage="当前暂无合规拦截记录。"
            onRowClick={setSelectedRecord}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>CN-Region 用户投诉受理队列</CardTitle>
            <CardDescription>关联公共缓存下架禁读工作流，全程只追加留痕。</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <ResourceTable
            data={complaints}
            columns={columns}
            searchPlaceholder="按投诉记录 ID 筛选..."
            emptyMessage="当前暂无待处理用户投诉。"
            onRowClick={setSelectedRecord}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedRecord !== null}
        title={selectedRecord ? `合规记录 · ${selectedRecord.record_id}` : ""}
        subtitle="CN-Region 合规专属只读视图"
        onClose={() => setSelectedRecord(null)}
      >
        {selectedRecord ? (
          <dl className="space-y-3 text-xs">
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">类别 / 处置结论</dt>
              <dd className="mt-1 font-mono text-ink">
                {selectedRecord.category} · {selectedRecord.decision}
              </dd>
            </div>
            <div className="rounded-lg border border-rule bg-paper p-3">
              <dt className="text-ink-muted">内容 SHA-256</dt>
              <dd className="mt-1 font-mono break-all text-ink">{selectedRecord.content_sha256}</dd>
            </div>
          </dl>
        ) : null}
      </DetailDrawer>
    </div>
  );
}
