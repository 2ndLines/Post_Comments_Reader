# Post&Comments Reader 管理后台界面微文案规范

## 一、管辖边界声明与符号说明

### 1.1 管辖边界声明

* 主管收录范围：本文档定义 `Post&Comments Reader` 管理后台 `admin-console` 的全量中文界面微文案词表与写作约束，涵盖全局区域隔离横幅、侧边栏导航菜单、带物理量纲的核心指标卡标题、运行时参数字段标签、操作按钮动词、空状态说明、异人复核拦截提示、跨区与越权拒绝提示、Schema 与离线黄金评测集门禁报错、脱敏日志白名单导出确认提示、客服单点核查表单提示及数据擦除超时告警文案。
* 绝对排他范围：移动端客户端界面微文案归口 `design/design-system/`；跨端枚举键名与参数字段标识归口 `contracts/`，前端渲染枚举徽章时保留契约原始大写或蛇形标识符并附带本文档定义的中文说明。本文档严禁出现 `contracts/slo_gates_config.json` 列入 `banned_ui_platform_jargon` 的任何第三方平台热度或楼层禁用词，严禁包含任何截图上传、OCR 识别、自由文本提示词或正文查看相关文案。

### 1.2 微文案写作硬性准则

1. 零修辞与零套话：只陈述客观事实、具体触发条件、物理数值与可执行动作。严禁使用任何行业隐喻名词、拟人化动词或比喻修辞，统一使用准确的工程与业务实词。
2. 标点与符号纪律：严禁使用破折号或连字符连接分句，严禁在句子中间使用括号插入补充说明，统一使用逗号或句号切分短句。严禁在任何文案字符串中插入装饰性 Emoji。
3. 物理单位强制显式化：所有涉及时间、容量、偏移与响度的指标标题、表单标签与错误提示，必须在文本末尾或数值占位符后显式写出标准物理单位：`ms`、`sec`、`min`、`hours`、`days`、`Bytes`、`LUFS`、`dBTP`。
4. 动态参数占位符规范：界面文案引用未标定治理参数时，统一采用 `{param_symbol}` 占位符由运行时配置注入，严禁在静态词条中写死未标定常量。

### 1.3 自定义符号与文案插值参数说明

| 文案占位符 | 对应工程符号 | 物理意义与量纲 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| `{region_code}` | `RegionCode` | 当前控制台绑定的合规区域代码，取值 `CN-Region` 或 `Global-Region` | `contracts/domain_enums.schema.json` |
| `{t_admin_idle_min}` | $T_{\text{admin\_idle\_min}}$ | 会话无操作自动锁定阈值，单位 `min` | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| `{w_ops_audit_days}` | $W_{\text{ops\_audit\_days}}$ | 内部操作审计日志最短留存周期，单位 `days` | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| `{n_log_exp_max}` | $N_{\text{log\_exp\_max}}$ | 单次脱敏异常日志导出最大条数，单位条 | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |
| `{b_log_exp_bytes}` | $B_{\text{log\_exp\_bytes}}$ | 单次脱敏异常日志导出最大文件体积，单位 `Bytes` | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |
| `{t_hedge_ms}` | $T_{\text{hedge}}$ | 语音合成触发备用路并发对冲提前量，单位 `ms` | `contracts/runtime_params.schema.json` |
| `{t_tts_timeout_ms}` | $T_{\text{tts\_timeout}}$ | 语音合成首包超时切换阈值，单位 `ms` | `contracts/runtime_params.schema.json` |
| `{eta_pub_target_pct}` | $\eta_{\text{pub}}$ | `PUBLIC` 缓存域目标命中率，单位 `%` | `contracts/runtime_params.schema.json` |
| `{t_priv_ttl_min}` | $T_{\text{priv\_ttl}}$ | `PRIVATE` 缓存域最长存活时间，单位 `min` | `contracts/runtime_params.schema.json` |
| `{theta_cost_warn}` | $\theta_{\text{cost\_warn}}$ | 算力成本占折算营收预警比例，单位 `%` | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |
| `{alpha_exp_max}` | $\alpha_{\text{exp\_max}}$ | 单个实验组最大线上流量占比，单位 `%` | `admin-console/docs/admin_prd.md`、《AI 采编策略与评测规范》 |
| `{q_comp_max_sec}` | $Q_{\text{comp\_max\_sec}}$ | 单笔客诉人工配额补偿上限，单位 `sec` | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |
| `{r_daily_fup}` | $R_{\text{daily}}$ | 单账号单日公平使用调用上限，单位次 | `contracts/runtime_params.schema.json` |

---

## 二、全局区域隔离横幅与会话栏文案

