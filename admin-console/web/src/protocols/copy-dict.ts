import type {
  AdminErrorCode,
  AdminRole,
  ApprovalStatus,
  AuditActionKind,
  CacheDomain,
  ChangeRequestKind,
  CompensationReason,
  DensityTier,
  DirectorMode,
  ErasureJobStatus,
  ExperimentStatus,
  LanguageTier,
  LedgerEventCode,
  LlmPipelineStage,
  NavGroupKey,
  NavItemKey,
  P0CounterKey,
  PerPostOverride,
  PublicCachePurgeReason,
  RegionCode,
  SubscriptionTier,
  TtsRouteRole,
  UnitKind,
  UtteranceKind,
} from "./types";

export const SHELL_COPY = {
  bannerCnRegion:
    "当前受控合规区: CN-Region 中国大陆独立部署实例。全部监控查询、参数变更与日志导出仅在本区域内生效。",
  bannerGlobalRegion:
    "当前受控合规区: Global-Region 海外独立部署实例。全部监控查询、参数变更与日志导出仅在本区域内生效。",
  regionIsolationLockedBadge: "跨区数据隔离已锁定",
  idleCountdownHint: "连续无操作满 {t_admin_idle_min} min 自动锁定会话",
  idleExpiredReauthPrompt:
    "当前登录会话连续无操作已满 {t_admin_idle_min} min 并已失效。请重新完成多因素身份验证后继续操作。",
  dialogSecondaryRegionLock: "目标生效区域锁定为 {region_code}，此操作不会同步至其他合规区域。",
  readOnlyPageBadge: "当前角色仅具只读查看权限",
} as const;

export const NAV_GROUP_LABELS: Record<NavGroupKey, string> = {
  "nav.group.ops": "开发运维与监控",
  "nav.group.business": "业务运营与成本",
  "nav.group.product": "产品体验与实验",
  "nav.group.governance": "客服合规与审批审计",
};

export const NAV_ITEM_LABELS: Record<NavItemKey, string> = {
  "nav.ops.slo_gates": "SLO 与零容忍告警",
  "nav.ops.ai_sanity": "AI 编排与语种质量",
  "nav.ops.providers_cache": "供应商切流与缓存治理",
  "nav.ops.domain_health": "源站采集健康度",
  "nav.ops.sanitized_logs": "脱敏异常日志",
  "nav.business.accounts_subs": "账户活跃与订阅转化",
  "nav.business.compute_margin": "算力成本与毛利核算",
  "nav.business.quota_analytics": "配额分布与耗尽转化",
  "nav.business.preset_demos": "预置静态样帖管理",
  "nav.product.listening": "脱敏收听行为分析",
  "nav.product.runtime_params": "动态运行时参数",
  "nav.product.ab_experiments": "参数对照实验",
  "nav.governance.account_lookup": "单点账户核查与补偿",
  "nav.governance.erasure_tracking": "数据擦除履约追踪",
  "nav.governance.approvals": "异人复核审批台",
  "nav.governance.audit_logs": "内部操作审计日志",
};

export const P0_COUNTER_META: Record<
  P0CounterKey,
  { readonly title: string; readonly gateHint: string }
> = {
  client_sha256_verify_fail_total: {
    title: "端侧原文摘要校验失败计数",
    gateHint: "零容忍门禁阈值: 0 次",
  },
  private_cache_cross_access_total: {
    title: "私有缓存跨账号越权访问计数",
    gateHint: "零容忍门禁阈值: 0 次",
  },
  third_party_cookie_egress_total: {
    title: "第三方平台凭证出端拦截计数",
    gateHint: "零容忍门禁阈值: 0 次",
  },
  zdr_real_uid_leak_total: {
    title: "编排链路真实身份标识泄漏计数",
    gateHint: "零容忍门禁阈值: 0 次",
  },
  adjacent_speaker_voice_collision_total: {
    title: "相邻或父子发言人声线碰撞计数",
    gateHint: "零容忍门禁阈值: 0 次",
  },
};

