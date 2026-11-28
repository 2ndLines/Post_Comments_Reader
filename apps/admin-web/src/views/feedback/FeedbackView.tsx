import { type AdminTranslator, getAdminRoleLabel } from "@/i18n/labels.ts";
import { ADMIN_COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { FEEDBACK_ZH_CN } from "@/i18n/zh-CN/feedback.ts";
import type { AdminMessageKey } from "@/i18n/zh-CN/index.ts";
import type {
  AdminFeedbackItem,
  AdminFeedbackUpdateRequest,
  AdminRole,
  FeedbackStatus,
  RegionCode,
} from "@pcr/contracts";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DetailDrawer,
  ResourceTable,
  useT,
} from "@pcr/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { ShieldAlert } from "lucide-react";
import { useMemo, useState } from "react";

const FEEDBACK_DICT = { ...ADMIN_COMMON_ZH_CN, ...FEEDBACK_ZH_CN } as const;

const FEEDBACK_STATUS_OPTIONS: readonly FeedbackStatus[] = ["OPEN", "IN_PROGRESS", "CLOSED"];

const FEEDBACK_STATUS_LABEL_KEY: Readonly<Record<FeedbackStatus, AdminMessageKey>> = {
  OPEN: "feedback.status.OPEN",
  IN_PROGRESS: "feedback.status.IN_PROGRESS",
  CLOSED: "feedback.status.CLOSED",
};

export const SAMPLE_FEEDBACK_ITEMS: readonly AdminFeedbackItem[] = [
  {
    feedback_id: "fbk_cn_20261128_01",
    region_code: "CN-Region",
    support_code: "SUP-CN-904218",
    content: "切到下一章偶发延迟，复现帖 https://example.com/p/101 请帮忙看看。",
    app_version: "2.6.0",
    os_version: "18.2",
    recent_task_ids: ["tsk_cn_001", "tsk_cn_002"],
    status: "OPEN",
    internal_note: null,
    external_ticket_ref: null,
    repro_url_redacted: false,
    created_at_epoch_ms: 1_760_000_000_000,
    updated_at_epoch_ms: 1_760_000_000_000,
  },
  {
    feedback_id: "fbk_gl_20261128_01",
    region_code: "Global-Region",
    support_code: "SUP-GL-551209",
    content: "希望支持在播放选项里一键调整更多语速档位。",
    app_version: "2.6.0",
    os_version: "18.3",
    recent_task_ids: ["tsk_gl_009"],
    status: "IN_PROGRESS",
    internal_note: "已纳入版本迭代评估",
    external_ticket_ref: "TKT-3102",
    repro_url_redacted: false,
    created_at_epoch_ms: 1_759_990_000_000,
    updated_at_epoch_ms: 1_759_995_000_000,
  },
];

export interface FeedbackFilterCriteria {
  readonly status: FeedbackStatus | "ALL";
  readonly supportCode: string;
  readonly taskId: string;
}

export interface FeedbackUpdateValidationResult {
  readonly valid: boolean;
  readonly message?: string;
}

export interface FeedbackViewProps {
  readonly activeRole: AdminRole;
  readonly regionCode: RegionCode;
  readonly items: readonly AdminFeedbackItem[];
  readonly onUpdateFeedback: (feedbackId: string, payload: AdminFeedbackUpdateRequest) => void;
  readonly onJumpToSupportLookup?: (supportCode: string) => void;
}

export function canAccessFeedbackView(role: AdminRole): boolean {
  return role === "ops" || role === "owner";
}

export function getFeedbackStatusLabel(t: AdminTranslator, status: FeedbackStatus): string {
  return t(FEEDBACK_STATUS_LABEL_KEY[status]);
}