| 位置标识 | 标准界面文案 |
| :--- | :--- |
| `CN-Region` 顶栏主文案 | `当前受控合规区: CN-Region 中国大陆独立部署实例。全部监控查询、参数变更与日志导出仅在本区域内生效。` |
| `Global-Region` 顶栏主文案 | `当前受控合规区: Global-Region 海外独立部署实例。全部监控查询、参数变更与日志导出仅在本区域内生效。` |
| 顶栏右侧固定锁定徽章 | `跨区数据隔离已锁定` |
| 会话空闲计时提示 | `连续无操作满 {t_admin_idle_min} min 自动锁定会话` |
| 会话过期重认证提示 | `当前登录会话连续无操作已满 {t_admin_idle_min} min 并已失效。请重新完成多因素身份验证后继续操作。` |
| 高危弹窗二次锁定提示 | `目标生效区域锁定为 {region_code}，此操作不会同步至其他合规区域。` |
| 只读权限页面徽章 | `当前角色仅具只读查看权限` |

---

## 三、侧边栏一级分组与二级导航菜单文案

全系统菜单文案必须与路由表完全一致，禁止在面包屑、标签页标题或页面主标题中使用同义变体词。

| 导航层级 | 菜单标识键 | 标准中文名称 |
| :--- | :--- | :--- |
| 一级分组 | `nav.group.ops` | `开发运维与监控` |
| 二级菜单 | `nav.ops.slo_gates` | `SLO 与零容忍告警` |
| 二级菜单 | `nav.ops.ai_sanity` | `AI 编排与语种质量` |
| 二级菜单 | `nav.ops.providers_cache` | `供应商切流与缓存治理` |
| 二级菜单 | `nav.ops.domain_health` | `源站采集健康度` |
| 二级菜单 | `nav.ops.sanitized_logs` | `脱敏异常日志` |
| 一级分组 | `nav.group.business` | `业务运营与成本` |
| 二级菜单 | `nav.business.accounts_subs` | `账户活跃与订阅转化` |
| 二级菜单 | `nav.business.compute_margin` | `算力成本与毛利核算` |
| 二级菜单 | `nav.business.quota_analytics` | `配额分布与耗尽转化` |
| 二级菜单 | `nav.business.preset_demos` | `预置静态样帖管理` |
| 一级分组 | `nav.group.product` | `产品体验与实验` |
| 二级菜单 | `nav.product.listening` | `脱敏收听行为分析` |
| 二级菜单 | `nav.product.runtime_params` | `动态运行时参数` |
| 二级菜单 | `nav.product.ab_experiments` | `参数对照实验` |
| 一级分组 | `nav.group.governance` | `客服合规与审批审计` |
| 二级菜单 | `nav.governance.account_lookup` | `单点账户核查与补偿` |
| 二级菜单 | `nav.governance.erasure_tracking` | `数据擦除履约追踪` |
| 二级菜单 | `nav.governance.approvals` | `异人复核审批台` |
| 二级菜单 | `nav.governance.audit_logs` | `内部操作审计日志` |

---

## 四、核心指标卡标题与运行时参数字段标签

### 4.1 开发运维与 SLO 监控指标标题

| 契约指标或业务项 | 标准中文指标卡标题 | 门禁或单位副标题说明 |
| :--- | :--- | :--- |
| `client_sha256_verify_fail_total` | `端侧原文摘要校验失败计数` | `零容忍门禁阈值: 0 次` |
| `private_cache_cross_access_total` | `私有缓存跨账号越权访问计数` | `零容忍门禁阈值: 0 次` |
| `third_party_cookie_egress_total` | `第三方平台凭证出端拦截计数` | `零容忍门禁阈值: 0 次` |
| `zdr_real_uid_leak_total` | `编排链路真实身份标识泄漏计数` | `零容忍门禁阈值: 0 次` |
| `adjacent_speaker_voice_collision_total` | `相邻或父子发言人声线碰撞计数` | `零容忍门禁阈值: 0 次` |
| `ttfa_same_lang_cold_p95_ms` | `同语种冷启动首包延迟 P95 (ms)` | `SLO 门禁上限: 1500 ms` |
| `ttfa_cross_lang_cold_p95_ms` | `跨语种冷启动首包延迟 P95 (ms)` | `SLO 门禁上限: 2800 ms` |
| `ttfa_cache_hit_p95_ms` | `公共缓存命中首包延迟 P95 (ms)` | `SLO 门禁上限: 300 ms` |
| `ttfa_tuning_earcon_max_ms` | `调谐提示音起播最大延迟 (ms)` | `SLO 门禁上限: 500 ms` |
| `client_dom_clean_p95_ms` | `端侧网页结构清洗耗时 P95 (ms)` | `SLO 门禁上限: 120 ms` |
| `hedged_failover_switch_max_ms` | `主备语音对冲切换最大耗时 (ms)` | `SLO 门禁上限: 50 ms` |
| `audio_playback_stall_max_ratio` | `流式音频播放卡顿率 (%)` | `SLO 门禁上限: 0.1%` |
| `capacity_baseline_qps` | `区域实时请求吞吐量 (QPS)` | `容量设计基线: 100 QPS` |
| `tts_first_chunk_ms` | `供应商首包响应耗时 P95 (ms)` | `对冲触发阈值: {t_hedge_ms} ms，超时切换阈值: {t_tts_timeout_ms} ms` |
| `public_cache_hit_ratio` | `PUBLIC 公共缓存命中率 (%)` | `目标基准值: {eta_pub_target_pct}%` |
| `public_cache_storage_bytes` | `PUBLIC 公共缓存占用容量 (Bytes)` | `仅统计当前合规区域内容寻址对象` |
| `public_loudness_norm_queue` | `公共缓存响度标准化待处理任务数` | `归档目标: -16 LUFS，真峰值上限: -1.0 dBTP` |
| `private_cache_ttl_compliance` | `PRIVATE 私有缓存按时销毁达标率 (%)` | `物理销毁时限: {t_priv_ttl_min} min` |