export const METRIC_TITLES = {
  ttfa_same_lang_cold_p95_ms: {
    title: "同语种冷启动首包延迟 P95 (ms)",
    subtitle: "SLO 门禁上限: 1500 ms",
  },
  ttfa_cross_lang_cold_p95_ms: {
    title: "跨语种冷启动首包延迟 P95 (ms)",
    subtitle: "SLO 门禁上限: 2800 ms",
  },
  ttfa_cache_hit_p95_ms: {
    title: "公共缓存命中首包延迟 P95 (ms)",
    subtitle: "SLO 门禁上限: 300 ms",
  },
  ttfa_tuning_earcon_max_ms: {
    title: "调谐提示音起播最大延迟 (ms)",
    subtitle: "SLO 门禁上限: 500 ms",
  },
  client_dom_clean_p95_ms: {
    title: "端侧网页结构清洗耗时 P95 (ms)",
    subtitle: "SLO 门禁上限: 120 ms",
  },
  hedged_failover_switch_max_ms: {
    title: "主备语音对冲切换最大耗时 (ms)",
    subtitle: "SLO 门禁上限: 50 ms",
  },
  audio_playback_stall_max_ratio: {
    title: "流式音频播放卡顿率 (%)",
    subtitle: "SLO 门禁上限: 0.1%",
  },
  capacity_baseline_qps: {
    title: "区域实时请求吞吐量 (QPS)",
    subtitle: "容量设计基线: 100 QPS",
  },
  tts_first_chunk_ms: {
    title: "供应商首包响应耗时 P95 (ms)",
    subtitle: "对冲触发阈值: {t_hedge_ms} ms，超时切换阈值: {t_tts_timeout_ms} ms",
  },
  public_cache_hit_ratio: {
    title: "PUBLIC 公共缓存命中率 (%)",
    subtitle: "目标基准值: {eta_pub_target_pct}%",
  },
  public_cache_storage_bytes: {
    title: "PUBLIC 公共缓存占用容量 (Bytes)",
    subtitle: "仅统计当前合规区域内容寻址对象",
  },
  public_loudness_norm_queue: {
    title: "公共缓存响度标准化待处理任务数",
    subtitle: "归档目标: -16 LUFS，真峰值上限: -1.0 dBTP",
  },
  private_cache_ttl_compliance: {
    title: "PRIVATE 私有缓存按时销毁达标率 (%)",
    subtitle: "物理销毁时限: {t_priv_ttl_min} min",
  },
  opsActiveSseStreams: "当前实时并发音频流连接数",
  opsTtsStandardAudioSec: "实际采纳语音合成折算标准时长 (sec)",
  opsTtsHedgedRedundantChars: "并发对冲未采用冗余合成字符数",
  opsTtsHedgedRedundantCostPct: "并发对冲冗余算力成本占比 (%)",
  opsPublicCacheSavedCost: "PUBLIC 缓存命中节省估算金额",
  opsTierGrossMarginPct: "订阅档位折算边际毛利率 (%)",
  opsFup429Accounts: "触发单日公平使用上限账户数",
  opsPrePlay402Count: "起播前月度配额归零拦截次数",
  opsMidStreamHandoverCount: "播报中途配额归零平滑离线接力次数",
  opsDemoAudioDurationSec: "样帖音频标准时长 (sec)",
  opsDemoPackageSizeBytes: "样帖资源包体积 (Bytes)",
  prodSessionCompletionRate: "有效播报会话整体完播率 (%)",
  prodPostBodySkipRate: "POST_BODY 阶段主动切帖离开率 (%)",
  prodRewindTriggerFreq: "单步快退重听触发均值 (次/会话)",
  prodExpAvgListenSec: "实验组单会话平均收听时长 (sec)",
  govRemainingMonthlyQuotaSec: "当月剩余云端合成标准时长 (sec)",
  govErasureElapsedHours: "级联擦除任务累计已耗时 (hours / min)",
} as const;

export const RUNTIME_PARAM_LABELS: Record<
  string,
  { readonly label: string; readonly hint: string }
