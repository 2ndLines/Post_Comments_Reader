export const ADMIN_COMMON_ZH_CN = {
  "app.title": "管理后台",
  "app.region_select_label": "切换隔离运营区域",
  "app.reauth_valid": "重验有效 {秒数} 秒",
  "app.reauth_required": "需通行密钥重验",
  "app.reauth_button": "重验",
  "app.theme_light": "切换至浅色模式",
  "app.theme_dark": "切换至深色模式",
  "app.nav_label": "管理后台业务域导航",
  "app.status_reauth_refreshed": "通行密钥重验已刷新，有效期 {秒数} 秒。",
  "app.status_role_switched": "已切换活跃角色至 {角色}（操作留痕已记录）。",
  "app.status_lookup": "已提交精确查账工单 {工单号}",
  "app.status_comp": "已创建事件 {事件单} 批量补偿申请（{毫点} 毫点）",
  "app.status_curate": "已提交公开域策展条目 {编号}",
  "app.status_canary": "已推进灰度比例至 {比例}%",
  "app.status_rollback": "已触发一键回滚至 {版本}",
  "app.status_flag": "已广播限时开关 {开关}（有效期 {小时} 小时）",
  "app.status_denylist": "已同步禁读缓存 {摘要}...",
  "app.guard_rbac_forbidden": "权限不足：当前账号未分配 {角色} 角色",
  "app.guard_reauth_required": "需通行密钥重验：切换高权限角色前请先完成通行密钥重验",

  "nav.dashboard": "运行总览与成本",
  "nav.accounts": "账号支持码查账",
  "nav.quota": "配额账本与补偿",
  "nav.recommended-feed": "公开推荐流策展",
  "nav.config-releases": "签名配置灰度发布",
  "nav.flags": "限时应急开关",
  "nav.alerts": "告警与通道升级",
  "nav.incidents": "故障事件闭环",
  "nav.cache-denylist": "公共缓存禁读下架",
  "nav.compliance": "合规与投诉队列",
  "nav.audit": "只追加审计日志",

  "region.CN-Region": "中国大陆区",
  "region.Global-Region": "海外区",

  "role.viewer": "只读",
  "role.ops": "运维",
  "role.compliance": "合规",
  "role.owner": "所有者",

  "tier.FREE": "免费版",
  "tier.PLUS": "进阶版",
  "tier.PRO": "专业版",

  "lang.zh-CN": "简体中文",
  "lang.en-US": "英语",
  "lang.ja-JP": "日语",
  "lang.other": "其他语种",

  "stage.grant": "额度发放",
  "stage.text": "文本处理",
  "stage.tts": "语音合成",
  "stage.cache_hit": "缓存命中",
  "stage.compensation": "故障补偿",
  "stage.period_reset": "周期重置",
  "stage.refund": "退款回退",

  "caller.client_stream_tts": "客户端流式语音",
  "caller.client_stream_plan": "客户端流式规划",
  "caller.other": "内部服务调用",

  "error_code.QUOTA_EXHAUSTED": "配额已耗尽",
  "error_code.none": "正常",

  "flag.cloud_degrade_active": "云端降级模式",
  "flag.charge_shared_cache_hit": "共享缓存命中计费",
  "flag.disable_primary_tts": "禁用主路语音合成",
  "flag.disable_hedged_tts": "禁用对冲语音合成",
  "flag.pause_new_streams": "暂停新建流式任务",

  "severity.P0": "零级",
  "severity.P1": "一级",
  "severity.P2": "二级",

  "incident_status.OPEN": "待处理",
  "incident_status.MITIGATED": "已缓解",
  "incident_status.RESOLVED": "已解决",

  "channel_status.DELIVERED": "已送达",
  "channel_status.ESCALATED": "已升级",
  "channel_status.ACKED": "已确认",

  "denylist_reason.COMPLIANCE_TAKEDOWN": "合规下架",
  "denylist_reason.COPYRIGHT_CLAIM": "版权申诉",
  "denylist_reason.CORRUPTED_AUDIO": "音频损坏",
  "denylist_reason.LOUDNESS_OUT_OF_SPEC": "响度超标",

  "compliance_category.REGIONAL_POLICY_INTERCEPT": "区域政策拦截",
  "compliance_category.USER_REPORT_TAKEDOWN": "用户举报下架",

  "compliance_decision.BLOCKED_BEFORE_SYNTH": "合成前已拦截",
  "compliance_decision.QUEUED_FOR_REVIEW": "已入队列待审",
  "compliance_decision.TAKEDOWN_PUBLIC_CACHE": "下架公共缓存",
  "compliance_decision.DISMISSED_NO_VIOLATION": "驳回无违规",

  "audit_action.admin.config.canary_publish": "灰度发布配置",
  "audit_action.admin.quota.compensate": "批量补偿配额",

  "common.none": "无",
  "common.system": "系统",
  "common.maker_checker_notice":
    "该高危操作启用双人复核：提交后需另一名具备审批权限的管理员复核生效。",
} as const satisfies Record<string, string>;