### 4.2 运营核算、产品分析与合规履约指标标题

| 指标标识 | 标准中文指标卡标题 |
| :--- | :--- |
| `ops.active_sse_streams` | `当前实时并发音频流连接数` |
| `ops.tts_standard_audio_sec` | `实际采纳语音合成折算标准时长 (sec)` |
| `ops.tts_hedged_redundant_chars` | `并发对冲未采用冗余合成字符数` |
| `ops.tts_hedged_redundant_cost_pct` | `并发对冲冗余算力成本占比 (%)` |
| `ops.public_cache_saved_cost` | `PUBLIC 缓存命中节省估算金额` |
| `ops.tier_gross_margin_pct` | `订阅档位折算边际毛利率 (%)` |
| `ops.fup_429_accounts` | `触发单日公平使用上限账户数` |
| `ops.pre_play_402_count` | `起播前月度配额归零拦截次数` |
| `ops.mid_stream_handover_count` | `播报中途配额归零平滑离线接力次数` |
| `ops.demo_audio_duration_sec` | `样帖音频标准时长 (sec)` |
| `ops.demo_package_size_bytes` | `样帖资源包体积 (Bytes)` |
| `prod.session_completion_rate` | `有效播报会话整体完播率 (%)` |
| `prod.post_body_skip_rate` | `POST_BODY 阶段主动切帖离开率 (%)` |
| `prod.rewind_trigger_freq` | `单步快退重听触发均值 (次/会话)` |
| `prod.exp_avg_listen_sec` | `实验组单会话平均收听时长 (sec)` |
| `gov.remaining_monthly_quota_sec` | `当月剩余云端合成标准时长 (sec)` |
| `gov.erasure_elapsed_hours` | `级联擦除任务累计已耗时 (hours / min)` |

### 4.3 动态运行时参数 `runtime_params.schema.json` 全量字段标签