> = {
  "selection.n_brief": {
    label: "BRIEF 档位入选评论条数上限",
    hint: "正整数，满足 1 <= n_brief < n_min",
  },
  "selection.n_min": {
    label: "STANDARD 档位入选评论最少条数",
    hint: "正整数，满足 n_brief < n_min <= n_max",
  },
  "selection.n_max": {
    label: "STANDARD 档位入选评论最多条数",
    hint: "正整数，满足 n_min <= n_max < n_deep",
  },
  "selection.n_deep": {
    label: "DEEP 档位入选评论条数上限",
    hint: "正整数，满足 n_max < n_deep",
  },
  "ingestion.n_pre_posts": {
    label: "收件箱预取帖子数量上限",
    hint: "正整数，最小值 1",
  },
  "ingestion.c_batch_comments": {
    label: "单批采集评论条数上限",
    hint: "正整数，最小值 10",
  },
  "ingestion.n_redir_max": {
    label: "外链采集最大重定向跳数",
    hint: "整数，取值范围 0 至 10",
  },
  "ingestion.b_max_bytes": {
    label: "单次网页采集响应最大体积 (Bytes)",
    hint: "整数，最小值 65536 Bytes",
  },
  "ingestion.tau_lineage": {
    label: "评论回复结构树置信度阈值",
    hint: "浮点数，大于 0.0 且小于等于 1.0",
  },
  "ingestion.ext_grab_timeout_ms": {
    label: "分享扩展抓取超时上限 (ms)",
    hint: "整数，取值范围 500 ms 至 2500 ms",
  },
  "reranker.w_u": {
    label: "重排社区互动信号权重",
    hint: "非负浮点数，满足 w_u + w_d + w_s > 0",
  },
  "reranker.w_d": {
    label: "重排文本信息密度权重",
    hint: "非负浮点数，满足 w_u + w_d + w_s > 0",
  },
  "reranker.w_s": {
    label: "重排观点异质度权重",
    hint: "非负浮点数，满足 w_u + w_d + w_s > 0",
  },
  "reranker.w_t": {
    label: "重排发布时间衰减权重",
    hint: "非负浮点数，最小值 0.0",
  },
  "reranker.l_sat": {
    label: "评论字符长度饱和基准值",
    hint: "正整数，最小值 1",
  },
  "reranker.theta_brief": {
    label: "BRIEF 档位最低信息密度准入阈值",
    hint: "开区间浮点数，满足 0 < theta_junk < theta_brief < 1",
  },
  "reranker.theta_junk": {
    label: "低信息评论过滤阈值",
    hint: "开区间浮点数，满足 0 < theta_junk < theta_brief < 1",
  },
  "reranker.beta_op": {
    label: "发帖人回复提权乘数",
    hint: "浮点数，严格大于 1.0",
  },
  "reranker.beta_warn": {
    label: "事实纠偏与风险提醒回复提权乘数",
    hint: "浮点数，严格大于 1.0",
  },
  "reranker.t_half_hours": {
    label: "评论时效性衰减半衰期 (hours)",
    hint: "正浮点数，严格大于 0.0 hours",
  },
  "synthesis.k_voice": {
    label: "单帖网友可用声线槽位数",
    hint: "整数，架构硬约束最小值为 4",
  },
  "synthesis.eta_pub_target_pct": {
    label: "PUBLIC 公共缓存目标命中率 (%)",
    hint: "浮点数，大于 0.0% 且小于 100.0%",
  },
  "synthesis.t_hedge_ms": {
    label: "语音合成并发对冲触发提前量 (ms)",
    hint: "整数，最小值 50 ms，且严格小于 t_tts_timeout_ms",
  },
  "synthesis.t_tts_timeout_ms": {
    label: "语音合成首包超时切换阈值 (ms)",
    hint: "整数，最小值 100 ms，且严格大于 t_hedge_ms",
  },
  "synthesis.t_utt_max_sec": {
    label: "单句合成音频最大允许时长 (sec)",
    hint: "整数，最小值 5 sec",
  },
  "synthesis.t_sil_max_ms": {
    label: "合成音频段内最大允许静音时长 (ms)",
    hint: "整数，最小值 200 ms",
  },
  "synthesis.t_priv_ttl_min": {
    label: "PRIVATE 私有缓存云端最长存活时间 (min)",
    hint: "正整数，最小值 1 min",
  },
  "synthesis.target_loudness_lufs": {
    label: "标准化积分响度目标值 (LUFS)",
    hint: "浮点数，标准归档基准 -16.0 LUFS",
  },
  "synthesis.max_true_peak_dbtp": {
    label: "音频真峰值硬限幅上限 (dBTP)",
    hint: "浮点数，标准归档上限 -1.0 dBTP",
  },
  "synthesis.pause_turn_ms": {
    label: "不同发言人轮次切换停顿时长 (ms)",
    hint: "整数，最小值 50 ms",
  },
  "synthesis.pause_topic_ms": {
    label: "主帖转评论话题切换停顿时长 (ms)",
    hint: "整数，最小值 50 ms",
  },
  "synthesis.pause_narrative_ms": {
    label: "叙事段落内部呼吸停顿时长 (ms)",
    hint: "整数，最小值 50 ms",
  },
  "client_limits.ext_ram_max_bytes": {
    label: "分享扩展进程内存硬上限 (Bytes)",
    hint: "整数，最大值 15728640 Bytes",
  },
  "client_limits.bg_ram_max_bytes": {
    label: "主应用后台播放内存基准限额 (Bytes)",
    hint: "整数，最小值 16777216 Bytes",
  },
  "client_limits.audio_lru_max_bytes": {
    label: "本机音频缓存淘汰上限 (Bytes)",
    hint: "整数，最大值 104857600 Bytes",
  },
  "client_limits.db_hwm_bytes": {
    label: "本机加密数据库自动清理触发容量阈值 (Bytes)",
    hint: "整数，最小值 10485760 Bytes",
  },
  "client_limits.disk_total_max_bytes": {
    label: "客户端本地存储总占用上限 (Bytes)",
    hint: "整数，最大值 419430400 Bytes",
  },
  "client_limits.unbookmarked_retention_days": {
    label: "未加星标条目本地保留天数 (days)",
    hint: "正整数，最小值 1 day",
  },
  "client_limits.audio_preload_buffer_sec": {
    label: "流式播放器起播预缓冲时长 (sec)",
    hint: "浮点数，最小值 2.0 sec",
  },
  "client_limits.prev_guard_sec": {
    label: "切回上一条手势重播判定阈值 (sec)",
    hint: "浮点数，最小值 1.0 sec",
  },
  "client_limits.rewind_step_sec": {
    label: "单次快退重听步进时长 (sec)",
    hint: "浮点数，最小值 5.0 sec",
  },
  "commercial.q_free_standard_sec": {
    label: "FREE 档位月度云端合成标准时长配额 (sec)",
    hint: "非负整数，按 1.0x 标准语速折算 sec",
  },
  "commercial.q_plus_standard_sec": {
    label: "PLUS 档位月度云端合成标准时长配额 (sec)",
    hint: "非负整数，按 1.0x 标准语速折算 sec",
  },
  "commercial.q_pro_standard_sec": {
    label: "PRO 档位月度云端合成标准时长配额 (sec)",
    hint: "非负整数，按 1.0x 标准语速折算 sec",
  },
  "commercial.p_plus_usd": {
    label: "PLUS 档位月度标准定价 (USD)",
    hint: "非负浮点数",
  },
  "commercial.p_pro_usd": {
    label: "PRO 档位月度标准定价 (USD)",
    hint: "非负浮点数",
  },
  "commercial.r_daily_fup": {
    label: "单账号单日采编与重生成调用上限 (次/day)",
    hint: "正整数，最小值 1",
  },
};

