import type { AdminFeedbackItem, AdminRole, FeedbackStatus } from "@pcr/contracts";
import type { AdminTranslator } from "@/i18n/labels.ts";
import type { AdminMessageKey } from "@/i18n/zh-CN/index.ts";

export const FEEDBACK_STATUS_LABEL_KEY: Readonly<Record<FeedbackStatus, AdminMessageKey>> = {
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

export function canAccessFeedbackView(role: AdminRole): boolean {
  return role === "ops" || role === "owner";
}

export function getFeedbackStatusLabel(t: AdminTranslator, status: FeedbackStatus): string {
  return t(FEEDBACK_STATUS_LABEL_KEY[status]);
}