export function filterFeedbackItems(
  items: readonly AdminFeedbackItem[],
  regionCode: RegionCode,
  criteria: FeedbackFilterCriteria,
): readonly AdminFeedbackItem[] {
  const supportNeedle = criteria.supportCode.trim();
  const taskNeedle = criteria.taskId.trim();
  return items
    .filter((item) => item.region_code === regionCode)
    .filter((item) => criteria.status === "ALL" || item.status === criteria.status)
    .filter((item) => supportNeedle.length === 0 || item.support_code === supportNeedle)
    .filter((item) => taskNeedle.length === 0 || item.recent_task_ids.includes(taskNeedle))
    .sort((a, b) => b.created_at_epoch_ms - a.created_at_epoch_ms);
}

export function validateFeedbackUpdateInput(reason: string): FeedbackUpdateValidationResult {
  if (reason.trim().length < 2) {
    return { valid: false, message: FEEDBACK_ZH_CN["feedback.form_reason_error"] };
  }
  return { valid: true };
}

function statusBadgeVariant(status: FeedbackStatus): "warn" | "outline" | "ok" {
  if (status === "OPEN") {
    return "warn";
  }
  if (status === "IN_PROGRESS") {
    return "outline";
  }
  return "ok";
}

function buildFeedbackColumns(
  t: AdminTranslator,
): readonly ColumnDef<AdminFeedbackItem, unknown>[] {
  return [
    {
      accessorKey: "feedback_id",
      header: t("feedback.col_id"),
      cell: ({ row }) => (
        <span className="font-mono text-xs font-medium text-ink">{row.original.feedback_id}</span>
      ),
    },
    {
      accessorKey: "support_code",
      header: t("feedback.col_support_code"),
      cell: ({ row }) => (
        <span className="font-mono text-xs text-ink-2">
          {row.original.support_code ?? t("feedback.erased_account")}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: t("feedback.col_status"),
      cell: ({ row }) => (
        <Badge variant={statusBadgeVariant(row.original.status)}>
          {getFeedbackStatusLabel(t, row.original.status)}
        </Badge>
      ),
    },
    {
      id: "version",
      header: t("feedback.col_version"),
      cell: ({ row }) => (
        <span className="font-mono text-xs tabular-nums text-ink-2">
          {row.original.app_version} / {row.original.os_version}
        </span>
      ),
    },
    {
      id: "task_count",
      header: t("feedback.col_tasks"),
      cell: ({ row }) => (
        <span className="font-mono text-xs tabular-nums text-ink-2">
          {row.original.recent_task_ids.length}
        </span>
      ),
    },
    {
      accessorKey: "created_at_epoch_ms",
      header: t("feedback.col_created"),
      cell: ({ row }) => (
        <span className="font-mono text-[11px] tabular-nums text-ink-2">
          {row.original.created_at_epoch_ms}
        </span>
      ),
    },
  ];
}

interface FeedbackFilterBarProps {
  readonly t: AdminTranslator;
  readonly criteria: FeedbackFilterCriteria;
  readonly onChange: (next: FeedbackFilterCriteria) => void;
}

function FeedbackFilterBar({ t, criteria, onChange }: FeedbackFilterBarProps) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
        {t("feedback.filter_status")}
        <select
          aria-label={t("feedback.filter_status")}
          value={criteria.status}
          onChange={(e) =>
            onChange({ ...criteria, status: e.target.value as FeedbackStatus | "ALL" })
          }
          className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
        >
          <option value="ALL">{t("feedback.filter_status_all")}</option>
          {FEEDBACK_STATUS_OPTIONS.map((status) => (
            <option key={status} value={status}>
              {getFeedbackStatusLabel(t, status)}
            </option>
          ))}
        </select>
      </label>

      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
        {t("feedback.filter_support_code")}
        <input
          type="text"
          value={criteria.supportCode}
          placeholder={t("feedback.filter_support_code_placeholder")}
          onChange={(e) => onChange({ ...criteria, supportCode: e.target.value })}
          className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
        />
      </label>

      <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-ink-2">
        {t("feedback.filter_task_id")}
        <input
          type="text"
          value={criteria.taskId}
          placeholder={t("feedback.filter_task_id_placeholder")}
          onChange={(e) => onChange({ ...criteria, taskId: e.target.value })}
          className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
        />
      </label>
    </div>
  );
}