export const ACTION_BUTTON_COPY = {
  searchSanitizedLogs: "查询脱敏日志",
  exportWhitelistLogs: "导出白名单日志",
  resetFilters: "重置筛选条件",
  cancelExport: "取消导出",
  proposeRoutingWeight: "申请调整路由权重",
  emergencyCircuitBreak: "紧急熔断此通道",
  restoreChannelRequest: "恢复通道申请",
  discardChanges: "放弃修改",
  purgeCacheByHash: "清理指定哈希缓存",
  cancelPurge: "取消清理",
  enableCloudDegrade: "开启区域故障降级",
  disableCloudDegrade: "关闭区域故障降级",
  keepCurrentStatus: "保持当前状态",
  saveRateCard: "保存结算费率表",
  discardUnsavedRateCard: "丢弃未保存更改",
  uploadSamplePost: "上传静态样帖包",
  proposePublishSample: "申请上架发布",
  proposeUnpublishSample: "申请下架样帖",
  backToSampleList: "返回样帖列表",
  runGoldenGateEval: "执行黄金评测集校验",
  previewDiffAndSubmit: "预览差异并提交审批",
  restoreActiveValues: "恢复当前线上值",
  proposeRollbackToVersion: "申请回滚至此版本",
  submitExperimentRequest: "提交实验创建申请",
  proposePromoteWinner: "申请胜出参数转全量",
  proposeStopExperiment: "申请关停并回退对照组",
  backToExperimentList: "返回实验列表",
  executeSingleLookup: "执行单点核查",
  submitCompensationRequest: "提交配额补偿申请",
  clearLookupCredential: "清空查询凭据",
  cancelCompensation: "取消补偿申请",
  triggerSubstepRetry: "触发子步骤幂等重试",
  closeSubstepDetails: "关闭步骤明细",
  approveAndApply: "批准并生效",
  rejectChangeRequest: "驳回变更申请",
  withdrawOwnRequest: "撤回本人申请",
  closeReviewPanel: "关闭审阅面板",
} as const;

export const EMPTY_STATE_COPY = {
  sanitizedLogsEmpty: {
    title: "未检索到匹配的脱敏异常记录",
    description:
      "当前时间窗口与过滤条件下无异常上报。请放宽起止时间范围或核对输入的 ephemeral_task_id 是否完整。",
  },
  approvalsQueueEmpty: {
    title: "当前无待复核的变更单据",
    description:
      "{region_code} 区域内所有已提交的参数变更、样帖发布、切流与配额补偿申请均已处理完毕。",
  },
  experimentsEmpty: {
    title: "当前无运行中的参数对照实验",
    description: "{region_code} 区域内全部线上流量均运行于基准生效参数版本。",
  },
  accountLookupInitial: {
    title: "请输入精确客诉凭据执行单点核查",
    description:
      "本页面禁止无条件浏览或遍历用户列表。请输入用户在客诉工单中提供的精确账户脱敏标识或应用商店订阅交易单号，并绑定外部工单编号后发起单点查询。",
  },
  accountLookupNotFound: {
    title: "未在当前合规区域查找到对应账户",
    description:
      "请核对输入的精确凭据字符串是否准确无误，或确认该用户注册归属区是否属于 {region_code}。",
  },
  erasureNoTimeout: {
    title: "当前无积压或超时的擦除任务",
    description:
      "{region_code} 区域内近期发起的账户级联擦除请求均已在 24 hours 承诺时限内完成清理。",
  },
  devopsFinancialHidden: {
    title: "商业单价与营收金额已按角色隐藏",
    description:
      "当前登录角色为 DEVOPS，依据最小权限原则仅展示算力资源消耗量与并发流规模，不展示商业结算单价、订阅净营收与毛利率。",
  },
} as const;