| 分组与字段名 | 标准中文表单标签 | 字段范围与量纲提示 |
| :--- | :--- | :--- |
| `selection.n_brief` | `BRIEF 档位入选评论条数上限` | `正整数，满足 1 <= n_brief < n_min` |
| `selection.n_min` | `STANDARD 档位入选评论最少条数` | `正整数，满足 n_brief < n_min <= n_max` |
| `selection.n_max` | `STANDARD 档位入选评论最多条数` | `正整数，满足 n_min <= n_max < n_deep` |
| `selection.n_deep` | `DEEP 档位入选评论条数上限` | `正整数，满足 n_max < n_deep` |
| `ingestion.n_pre_posts` | `收件箱预取帖子数量上限` | `正整数，最小值 1` |
| `ingestion.c_batch_comments` | `单批采集评论条数上限` | `正整数，最小值 10` |
| `ingestion.n_redir_max` | `外链采集最大重定向跳数` | `整数，取值范围 0 至 10` |
| `ingestion.b_max_bytes` | `单次网页采集响应最大体积 (Bytes)` | `整数，最小值 65536 Bytes` |
| `ingestion.tau_lineage` | `评论回复结构树置信度阈值` | `浮点数，大于 0.0 且小于等于 1.0` |
| `ingestion.ext_grab_timeout_ms` | `分享扩展抓取超时上限 (ms)` | `整数，取值范围 500 ms 至 2500 ms` |
| `reranker.w_u` | `重排社区互动信号权重` | `非负浮点数，满足 w_u + w_d + w_s > 0` |
| `reranker.w_d` | `重排文本信息密度权重` | `非负浮点数，满足 w_u + w_d + w_s > 0` |
| `reranker.w_s` | `重排观点异质度权重` | `非负浮点数，满足 w_u + w_d + w_s > 0` |
| `reranker.w_t` | `重排发布时间衰减权重` | `非负浮点数，最小值 0.0` |
| `reranker.l_sat` | `评论字符长度饱和基准值` | `正整数，最小值 1` |
| `reranker.theta_brief` | `BRIEF 档位最低信息密度准入阈值` | `开区间浮点数，满足 0 < theta_junk < theta_brief < 1` |
| `reranker.theta_junk` | `低信息评论过滤阈值` | `开区间浮点数，满足 0 < theta_junk < theta_brief < 1` |
| `reranker.beta_op` | `发帖人回复提权乘数` | `浮点数，严格大于 1.0` |
| `reranker.beta_warn` | `事实纠偏与风险提醒回复提权乘数` | `浮点数，严格大于 1.0` |
| `reranker.t_half_hours` | `评论时效性衰减半衰期 (hours)` | `正浮点数，严格大于 0.0 hours` |
| `synthesis.k_voice` | `单帖网友可用声线槽位数` | `整数，架构硬约束最小值为 4` |
| `synthesis.eta_pub_target_pct` | `PUBLIC 公共缓存目标命中率 (%)` | `浮点数，大于 0.0% 且小于 100.0%` |
| `synthesis.t_hedge_ms` | `语音合成并发对冲触发提前量 (ms)` | `整数，最小值 50 ms，且严格小于 t_tts_timeout_ms` |
| `synthesis.t_tts_timeout_ms` | `语音合成首包超时切换阈值 (ms)` | `整数，最小值 100 ms，且严格大于 t_hedge_ms` |
| `synthesis.t_utt_max_sec` | `单句合成音频最大允许时长 (sec)` | `整数，最小值 5 sec` |
| `synthesis.t_sil_max_ms` | `合成音频段内最大允许静音时长 (ms)` | `整数，最小值 200 ms` |
| `synthesis.t_priv_ttl_min` | `PRIVATE 私有缓存云端最长存活时间 (min)` | `正整数，最小值 1 min` |
| `synthesis.target_loudness_lufs` | `标准化积分响度目标值 (LUFS)` | `浮点数，标准归档基准 -16.0 LUFS` |
| `synthesis.max_true_peak_dbtp` | `音频真峰值硬限幅上限 (dBTP)` | `浮点数，标准归档上限 -1.0 dBTP` |
| `synthesis.pause_turn_ms` | `不同发言人轮次切换停顿时长 (ms)` | `整数，最小值 50 ms` |
| `synthesis.pause_topic_ms` | `主帖转评论话题切换停顿时长 (ms)` | `整数，最小值 50 ms` |
| `synthesis.pause_narrative_ms` | `叙事段落内部呼吸停顿时长 (ms)` | `整数，最小值 50 ms` |
| `client_limits.ext_ram_max_bytes` | `分享扩展进程内存硬上限 (Bytes)` | `整数，最大值 15728640 Bytes` |
| `client_limits.bg_ram_max_bytes` | `主应用后台播放内存基准限额 (Bytes)` | `整数，最小值 16777216 Bytes` |
| `client_limits.audio_lru_max_bytes` | `本机音频缓存淘汰上限 (Bytes)` | `整数，最大值 104857600 Bytes` |
| `client_limits.db_hwm_bytes` | `本机加密数据库自动清理触发容量阈值 (Bytes)` | `整数，最小值 10485760 Bytes` |
| `client_limits.disk_total_max_bytes` | `客户端本地存储总占用上限 (Bytes)` | `整数，最大值 419430400 Bytes` |
| `client_limits.unbookmarked_retention_days` | `未加星标条目本地保留天数 (days)` | `正整数，最小值 1 day` |
| `client_limits.audio_preload_buffer_sec` | `流式播放器起播预缓冲时长 (sec)` | `浮点数，最小值 2.0 sec` |
| `client_limits.prev_guard_sec` | `切回上一条手势重播判定阈值 (sec)` | `浮点数，最小值 1.0 sec` |
| `client_limits.rewind_step_sec` | `单次快退重听步进时长 (sec)` | `浮点数，最小值 5.0 sec` |
| `commercial.q_free_standard_sec` | `FREE 档位月度云端合成标准时长配额 (sec)` | `非负整数，按 1.0x 标准语速折算 sec` |
| `commercial.q_plus_standard_sec` | `PLUS 档位月度云端合成标准时长配额 (sec)` | `非负整数，按 1.0x 标准语速折算 sec` |
| `commercial.q_pro_standard_sec` | `PRO 档位月度云端合成标准时长配额 (sec)` | `非负整数，按 1.0x 标准语速折算 sec` |
| `commercial.p_plus_usd` | `PLUS 档位月度标准定价 (USD)` | `非负浮点数` |
| `commercial.p_pro_usd` | `PRO 档位月度标准定价 (USD)` | `非负浮点数` |
| `commercial.r_daily_fup` | `单账号单日采编与重生成调用上限 (次/day)` | `正整数，最小值 1` |

