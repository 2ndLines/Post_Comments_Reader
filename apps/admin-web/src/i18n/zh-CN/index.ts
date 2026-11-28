import { ACCOUNTS_ZH_CN } from "./accounts.ts";
import { ALERTS_ZH_CN } from "./alerts.ts";
import { AUDIT_ZH_CN } from "./audit.ts";
import { CACHE_DENYLIST_ZH_CN } from "./cache-denylist.ts";
import { ADMIN_COMMON_ZH_CN } from "./common.ts";
import { COMPLIANCE_ZH_CN } from "./compliance.ts";
import { CONFIG_RELEASES_ZH_CN } from "./config-releases.ts";
import { DASHBOARD_ZH_CN } from "./dashboard.ts";
import { FEEDBACK_ZH_CN } from "./feedback.ts";
import { FLAGS_ZH_CN } from "./flags.ts";
import { INCIDENTS_ZH_CN } from "./incidents.ts";
import { QUOTA_ZH_CN } from "./quota.ts";
import { RECOMMENDED_FEED_ZH_CN } from "./recommended-feed.ts";
import { VALIDATORS_ZH_CN } from "./validators.ts";

export {
  ACCOUNTS_ZH_CN,
  ADMIN_COMMON_ZH_CN,
  ALERTS_ZH_CN,
  AUDIT_ZH_CN,
  CACHE_DENYLIST_ZH_CN,
  COMPLIANCE_ZH_CN,
  CONFIG_RELEASES_ZH_CN,
  DASHBOARD_ZH_CN,
  FEEDBACK_ZH_CN,
  FLAGS_ZH_CN,
  INCIDENTS_ZH_CN,
  QUOTA_ZH_CN,
  RECOMMENDED_FEED_ZH_CN,
  VALIDATORS_ZH_CN,
};

export const ADMIN_DOMAIN_DICTIONARIES = {
  common: ADMIN_COMMON_ZH_CN,
  dashboard: DASHBOARD_ZH_CN,
  accounts: ACCOUNTS_ZH_CN,
  quota: QUOTA_ZH_CN,
  "recommended-feed": RECOMMENDED_FEED_ZH_CN,
  "config-releases": CONFIG_RELEASES_ZH_CN,
  flags: FLAGS_ZH_CN,
  alerts: ALERTS_ZH_CN,
  incidents: INCIDENTS_ZH_CN,
  "cache-denylist": CACHE_DENYLIST_ZH_CN,
  compliance: COMPLIANCE_ZH_CN,
  feedback: FEEDBACK_ZH_CN,
  audit: AUDIT_ZH_CN,
  validators: VALIDATORS_ZH_CN,
} as const;

export const ADMIN_ZH_CN_MESSAGES = {
  ...ADMIN_COMMON_ZH_CN,
  ...DASHBOARD_ZH_CN,
  ...ACCOUNTS_ZH_CN,
  ...QUOTA_ZH_CN,
  ...RECOMMENDED_FEED_ZH_CN,
  ...CONFIG_RELEASES_ZH_CN,
  ...FLAGS_ZH_CN,
  ...ALERTS_ZH_CN,
  ...INCIDENTS_ZH_CN,
  ...CACHE_DENYLIST_ZH_CN,
  ...COMPLIANCE_ZH_CN,
  ...FEEDBACK_ZH_CN,
  ...AUDIT_ZH_CN,
  ...VALIDATORS_ZH_CN,
} as const satisfies Record<string, string>;

export type AdminMessageKey = keyof typeof ADMIN_ZH_CN_MESSAGES;