export const GATE_AND_SECURITY_COPY = {
  makerCheckerSelfBlockBanner:
    "禁止自提自批：当前变更单据由您本人的管理员账号发起。依据职责分离安全规范，必须由另一名具备 APPROVER 权限的独立管理员审阅并执行批准操作。您仅可撤回本人尚未生效的申请。",
  makerCheckerBackendError:
    "操作已被权限门禁阻断：提交人与复核审批人不得为同一管理员账号。系统已记录本次越权审批尝试。",
  crossRegionTokenBlocked:
    "跨区访问已被拒绝：您持有的身份令牌仅授权访问 {token_region}，无权读取或修改当前 {region_code} 实例的任何监控指标、账户状态或运行时参数。请切换至对应合规区域的独立管理入口登录。",
  accountLookupRegionBlocked:
    "单点核查已拦截：目标凭据不属于当前 {region_code} 合规区域。管理后台禁止跨区调阅账户数据。",
  encryptedComplianceVaultBlocked:
    "访问已被物理隔离策略拒绝：独立加密合规审计库对日常管理后台全部角色不可见且不可检索。如需执行法定司法合规调阅，请按《安全工程与运维规范》走线下独立密钥授权流程。",
  fieldBoundaryError:
    "参数格式或范围校验未通过：字段 {field_name} 当前输入值为 {input_val}，违反契约边界约束 {constraint_expr}。请修正后再保存。",
  selectionOrderError:
    "跨字段数学约束校验未通过：必须严格满足 1 <= n_brief < n_min <= n_max < n_deep。请检查 selection 分组各档位条数上下限关系。",
  thetaOrderError:
    "跨字段数学约束校验未通过：低信息过滤阈值 theta_junk 必须严格小于 BRIEF 准入阈值 theta_brief，且二者均须位于 0 到 1 开区间内。",
  voiceSlotsError:
    "架构安全约束校验未通过：网友可用声线槽位数 k_voice 不得小于 4。当前输入值会增加多发言人对话声线碰撞风险，系统已禁止提交。",
  hedgeTimeoutOrderError:
    "时延阈值关系校验未通过：并发对冲提前量 t_hedge_ms (ms) 必须严格小于首包超时切换阈值 t_tts_timeout_ms (ms)。",
  weightSumError: "跨字段数学约束校验未通过：重排权重之和 w_u + w_d + w_s 必须严格大于 0。",
  diskBudgetError:
    "客户端存储预算约束校验未通过：audio_lru_max_bytes + db_hwm_bytes (Bytes) 必须严格小于 disk_total_max_bytes (Bytes)。",
  goldenGateRejected:
    "离线黄金评测集回归门禁未通过，系统已自动阻断提审流转。失败项: {failed_gate_names}。请展开评测明细核对重排忠实度得分、相邻发言人零声线碰撞检查及首包延迟预估耗时 (ms)，修正参数后重新运行校验。",
  experimentTrafficCapExceeded:
    "实验流量分配超限：单个实验组允许分配的线上流量占比不得超过 {alpha_exp_max}%。请调低实验组流量比例后再提交。",
  logExportModalNotice:
    "本次导出将严格执行字段白名单裁剪，导出文件仅包含时间戳、{region_code} 区域代码、服务名、版本号、ephemeral_task_id、错误枚举码、处理耗时 (ms) 及纯源码文件名与行号堆栈。请求体、响应体、请求头与局部变量已在序列化阶段物理丢弃。确认导出后，您的管理员账号、当前筛选条件及导出文件 SHA-256 摘要将同步写入只追加内部操作审计日志并留存不少于 {w_ops_audit_days} days。",
  logExportLimitExceeded:
    "导出请求超出单次硬上限：当前筛选命中 {matched_count} 条记录，预估体积 {estimated_bytes} Bytes，超过单次允许上限 {n_log_exp_max} 条或 {b_log_exp_bytes} Bytes。请缩短查询时间范围或增加错误码过滤条件后重试。",
  exactCredentialHelper:
    "输入完整精确的账户脱敏标识或应用商店原始交易单号。系统不支持前缀匹配、后缀匹配或通配符检索。",
  ticketRefRequiredError:
    "请填写关联的外部客诉工单编号。未绑定有效客诉工单的单点查询请求将被拒绝。",
  compensationCapExceeded:
    "补偿时长超出单笔限额：当前输入值为 {input_sec} sec，超过单笔工单允许申请的最高补偿上限 {q_comp_max_sec} sec。请核减秒数后重新提交。",
  compensationSubmittedReceipt:
    "人工配额补偿申请已提交，单据编号 {ticket_id}，申请补偿时长 {comp_sec} sec。单据当前处于待异人复核状态，经独立 APPROVER 批准后将自动写入 {region_code} 配额账本。",
  p0AlertBanner:
    "P0 安全红线告警：{region_code} 区域检测到 {counter_name} 新增异常计数 {delta_count} 次，发生时间窗口 {window_start} 至 {window_end}，关联服务版本 {service_version}。系统已同步通知值班研发与安全负责人，请立即核查对应时间窗口的脱敏异常日志。",
  costMarginWarningBanner:
    "算力成本异常预警：当前统计周期内 {tier_or_scope} 算力估算支出占同期折算订阅营收比例达到 {actual_cost_pct}%，已超过预设预警阈值 {theta_cost_warn}%。请核查并发对冲冗余占比、模型调用分布与结算费率配置。",
  erasureNearDeadlineWarning:
    "数据擦除履约预警：擦除任务 {erasure_task_id} 累计已耗时 {elapsed_hours} hours {elapsed_min} min，距离 24 hours 承诺履约上限不足 4 hours。请值班运维立即检查未完成子存储域状态。",
  erasureBreachOrFailedAlert:
    "数据擦除合规告警：擦除任务 {erasure_task_id} 累计已耗时 {elapsed_hours} hours {elapsed_min} min，子步骤 {failed_step_name} 处于失败或超时未回执状态。请 DEVOPS 值班人员立即排查存储节点连接并点击触发子步骤幂等重试。",
  cloudDegradeConfirmPrompt:
    "开启 {region_code} 区域服务端故障降级后，本区域客户端将切换至本机离线语音朗读模式，且在此期间豁免核销用户云端合成时长配额 (sec)。请在下方完整输入 {region_code} 并填写线上故障单号以确认执行，本次紧急操作将即时生效并写入事后强审计记录。",
} as const;