---

## 五、标准操作按钮文案

全系统按钮禁止使用单独的确认、提交或执行等无宾语动词，必须标明具体受控动作。

| 操作场景 | 主按钮文案 | 取消或次级按钮文案 |
| :--- | :--- | :--- |
| 异常日志检索与导出 | `查询脱敏日志` / `导出白名单日志` | `重置筛选条件` / `取消导出` |
| TTS 供应商治理 | `申请调整路由权重` / `紧急熔断此通道` | `恢复通道申请` / `放弃修改` |
| 公共缓存异常切片清理 | `清理指定哈希缓存` | `取消清理` |
| 服务端确认故障降级 | `开启区域故障降级` / `关闭区域故障降级` | `保持当前状态` |
| 供应商结算费率维护 | `保存结算费率表` | `丢弃未保存更改` |
| 预置静态样帖生命周期 | `上传静态样帖包` / `申请上架发布` / `申请下架样帖` | `返回样帖列表` |
| 动态参数校验与发布 | `执行黄金评测集校验` / `预览差异并提交审批` | `恢复当前线上值` / `申请回滚至此版本` |
| 参数对照实验管理 | `提交实验创建申请` / `申请胜出参数转全量` / `申请关停并回退对照组` | `返回实验列表` |
| 客服单点核查与补偿 | `执行单点核查` / `提交配额补偿申请` | `清空查询凭据` / `取消补偿申请` |
| 数据擦除异常干预 | `触发子步骤幂等重试` | `关闭步骤明细` |
| 异人复核审批台 | `批准并生效` / `驳回变更申请` | `撤回本人申请` / `关闭审阅面板` |

---

## 六、空状态说明文案

| 视图场景 | 空状态主标题 | 空状态客观说明文案 |
| :--- | :--- | :--- |
| 脱敏异常日志检索无匹配 | `未检索到匹配的脱敏异常记录` | `当前时间窗口与过滤条件下无异常上报。请放宽起止时间范围或核对输入的 ephemeral_task_id 是否完整。` |
| 异人复核待办列表为空 | `当前无待复核的变更单据` | `{region_code} 区域内所有已提交的参数变更、样帖发布、切流与配额补偿申请均已处理完毕。` |
| 参数对照实验列表为空 | `当前无运行中的参数对照实验` | `{region_code} 区域内全部线上流量均运行于基准生效参数版本。` |
| 客服单点核查初始未查询态 | `请输入精确客诉凭据执行单点核查` | `本页面禁止无条件浏览或遍历用户列表。请输入用户在客诉工单中提供的精确账户脱敏标识或应用商店订阅交易单号，并绑定外部工单编号后发起单点查询。` |
| 客服单点核查未命中记录 | `未在当前合规区域查找到对应账户` | `请核对输入的精确凭据字符串是否准确无误，或确认该用户注册归属区是否属于 {region_code}。` |
| 数据擦除监控无超时异常 | `当前无积压或超时的擦除任务` | `{region_code} 区域内近期发起的账户级联擦除请求均已在 24 hours 承诺时限内完成清理。` |
| `DEVOPS` 财务字段受限占位 | `商业单价与营收金额已按角色隐藏` | `当前登录角色为 DEVOPS，依据最小权限原则仅展示算力资源消耗量与并发流规模，不展示商业结算单价、订阅净营收与毛利率。` |

---

## 七、门禁阻断、安全拦截与告警确认文案

### 7.1 异人复核 Maker-Checker 自提自批拦截提示

* 审批面板置顶拦截说明：`禁止自提自批：当前变更单据由您本人的管理员账号发起。依据职责分离安全规范，必须由另一名具备 APPROVER 权限的独立管理员审阅并执行批准操作。您仅可撤回本人尚未生效的申请。`
* 后端接口强制拒绝报错：`操作已被权限门禁阻断：提交人与复核审批人不得为同一管理员账号。系统已记录本次越权审批尝试。`

### 7.2 跨区域访问与加密合规审计库物理拒绝提示

* 跨区权限令牌阻断提示：`跨区访问已被拒绝：您持有的身份令牌仅授权访问 {token_region}，无权读取或修改当前 {region_code} 实例的任何监控指标、账户状态或运行时参数。请切换至对应合规区域的独立管理入口登录。`
* 客服单点查询跨区归属拒绝：`单点核查已拦截：目标凭据不属于当前 {region_code} 合规区域。管理后台禁止跨区调阅账户数据。`
* 独立加密合规审计库拒绝提示：`访问已被物理隔离策略拒绝：独立加密合规审计库对日常管理后台全部角色不可见且不可检索。如需执行法定司法合规调阅，请按《安全工程与运维规范》走线下独立密钥授权流程。`

