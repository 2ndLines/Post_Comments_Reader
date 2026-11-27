export const VALIDATORS_ZH_CN = {
  "validator.comp_incident_min": "关联事件单编号至少需要 4 个字符。",
  "validator.comp_cap_exceeded": "单账号补偿额超限：单账号补偿额须为 1 至 {上限} 毫点的整数。",
  "validator.comp_account_count": "受影响账号数须为 1 至 1000 之间的整数。",
  "validator.flag_duration_exceeded": "应急开关时长超限：有效期必须为 1 至 {上限} 小时的整数。",
  "validator.rbac_forbidden": "权限不足：当前角色无精确查账权限。",
  "validator.ticket_ref_min": "工单号至少需要 4 个字符。",
  "validator.exact_credential_wildcard": "需提供精确凭证：禁止使用通配符进行模糊扫表。",
  "validator.exact_credential_missing":
    "需提供精确凭证：必须提供完整支持码或脱敏账号编号，禁止模糊扫表。",
  "validator.release_signature_missing": "缺少有效制品签名或签名门禁证明，已阻断发布。",
  "validator.release_canary_percent": "灰度分桶比例须为 1 至 100 之间的整数。",
  "validator.release_min_observation": "最短观察期须为不少于 60 秒的整数。",
} as const satisfies Record<string, string>;