export const ADMIN_ROLE_LABELS: Record<AdminRole, string> = {
  DEVOPS: "开发运维",
  PM: "产品经理",
  OPERATIONS: "业务运营",
  SUPPORT: "客服支持",
  APPROVER: "安全与治理审批",
};

export const CHANGE_REQUEST_KIND_LABELS: Record<ChangeRequestKind, string> = {
  RUNTIME_PARAMS: "动态运行时参数变更",
  PROVIDER_ROUTING: "供应商主备切流权重调整",
  CLOUD_DEGRADE_SWITCH: "服务端故障降级状态切换",
  STATIC_SAMPLE_POST: "预置静态样帖资源变更",
  AB_EXPERIMENT: "参数对照实验变更",
  QUOTA_COMPENSATION: "人工客诉配额补偿",
};

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  DRAFT: "草稿",
  PENDING_APPROVAL: "待异人复核",
  APPROVED: "已批准生效",
  REJECTED: "已驳回",
  ROLLED_BACK: "已回滚",
};

export const EXPERIMENT_STATUS_LABELS: Record<ExperimentStatus, string> = {
  DRAFT: "实验草稿",
  RUNNING: "线上运行中",
  PAUSED: "已暂停",
  CONCLUDED: "已完结归档",
};

export const LLM_STAGE_LABELS: Record<LlmPipelineStage, string> = {
  POST_SUMMARY: "主帖摘要生成",
  COMMENT_SELECTION_AND_TRANSITION: "评论选拔与串场过渡词生成",
  CROSS_LANG_TRANSLATION: "跨语种独立逐条译制",
  SANITY_POLARITY_CHECK: "跨语种安全极性与数值回检",
};

export const TTS_ROUTE_ROLE_LABELS: Record<TtsRouteRole, string> = {
  PRIMARY: "主路合成通道",
  BACKUP_HEDGED: "备路并发对冲通道",
};

export const COMPENSATION_REASON_LABELS: Record<CompensationReason, string> = {
  SYSTEM_FAULT_DEDUCTION: "服务端合成异常误扣补偿",
  STORE_CALLBACK_DELAY: "应用商店订阅回调延迟补偿",
  SLO_DEGRADATION_REDRESS: "区域基础设施降级时长补偿",
};

export const ERASURE_JOB_STATUS_LABELS: Record<ErasureJobStatus, string> = {
  QUEUED: "排队等待执行",
  IN_PROGRESS: "子存储域级联清理中",
  RETRYING_SUBSTEP: "失败子步骤幂等重试中",
  SLA_BREACH_RISK: "临近 24 hours 承诺上限预警",
  COMPLETED: "已完成擦除并脱敏归档",
};