interface FeedbackDetailPanelProps {
  readonly t: AdminTranslator;
  readonly item: AdminFeedbackItem;
  readonly onUpdateFeedback: (feedbackId: string, payload: AdminFeedbackUpdateRequest) => void;
  readonly onJumpToSupportLookup?: (supportCode: string) => void;
}

function FeedbackDetailPanel({
  t,
  item,
  onUpdateFeedback,
  onJumpToSupportLookup,
}: FeedbackDetailPanelProps) {
  const [nextStatus, setNextStatus] = useState<FeedbackStatus>(item.status);
  const [internalNote, setInternalNote] = useState(item.internal_note ?? "");
  const [externalTicketRef, setExternalTicketRef] = useState(item.external_ticket_ref ?? "");
  const [redactReproUrl, setRedactReproUrl] = useState(false);
  const [reason, setReason] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  function handleSubmit() {
    const check = validateFeedbackUpdateInput(reason);
    if (!check.valid) {
      setFormError(check.message ?? t("feedback.form_reason_error"));
      return;
    }
    setFormError(null);
    onUpdateFeedback(item.feedback_id, {
      status: nextStatus,
      internal_note: internalNote.trim().length > 0 ? internalNote.trim() : null,
      external_ticket_ref: externalTicketRef.trim().length > 0 ? externalTicketRef.trim() : null,
      ...(redactReproUrl ? { redact_repro_url: true } : {}),
      reason: reason.trim(),
    });
    setReason("");
    setRedactReproUrl(false);
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="rounded-lg border border-rule bg-paper p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-ink-muted">{t("feedback.detail_content")}</span>
          {item.repro_url_redacted ? (
            <Badge variant="ok">{t("feedback.url_redacted_badge")}</Badge>
          ) : null}
        </div>
        <p className="mt-1.5 whitespace-pre-wrap text-ink">{item.content}</p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-rule bg-paper p-3">
          <div className="text-ink-muted">{t("feedback.detail_support_code")}</div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="font-mono text-ink">
              {item.support_code ?? t("feedback.erased_account")}
            </span>
            {item.support_code && onJumpToSupportLookup ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onJumpToSupportLookup(item.support_code ?? "")}
              >
                {t("feedback.action_jump_support")}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="rounded-lg border border-rule bg-paper p-3">
          <div className="text-ink-muted">{t("feedback.detail_versions")}</div>
          <div className="mt-1 font-mono text-ink">
            {item.app_version} / {item.os_version}
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-rule bg-paper p-3">
        <div className="text-ink-muted">{t("feedback.detail_tasks")}</div>
        {item.recent_task_ids.length === 0 ? (
          <div className="mt-1 text-ink-2">{t("feedback.detail_no_tasks")}</div>
        ) : (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {item.recent_task_ids.map((taskId) => (
              <li
                key={taskId}
                className="rounded border border-rule-2 bg-surface px-2 py-0.5 font-mono text-[11px] text-ink"
              >
                {taskId}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-3 rounded-lg border border-rule bg-surface p-3">
        <div className="font-medium text-ink">{t("feedback.form_title")}</div>

        <label className="flex flex-col gap-1 text-ink-2">
          {t("feedback.form_status")}
          <select
            aria-label={t("feedback.form_status")}
            value={nextStatus}
            onChange={(e) => setNextStatus(e.target.value as FeedbackStatus)}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
          >
            {FEEDBACK_STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {getFeedbackStatusLabel(t, status)}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-ink-2">
          {t("feedback.form_internal_note")}
          <textarea
            rows={3}
            value={internalNote}
            placeholder={t("feedback.form_internal_note_placeholder")}
            onChange={(e) => setInternalNote(e.target.value)}
            className="rounded-[8px] border border-rule-2 bg-paper p-2 text-xs text-ink"
          />
        </label>

        <label className="flex flex-col gap-1 text-ink-2">
          {t("feedback.form_external_ticket")}
          <input
            type="text"
            value={externalTicketRef}
            placeholder={t("feedback.form_external_ticket_placeholder")}
            onChange={(e) => setExternalTicketRef(e.target.value)}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 font-mono text-xs text-ink"
          />
        </label>

        <label className="flex items-center gap-2 text-ink-2">
          <input
            type="checkbox"
            checked={redactReproUrl}
            onChange={(e) => setRedactReproUrl(e.target.checked)}
          />
          <span>{t("feedback.form_redact_url")}</span>
        </label>

        <label className="flex flex-col gap-1 text-ink-2">
          {t("feedback.form_reason")}
          <input
            type="text"
            value={reason}
            placeholder={t("feedback.form_reason_placeholder")}
            onChange={(e) => setReason(e.target.value)}
            className="h-8 rounded-[8px] border border-rule-2 bg-paper px-2.5 text-xs text-ink"
          />
        </label>

        {formError ? (
          <div className="rounded border border-bad/30 bg-bad-soft px-2.5 py-1.5 text-bad">
            {formError}
          </div>
        ) : null}

        <Button size="sm" onClick={handleSubmit}>
          {t("feedback.form_submit")}
        </Button>
      </div>
    </div>
  );
}

export function FeedbackView({
  activeRole,
  regionCode,
  items,
  onUpdateFeedback,
  onJumpToSupportLookup,
}: FeedbackViewProps) {
  const t = useT(FEEDBACK_DICT) as AdminTranslator;
  const [criteria, setCriteria] = useState<FeedbackFilterCriteria>({
    status: "ALL",
    supportCode: "",
    taskId: "",
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const columns = useMemo(() => buildFeedbackColumns(t), [t]);
  const filteredItems = useMemo(
    () => filterFeedbackItems(items, regionCode, criteria),
    [items, regionCode, criteria],
  );
  const selectedItem = useMemo(
    () => filteredItems.find((row) => row.feedback_id === selectedId) ?? null,
    [filteredItems, selectedId],
  );

  if (!canAccessFeedbackView(activeRole)) {
    return (
      <Card data-view="feedback" data-feedback-lock="ADMIN_RBAC_FORBIDDEN">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-bad" aria-hidden="true" />
            <CardTitle>{t("feedback.role_lock_title")}</CardTitle>
          </div>
          <Badge variant="destructive">{t("feedback.role_lock_badge")}</Badge>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-ink-2">
            {t("feedback.role_lock_body", { 当前角色: getAdminRoleLabel(activeRole) })}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div data-view="feedback" data-feedback-unlocked="true" className="min-w-0 space-y-5">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>{t("feedback.title")}</CardTitle>
            <CardDescription>{t("feedback.description")}</CardDescription>
          </div>
          <Badge variant="outline">
            {t("feedback.count_badge", { 数量: filteredItems.length })}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <FeedbackFilterBar t={t} criteria={criteria} onChange={setCriteria} />
          <ResourceTable
            data={filteredItems}
            columns={columns}
            searchPlaceholder={t("feedback.search_placeholder")}
            emptyMessage={t("feedback.empty")}
            onRowClick={(row) => setSelectedId(row.feedback_id)}
          />
        </CardContent>
      </Card>

      <DetailDrawer
        open={selectedItem !== null}
        title={selectedItem ? t("feedback.drawer_title", { 编号: selectedItem.feedback_id }) : ""}
        subtitle={t("feedback.drawer_subtitle")}
        onClose={() => setSelectedId(null)}
      >
        {selectedItem ? (
          <FeedbackDetailPanel
            key={selectedItem.feedback_id}
            t={t}
            item={selectedItem}
            onUpdateFeedback={onUpdateFeedback}
            {...(onJumpToSupportLookup ? { onJumpToSupportLookup } : {})}
          />
        ) : null}
      </DetailDrawer>
    </div>
  );
}
