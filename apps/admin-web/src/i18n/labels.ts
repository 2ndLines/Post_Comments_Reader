import type {
  AdminRole,
  CallerSource,
  IncidentSeverity,
  IncidentStatus,
  PublicCacheDenylistReason,
  QuotaLedgerStage,
  RegionCode,
  RuntimeEmergencyFlagKey,
  TargetLanguageCode,
  TierCode,
} from "@pcr/contracts";
import { ADMIN_ROLE_LABELS, formatTranslationTemplate, REGION_LABELS } from "@pcr/ui";
import { ADMIN_ZH_CN_MESSAGES, type AdminMessageKey } from "@/i18n/zh-CN/index.ts";

export type AdminTranslator = (
  key: AdminMessageKey,
  params?: Readonly<Record<string, string | number>>,
) => string;

export function translateAdminMessage(
  key: AdminMessageKey,
  params?: Readonly<Record<string, string | number>>,
): string {
  return formatTranslationTemplate(ADMIN_ZH_CN_MESSAGES[key], params);
}

export function getRegionLabel(regionCode: RegionCode): string {
  return REGION_LABELS[regionCode];
}

export function getAdminRoleLabel(role: AdminRole): string {
  return ADMIN_ROLE_LABELS[role];
}

const TIER_KEY_MAP: Readonly<Record<TierCode, AdminMessageKey>> = {
  FREE: "tier.FREE",
  PLUS: "tier.PLUS",
  PRO: "tier.PRO",
};

export function getTierLabel(t: AdminTranslator, tier: TierCode): string {
  return t(TIER_KEY_MAP[tier]);
}

const LANG_KEY_MAP: Readonly<Partial<Record<TargetLanguageCode, AdminMessageKey>>> = {
  "zh-CN": "lang.zh-CN",
  "en-US": "lang.en-US",
  "ja-JP": "lang.ja-JP",
};

export function getTargetLangLabel(t: AdminTranslator, lang: TargetLanguageCode): string {
  const key = LANG_KEY_MAP[lang] ?? "lang.other";
  return t(key);
}

const STAGE_KEY_MAP: Readonly<Record<QuotaLedgerStage, AdminMessageKey>> = {
  grant: "stage.grant",
  text: "stage.text",
  tts: "stage.tts",
  cache_hit: "stage.cache_hit",
  compensation: "stage.compensation",
  period_reset: "stage.period_reset",
  refund: "stage.refund",
};

export function getQuotaStageLabel(t: AdminTranslator, stage: QuotaLedgerStage): string {
  return t(STAGE_KEY_MAP[stage]);
}

const CALLER_KEY_MAP: Readonly<Partial<Record<CallerSource, AdminMessageKey>>> = {
  client_stream_tts: "caller.client_stream_tts",
  client_stream_plan: "caller.client_stream_plan",
};

export function getCallerSourceLabel(t: AdminTranslator, source: CallerSource): string {
  const key = CALLER_KEY_MAP[source] ?? "caller.other";
  return t(key);
}

const FLAG_KEY_MAP: Readonly<Record<RuntimeEmergencyFlagKey, AdminMessageKey>> = {
  cloud_degrade_active: "flag.cloud_degrade_active",
  charge_shared_cache_hit: "flag.charge_shared_cache_hit",
  disable_primary_tts: "flag.disable_primary_tts",
  disable_hedged_tts: "flag.disable_hedged_tts",
  pause_new_streams: "flag.pause_new_streams",
};

export function getRuntimeFlagLabel(t: AdminTranslator, flagKey: RuntimeEmergencyFlagKey): string {
  return t(FLAG_KEY_MAP[flagKey]);
}

const SEVERITY_KEY_MAP: Readonly<Record<IncidentSeverity, AdminMessageKey>> = {
  P0: "severity.P0",
  P1: "severity.P1",
  P2: "severity.P2",
};

export function getSeverityLabel(t: AdminTranslator, severity: IncidentSeverity): string {
  return t(SEVERITY_KEY_MAP[severity]);
}