export const AUDIT_ACTION_LABELS: Record<AuditActionKind, string> = {
  ADMIN_LOGIN: "管理员登录",
  ADMIN_LOGOUT: "管理员登出",
  CHANGE_REQUEST_SUBMIT: "提交变更申请单",
  CHANGE_REQUEST_APPROVE: "异人复核批准变更",
  CHANGE_REQUEST_REJECT: "异人复核驳回变更",
  CHANGE_REQUEST_ROLLBACK: "执行历史快照回滚",
  EMERGENCY_TTS_CIRCUIT_BREAK: "触发供应商通道紧急熔断",
  PUBLIC_CACHE_PURGE: "按哈希清理异常公共缓存切片",
  SANITIZED_LOG_EXPORT: "导出白名单脱敏异常日志",
  RATE_CARD_UPDATE: "更新供应商商业结算费率表",
  SINGLE_ACCOUNT_LOOKUP: "执行客服单点精确账户核查",
  ERASURE_SUBSTEP_RETRY: "触发数据擦除失败子步骤重试",
};

export const ADMIN_ERROR_CODE_LABELS: Record<AdminErrorCode, string> = {
  ADMIN_UNAUTHENTICATED: "身份凭证无效或未登录",
  ADMIN_MFA_REQUIRED: "缺少多因素身份验证",
  ADMIN_SESSION_IDLE_EXPIRED: "会话连续无操作超时失效",
  ADMIN_REGION_MISMATCH: "管理员令牌与当前实例合规区域不匹配",
  ADMIN_RBAC_FORBIDDEN: "当前角色无此操作或模块访问权限",
  MAKER_CHECKER_VIOLATION: "违反异人复核规则，禁止本人审批本人发起的变更",
  SCHEMA_INVARIANT_VIOLATION: "违反参数类型范围或跨字段数学约束",
  GOLDEN_GATE_REJECTED: "离线黄金评测集回归门禁未通过",
  COMPENSATION_CAP_EXCEEDED: "申请补偿时长超过单笔工单最高秒数上限",
  EXPORT_LIMIT_EXCEEDED: "脱敏日志导出超过单次条数或字节体积上限",
  EXACT_CREDENTIAL_REQUIRED: "缺少精确查询凭据或关联客诉工单号",
  RESOURCE_NOT_FOUND: "当前合规区域内未找到目标资源",
};

export const REGION_CODE_LABELS: Record<RegionCode, string> = {
  "CN-Region": "中国大陆合规区",
  "Global-Region": "海外合规区",
};

export const CACHE_DOMAIN_LABELS: Record<CacheDomain, string> = {
  PUBLIC: "公开内容寻址缓存域",
  PRIVATE: "私有加密隔离缓存域",
};

export const SUBSCRIPTION_TIER_LABELS: Record<SubscriptionTier, string> = {
  FREE: "免费基础档",
  PLUS: "标准订阅档",
  PRO: "专业订阅档",
};

export const LANGUAGE_TIER_LABELS: Record<LanguageTier, string> = {
  TIER_1: "一类全情绪合成语种",
  TIER_2: "二类基础情绪收敛语种",
  TIER_3: "三类原音直出限制语种",
};

export const UTTERANCE_KIND_LABELS: Record<UtteranceKind, string> = {
  HOST_TRANSITION: "主持人串场过渡词",
  SAME_LANG_VERBATIM: "同语种免译原文直读",
  CROSS_LANG_TRANSLATED: "跨语种独立译制播报",
  MEDIA_NOTICE: "纯媒体占位提示语",
};

export const DIRECTOR_MODE_LABELS: Record<DirectorMode, string> = {
  SOLO_RADIO: "单人电台播报",
  ROUNDTABLE: "多角色圆桌讨论",
  FIRESIDE: "双人深度对谈",
  RAPID_FIRE: "快节奏观点速览",
  CROWDSOURCED_LIST: "众包清单归纳",
};

export const DENSITY_TIER_LABELS: Record<DensityTier, string> = {
  BRIEF: "精简密度档",
  STANDARD: "标准密度档",
  DEEP: "深度密度档",
};

export const PER_POST_OVERRIDE_LABELS: Record<PerPostOverride, string> = {
  AUTO: "跟随全局目标语种自动路由",
  TRANSLATED_ONLY: "强制译为目标语种",
  ORIGINAL_AUDIO: "保持原帖语种原音播报",
};

export const UNIT_KIND_LABELS: Record<UnitKind, string> = {
  POST_BODY: "主帖正文单元",
  VIDEO_TRANSCRIPT: "视频字幕转写单元",
  COMMENT: "网友评论单元",
};

export const PURGE_REASON_LABELS: Record<PublicCachePurgeReason, string> = {
  LOUDNESS_OUT_OF_SPEC: "响度指标超出归档容差",
  CORRUPTED_FRAME: "音频切片编码帧损坏",
  COMPLIANCE_TAKEDOWN: "区域合规清理指令",
};

export const LEDGER_EVENT_LABELS: Record<LedgerEventCode, string> = {
  STREAM_SEGMENT_DEBIT: "常规云端合成核销",
  CACHE_REPLAY_EXEMPT: "PUBLIC 缓存命中免扣",
  QUOTA_EXHAUSTED_HANDOVER: "播报中途配额归零离线接力",
  ADMIN_COMPENSATION_CREDIT: "人工客诉补偿入账",
};