### 7.3 参数 Schema、跨字段不变量与离线黄金评测集失败提示

* 单字段类型或边界违规：`参数格式或范围校验未通过：字段 {field_name} 当前输入值为 {input_val}，违反契约边界约束 {constraint_expr}。请修正后再保存。`
* 入选评论条数不变量违规：`跨字段数学约束校验未通过：必须严格满足 1 <= n_brief < n_min <= n_max < n_deep。请检查 selection 分组各档位条数上下限关系。`
* 过滤阈值顺序不变量违规：`跨字段数学约束校验未通过：低信息过滤阈值 theta_junk 必须严格小于 BRIEF 准入阈值 theta_brief，且二者均须位于 0 到 1 开区间内。`
* 声线槽位架构硬约束违规：`架构安全约束校验未通过：网友可用声线槽位数 k_voice 不得小于 4。当前输入值会增加多发言人对话声线碰撞风险，系统已禁止提交。`
* 对冲与超时阈值倒置违规：`时延阈值关系校验未通过：并发对冲提前量 t_hedge_ms (ms) 必须严格小于首包超时切换阈值 t_tts_timeout_ms (ms)。`
* 离线黄金评测集回归门禁阻断：`离线黄金评测集回归门禁未通过，系统已自动阻断提审流转。失败项: {failed_gate_names}。请展开评测明细核对重排忠实度得分、相邻发言人零声线碰撞检查及首包延迟预估耗时 (ms)，修正参数后重新运行校验。`
* 实验组流量比例超限阻断：`实验流量分配超限：单个实验组允许分配的线上流量占比不得超过 {alpha_exp_max}%。请调低实验组流量比例后再提交。`

### 7.4 脱敏异常日志白名单导出确认与超限提示

* 导出模态框正文确认说明：`本次导出将严格执行字段白名单裁剪，导出文件仅包含时间戳、{region_code} 区域代码、服务名、版本号、ephemeral_task_id、错误枚举码、处理耗时 (ms) 及纯源码文件名与行号堆栈。请求体、响应体、请求头与局部变量已在序列化阶段物理丢弃。确认导出后，您的管理员账号、当前筛选条件及导出文件 SHA-256 摘要将同步写入只追加内部操作审计日志并留存不少于 {w_ops_audit_days} days。`
* 导出条数或体积超限阻断提示：`导出请求超出单次硬上限：当前筛选命中 {matched_count} 条记录，预估体积 {estimated_bytes} Bytes，超过单次允许上限 {n_log_exp_max} 条或 {b_log_exp_bytes} Bytes。请缩短查询时间范围或增加错误码过滤条件后重试。`

### 7.5 客服单点核查表单提示与人工补偿上限提示

* 精确凭据输入框辅助说明：`输入完整精确的账户脱敏标识或应用商店原始交易单号。系统不支持前缀匹配、后缀匹配或通配符检索。`
* 外部工单号必填报错：`请填写关联的外部客诉工单编号。未绑定有效客诉工单的单点查询请求将被拒绝。`
* 配额补偿超单笔上限报错：`补偿时长超出单笔限额：当前输入值为 {input_sec} sec，超过单笔工单允许申请的最高补偿上限 {q_comp_max_sec} sec。请核减秒数后重新提交。`
* 配额补偿提交成功回执：`人工配额补偿申请已提交，单据编号 {ticket_id}，申请补偿时长 {comp_sec} sec。单据当前处于待异人复核状态，经独立 APPROVER 批准后将自动写入 {region_code} 配额账本。`

### 7.6 P0 零容忍告警、毛利预警与数据擦除超时告警文案

* P0 零容忍计数器触发置顶告警：`P0 安全红线告警：{region_code} 区域检测到 {counter_name} 新增异常计数 {delta_count} 次，发生时间窗口 {window_start} 至 {window_end}，关联服务版本 {service_version}。系统已同步通知值班研发与安全负责人，请立即核查对应时间窗口的脱敏异常日志。`
* 边际毛利超阈值置顶预警：`算力成本异常预警：当前统计周期内 {tier_or_scope} 算力估算支出占同期折算订阅营收比例达到 {actual_cost_pct}%，已超过预设预警阈值 {theta_cost_warn}%。请核查并发对冲冗余占比、模型调用分布与结算费率配置。`
* 数据擦除临近时限预警：`数据擦除履约预警：擦除任务 {erasure_task_id} 累计已耗时 {elapsed_hours} hours {elapsed_min} min，距离 24 hours 承诺履约上限不足 4 hours。请值班运维立即检查未完成子存储域状态。`
* 数据擦除超时或步骤失败红色告警：`数据擦除合规告警：擦除任务 {erasure_task_id} 累计已耗时 {elapsed_hours} hours {elapsed_min} min，子步骤 {failed_step_name} 处于失败或超时未回执状态。请 DEVOPS 值班人员立即排查存储节点连接并点击触发子步骤幂等重试。`
* 服务端区域故障降级开启确认文案：`开启 {region_code} 区域服务端故障降级后，本区域客户端将切换至本机离线语音朗读模式，且在此期间豁免核销用户云端合成时长配额 (sec)。请在下方完整输入 {region_code} 并填写线上故障单号以确认执行，本次紧急操作将即时生效并写入事后强审计记录。`