const INCIDENT_STATUS_KEY_MAP: Readonly<Record<IncidentStatus, AdminMessageKey>> = {
  OPEN: "incident_status.OPEN",
  MITIGATED: "incident_status.MITIGATED",
  RESOLVED: "incident_status.RESOLVED",
};

export function getIncidentStatusLabel(t: AdminTranslator, status: IncidentStatus): string {
  return t(INCIDENT_STATUS_KEY_MAP[status]);
}

const CHANNEL_STATUS_KEY_MAP: Readonly<
  Record<"DELIVERED" | "ESCALATED" | "ACKED", AdminMessageKey>
> = {
  DELIVERED: "channel_status.DELIVERED",
  ESCALATED: "channel_status.ESCALATED",
  ACKED: "channel_status.ACKED",
};

export function getChannelStatusLabel(
  t: AdminTranslator,
  status: "DELIVERED" | "ESCALATED" | "ACKED",
): string {
  return t(CHANNEL_STATUS_KEY_MAP[status]);
}

const DENYLIST_REASON_KEY_MAP: Readonly<Record<PublicCacheDenylistReason, AdminMessageKey>> = {
  COMPLIANCE_TAKEDOWN: "denylist_reason.COMPLIANCE_TAKEDOWN",
  COPYRIGHT_CLAIM: "denylist_reason.COPYRIGHT_CLAIM",
  CORRUPTED_AUDIO: "denylist_reason.CORRUPTED_AUDIO",
  LOUDNESS_OUT_OF_SPEC: "denylist_reason.LOUDNESS_OUT_OF_SPEC",
};

export function getDenylistReasonLabel(
  t: AdminTranslator,
  reasonCode: PublicCacheDenylistReason,
): string {
  return t(DENYLIST_REASON_KEY_MAP[reasonCode]);
}

const COMPLIANCE_CATEGORY_MAP: Readonly<Record<string, AdminMessageKey>> = {
  REGIONAL_POLICY_INTERCEPT: "compliance_category.REGIONAL_POLICY_INTERCEPT",
  USER_REPORT_TAKEDOWN: "compliance_category.USER_REPORT_TAKEDOWN",
};

export function getComplianceCategoryLabel(t: AdminTranslator, category: string): string {
  const key = COMPLIANCE_CATEGORY_MAP[category];
  return key ? t(key) : category;
}

const COMPLIANCE_DECISION_MAP: Readonly<Record<string, AdminMessageKey>> = {
  BLOCKED_BEFORE_SYNTH: "compliance_decision.BLOCKED_BEFORE_SYNTH",
  QUEUED_FOR_REVIEW: "compliance_decision.QUEUED_FOR_REVIEW",
  TAKEDOWN_PUBLIC_CACHE: "compliance_decision.TAKEDOWN_PUBLIC_CACHE",
  DISMISSED_NO_VIOLATION: "compliance_decision.DISMISSED_NO_VIOLATION",
};

export function getComplianceDecisionLabel(t: AdminTranslator, decision: string): string {
  const key = COMPLIANCE_DECISION_MAP[decision];
  return key ? t(key) : decision;
}

const AUDIT_ACTION_MAP: Readonly<Record<string, AdminMessageKey>> = {
  "admin.config.canary_publish": "audit_action.admin.config.canary_publish",
  "admin.quota.compensate": "audit_action.admin.quota.compensate",
};

export function getAuditActionLabel(t: AdminTranslator, action: string): string {
  const key = AUDIT_ACTION_MAP[action];
  return key ? t(key) : action;
}

const ERROR_CODE_MAP: Readonly<Record<string, AdminMessageKey>> = {
  QUOTA_EXHAUSTED: "error_code.QUOTA_EXHAUSTED",
};

export function getAccountErrorLabel(t: AdminTranslator, errorCode: string | null): string {
  if (errorCode === null) {
    return t("error_code.none");
  }
  const key = ERROR_CODE_MAP[errorCode];
  return key ? t(key) : errorCode;
}