const INTEGER_FORMATTER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const FLOAT_ONE_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const FLOAT_TWO_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatMs(valueMs: number): string {
  return `${INTEGER_FORMATTER.format(Math.round(valueMs))} ms`;
}

export function formatSec(valueSec: number): string {
  const formatted = Number.isInteger(valueSec)
    ? INTEGER_FORMATTER.format(valueSec)
    : FLOAT_ONE_FORMATTER.format(valueSec);
  return `${formatted} sec`;
}

export function formatMin(valueMin: number): string {
  return `${INTEGER_FORMATTER.format(Math.round(valueMin))} min`;
}

export function formatHours(valueHours: number): string {
  const formatted = Number.isInteger(valueHours)
    ? INTEGER_FORMATTER.format(valueHours)
    : FLOAT_ONE_FORMATTER.format(valueHours);
  return `${formatted} hours`;
}

export function formatDays(valueDays: number): string {
  return `${INTEGER_FORMATTER.format(Math.round(valueDays))} days`;
}

export function formatBytes(valueBytes: number): string {
  return `${INTEGER_FORMATTER.format(Math.round(valueBytes))} Bytes`;
}

export function formatLufs(valueLufs: number): string {
  return `${FLOAT_ONE_FORMATTER.format(valueLufs)} LUFS`;
}

export function formatDbtp(valueDbtp: number): string {
  return `${FLOAT_ONE_FORMATTER.format(valueDbtp)} dBTP`;
}

export function formatPct(valuePct: number, digits: 1 | 2 = 1): string {
  const formatted =
    digits === 2 ? FLOAT_TWO_FORMATTER.format(valuePct) : FLOAT_ONE_FORMATTER.format(valuePct);
  return `${formatted}%`;
}

export function formatUsd(valueUsd: number): string {
  return `${FLOAT_TWO_FORMATTER.format(valueUsd)} USD`;
}

export function formatElapsedHoursMin(elapsedMin: number): string {
  const safeMin = Math.max(0, Math.floor(elapsedMin));
  const hoursPart = Math.floor(safeMin / 60);
  const minsPart = safeMin % 60;
  return `${hoursPart} hours ${minsPart} min`;
}

export function formatEpochTimestamp(epochMs: number): string {
  const iso = new Date(epochMs).toISOString();
  return iso.replace("T", " ").replace("Z", " UTC");
}

export function truncateIdentifier(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) {
    return value;
  }
  return `${value.slice(0, head)}...${value.slice(value.length - tail)}`;
}

export function interpolateCopy(
  template: string,
  variables: Readonly<Record<string, string | number>>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (fullMatch, key: string) => {
    const resolved = variables[key];
    return resolved === undefined ? fullMatch : String(resolved);
  });
}

function collectNestedStrings(node: unknown, acc: string[]): void {
  if (typeof node === "string") {
    acc.push(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectNestedStrings(item, acc);
    }
    return;
  }
  if (typeof node === "object" && node !== null) {
    for (const val of Object.values(node)) {
      collectNestedStrings(val, acc);
    }
  }
}

export function COLLECT_ALL_COPY_STRINGS(): readonly string[] {
  const bucket: string[] = [];
  const dictionaries: readonly unknown[] = [
    SHELL_COPY,
    NAV_GROUP_LABELS,
    NAV_ITEM_LABELS,
    P0_COUNTER_META,
    METRIC_TITLES,
    RUNTIME_PARAM_LABELS,
    ACTION_BUTTON_COPY,
    EMPTY_STATE_COPY,
    GATE_AND_SECURITY_COPY,
    ADMIN_ROLE_LABELS,
    CHANGE_REQUEST_KIND_LABELS,
    APPROVAL_STATUS_LABELS,
    EXPERIMENT_STATUS_LABELS,
    LLM_STAGE_LABELS,
    TTS_ROUTE_ROLE_LABELS,
    COMPENSATION_REASON_LABELS,
    ERASURE_JOB_STATUS_LABELS,
    AUDIT_ACTION_LABELS,
    ADMIN_ERROR_CODE_LABELS,
    REGION_CODE_LABELS,
    CACHE_DOMAIN_LABELS,
    SUBSCRIPTION_TIER_LABELS,
    LANGUAGE_TIER_LABELS,
    UTTERANCE_KIND_LABELS,
    DIRECTOR_MODE_LABELS,
    DENSITY_TIER_LABELS,
    PER_POST_OVERRIDE_LABELS,
    UNIT_KIND_LABELS,
    PURGE_REASON_LABELS,
    LEDGER_EVENT_LABELS,
  ];
  for (const dict of dictionaries) {
    collectNestedStrings(dict, bucket);
  }
  return bucket;
}