---

## 八、契约枚举码与管理后台标准中文标签映射表

界面渲染状态徽章、下拉选项与错误横幅时，必须保留契约枚举原始代码，并在旁侧展示下表规定的唯一中文标签。

### 8.1 管理后台治理枚举 `contracts/admin/admin_enums.schema.json`

| 枚举类型 | 契约枚举原名 | 标准中文标签 |
| :--- | :--- | :--- |
| `AdminRole` | `DEVOPS` | `开发运维` |
| `AdminRole` | `PM` | `产品经理` |
| `AdminRole` | `OPERATIONS` | `业务运营` |
| `AdminRole` | `SUPPORT` | `客服支持` |
| `AdminRole` | `APPROVER` | `安全与治理审批` |
| `ChangeRequestKind` | `RUNTIME_PARAMS` | `动态运行时参数变更` |
| `ChangeRequestKind` | `PROVIDER_ROUTING` | `供应商主备切流权重调整` |
| `ChangeRequestKind` | `CLOUD_DEGRADE_SWITCH` | `服务端故障降级状态切换` |
| `ChangeRequestKind` | `STATIC_SAMPLE_POST` | `预置静态样帖资源变更` |
| `ChangeRequestKind` | `AB_EXPERIMENT` | `参数对照实验变更` |
| `ChangeRequestKind` | `QUOTA_COMPENSATION` | `人工客诉配额补偿` |
| `ApprovalStatus` | `DRAFT` | `草稿` |
| `ApprovalStatus` | `PENDING_APPROVAL` | `待异人复核` |
| `ApprovalStatus` | `APPROVED` | `已批准生效` |
| `ApprovalStatus` | `REJECTED` | `已驳回` |
| `ApprovalStatus` | `ROLLED_BACK` | `已回滚` |
| `ExperimentStatus` | `DRAFT` | `实验草稿` |
| `ExperimentStatus` | `RUNNING` | `线上运行中` |
| `ExperimentStatus` | `PAUSED` | `已暂停` |
| `ExperimentStatus` | `CONCLUDED` | `已完结归档` |
| `LlmPipelineStage` | `POST_SUMMARY` | `主帖摘要生成` |
| `LlmPipelineStage` | `COMMENT_SELECTION_AND_TRANSITION` | `评论选拔与串场过渡词生成` |
| `LlmPipelineStage` | `CROSS_LANG_TRANSLATION` | `跨语种独立逐条译制` |
| `LlmPipelineStage` | `SANITY_POLARITY_CHECK` | `跨语种安全极性与数值回检` |
| `TtsRouteRole` | `PRIMARY` | `主路合成通道` |
| `TtsRouteRole` | `BACKUP_HEDGED` | `备路并发对冲通道` |
| `CompensationReason` | `SYSTEM_FAULT_DEDUCTION` | `服务端合成异常误扣补偿` |
| `CompensationReason` | `STORE_CALLBACK_DELAY` | `应用商店订阅回调延迟补偿` |
| `CompensationReason` | `SLO_DEGRADATION_REDRESS` | `区域基础设施降级时长补偿` |
| `ErasureJobStatus` | `QUEUED` | `排队等待执行` |
| `ErasureJobStatus` | `IN_PROGRESS` | `子存储域级联清理中` |
| `ErasureJobStatus` | `RETRYING_SUBSTEP` | `失败子步骤幂等重试中` |
| `ErasureJobStatus` | `SLA_BREACH_RISK` | `临近 24 hours 承诺上限预警` |
| `ErasureJobStatus` | `COMPLETED` | `已完成擦除并脱敏归档` |
| `AuditActionKind` | `ADMIN_LOGIN` | `管理员登录` |
| `AuditActionKind` | `ADMIN_LOGOUT` | `管理员登出` |
| `AuditActionKind` | `CHANGE_REQUEST_SUBMIT` | `提交变更申请单` |
| `AuditActionKind` | `CHANGE_REQUEST_APPROVE` | `异人复核批准变更` |
| `AuditActionKind` | `CHANGE_REQUEST_REJECT` | `异人复核驳回变更` |
| `AuditActionKind` | `CHANGE_REQUEST_ROLLBACK` | `执行历史快照回滚` |
| `AuditActionKind` | `EMERGENCY_TTS_CIRCUIT_BREAK` | `触发供应商通道紧急熔断` |
| `AuditActionKind` | `PUBLIC_CACHE_PURGE` | `按哈希清理异常公共缓存切片` |
| `AuditActionKind` | `SANITIZED_LOG_EXPORT` | `导出白名单脱敏异常日志` |
| `AuditActionKind` | `RATE_CARD_UPDATE` | `更新供应商商业结算费率表` |
| `AuditActionKind` | `SINGLE_ACCOUNT_LOOKUP` | `执行客服单点精确账户核查` |
| `AuditActionKind` | `ERASURE_SUBSTEP_RETRY` | `触发数据擦除失败子步骤重试` |
| `AdminErrorCode` | `ADMIN_UNAUTHENTICATED` | `身份凭证无效或未登录` |
| `AdminErrorCode` | `ADMIN_MFA_REQUIRED` | `缺少多因素身份验证` |
| `AdminErrorCode` | `ADMIN_SESSION_IDLE_EXPIRED` | `会话连续无操作超时失效` |
| `AdminErrorCode` | `ADMIN_REGION_MISMATCH` | `管理员令牌与当前实例合规区域不匹配` |
| `AdminErrorCode` | `ADMIN_RBAC_FORBIDDEN` | `当前角色无此操作或模块访问权限` |
| `AdminErrorCode` | `MAKER_CHECKER_VIOLATION` | `违反异人复核规则，禁止本人审批本人发起的变更` |
| `AdminErrorCode` | `SCHEMA_INVARIANT_VIOLATION` | `违反参数类型范围或跨字段数学约束` |
| `AdminErrorCode` | `GOLDEN_GATE_REJECTED` | `离线黄金评测集回归门禁未通过` |
| `AdminErrorCode` | `COMPENSATION_CAP_EXCEEDED` | `申请补偿时长超过单笔工单最高秒数上限` |
| `AdminErrorCode` | `EXPORT_LIMIT_EXCEEDED` | `脱敏日志导出超过单次条数或字节体积上限` |
| `AdminErrorCode` | `EXACT_CREDENTIAL_REQUIRED` | `缺少精确查询凭据或关联客诉工单号` |
| `AdminErrorCode` | `RESOURCE_NOT_FOUND` | `当前合规区域内未找到目标资源` |

### 8.2 跨端共享领域枚举 `contracts/domain_enums.schema.json`

| 枚举类型 | 契约枚举原名 | 标准中文标签 |
| :--- | :--- | :--- |
| `RegionCode` | `CN-Region` | `中国大陆合规区` |
| `RegionCode` | `Global-Region` | `海外合规区` |
| `CacheDomain` | `PUBLIC` | `公开内容寻址缓存域` |
| `CacheDomain` | `PRIVATE` | `私有加密隔离缓存域` |
| `SubscriptionTier` | `FREE` | `免费基础档` |
| `SubscriptionTier` | `PLUS` | `标准订阅档` |
| `SubscriptionTier` | `PRO` | `专业订阅档` |
| `LanguageTier` | `TIER_1` | `一类全情绪合成语种` |
| `LanguageTier` | `TIER_2` | `二类基础情绪收敛语种` |
| `LanguageTier` | `TIER_3` | `三类原音直出限制语种` |
| `UtteranceKind` | `HOST_TRANSITION` | `主持人串场过渡词` |
| `UtteranceKind` | `SAME_LANG_VERBATIM` | `同语种免译原文直读` |
| `UtteranceKind` | `CROSS_LANG_TRANSLATED` | `跨语种独立译制播报` |
| `UtteranceKind` | `MEDIA_NOTICE` | `纯媒体占位提示语` |
| `DirectorMode` | `SOLO_RADIO` | `单人电台播报` |
| `DirectorMode` | `ROUNDTABLE` | `多角色圆桌讨论` |
| `DirectorMode` | `FIRESIDE` | `双人深度对谈` |
| `DirectorMode` | `RAPID_FIRE` | `快节奏观点速览` |
| `DirectorMode` | `CROWDSOURCED_LIST` | `众包清单归纳` |
| `DensityTier` | `BRIEF` | `精简密度档` |
| `DensityTier` | `STANDARD` | `标准密度档` |
| `DensityTier` | `DEEP` | `深度密度档` |
| `PerPostOverride` | `AUTO` | `跟随全局目标语种自动路由` |
| `PerPostOverride` | `TRANSLATED_ONLY` | `强制译为目标语种` |
| `PerPostOverride` | `ORIGINAL_AUDIO` | `保持原帖语种原音播报` |
| `UnitKind` | `POST_BODY` | `主帖正文单元` |
| `UnitKind` | `VIDEO_TRANSCRIPT` | `视频字幕转写单元` |
| `UnitKind` | `COMMENT` | `网友评论单元` |
