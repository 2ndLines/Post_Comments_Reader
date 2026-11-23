# 开发运维监控与基础设施治理页面设计规范

## 一、管辖边界声明与符号说明

### 1.1 管辖边界声明

* 主管收录范围：本文档定义开发运维中心下属路由 `/ops/slo-gates`、`/ops/ai-sanity`、`/ops/providers-cache`、`/ops/domain-health` 与 `/ops/sanitized-logs` 的页面级布局网格、组件状态、筛选交互及高危操作确认流程，继承并细化 `admin-console/design-system/MASTER.md`。
* 绝对排他范围：商业营收核算与配额分布归口 `operations-and-cost.md`；动态运行时参数全量编辑归口 `product-and-experiments.md`；异人审批队列与内部审计检索归口 `support-compliance-and-approvals.md`。本模块全部视图严禁展示、预览、下载或导出原帖及评论正文、完整原始外链、请求体与响应体原文、`PRIVATE` 私有缓存音频内容或第三方平台 Cookie。

### 1.2 自定义符号与外部参数接口说明

| 符号代号 | 物理或业务意义 | 量纲与数学约束 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $T_{\text{hedge}}$ | 主线语音合成触发备用路并发对冲的提前量阈值 | 毫秒 `ms`，$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | `contracts/runtime_params.schema.json` |
| $T_{\text{tts\_timeout}}$ | 主线语音合成首包超时切换至备用路的阈值 | 毫秒 `ms`，整数 $\ge 100$ | `contracts/runtime_params.schema.json` |
| $\eta_{\text{pub}}$ | `PUBLIC` 公开缓存域云端音频切片命中率目标值 | 百分比，$\eta_{\text{pub}} \in (0, 100\%)$ | `contracts/runtime_params.schema.json` |
| $T_{\text{priv\_ttl}}$ | `PRIVATE` 私有缓存云端加密对象最长存活时间 | 分钟 `min`，整数 $\ge 1$ | `contracts/runtime_params.schema.json` |
| $N_{\text{log\_exp\_max}}$ | 单次脱敏异常日志导出的最大记录条数上限 | 条，正整数 | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |
| $B_{\text{log\_exp\_bytes}}$ | 单次脱敏异常日志导出的最大文件体积上限 | 字节 `Bytes`，正整数 | `admin-console/docs/admin_prd.md`、《管理后台系统设计文档》 |

---

## 二、SLO 与零容忍告警视图 `/ops/slo-gates`

### 2.1 页面布局与信息层级

页面自上而下采用固定优先级垂直堆叠结构：
1. 页面标题与时间窗口控制栏：左侧为页面主标题，右侧提供时间跨度选择器 `15 min`、`1 hour`、`6 hours`、`24 hours`、`7 days`，自动刷新开关及 `DEVOPS` 专属的 `配置告警通知规则` 按钮；`PM` 与 `APPROVER` 角色访问时隐藏该配置按钮并展示只读标签。
2. 首屏置顶 P0 零容忍红线计数器网格：桌面宽屏采用等宽卡片并排展示 `contracts/slo_gates_config.json` 定义的全部零容忍安全计数器，包括 `client_sha256_verify_fail_total`、`private_cache_cross_access_total`、`third_party_cookie_egress_total`、`zdr_real_uid_leak_total` 与 `adjacent_speaker_voice_collision_total`。
3. 核心时延分位数趋势图区：采用双列网格渲染多序列线性折线图，同屏对比 P50、P95、P99 实测曲线与门禁水平虚线，覆盖 `ttfa_same_lang_cold_p95_ms` 门禁 `1500 ms`、`ttfa_cross_lang_cold_p95_ms` 门禁 `2800 ms`、`ttfa_cache_hit_p95_ms` 门禁 `300 ms`、`ttfa_tuning_earcon_max_ms` 门禁 `500 ms`、`client_dom_clean_p95_ms` 门禁 `120 ms` 及 `hedged_failover_switch_max_ms` 门禁 `50 ms`。
4. 播放稳定性与吞吐量区：双列并排展示音频播放卡顿率趋势图对比门禁 `audio_playback_stall_max_ratio` 即 `0.1%`，以及区域实时吞吐量 QPS 趋势图对比容量基线 `capacity_baseline_qps` 即 `100 QPS`。

### 2.2 P0 计数器异常触发视觉规则

* 正常状态：计数值等于 `0` 时，卡片渲染标准边框 `--border-default`，数值采用 `24px` 等宽字体 `--text-primary`，右上角展示绿色 `<CheckCircle2 />` 与 `正常` 标签。
* 红线告警状态：任一计数器在统计窗口内出现大于 `0` 的增量时，整张卡片立即切换为 `--status-p0-critical` 表面底色与 `2px` 红色实线边框，同时在页面顶部插入 `aria-live="assertive"` 高优告警条，卡片底部展开显示最近异常发生起止时间窗口、关联服务版本号与一键跳转至 `/ops/sanitized-logs` 的预填过滤链接。

---

## 三、AI 编排与语种质量视图 `/ops/ai-sanity`

### 3.1 语种与播报单元结构分布区

上半屏采用双栏横向堆叠条形图与配套数值明细表，零文本接触展示编排请求分布：
* 左栏展示 `LanguageTier` 请求占比，枚举项固定为 `TIER_1`、`TIER_2`、`TIER_3`，并在副指标行单独列出 `TIER_3` 原音直出拦截率与 `TIER_2` 情绪标签收敛占比。
* 右栏展示 `UtteranceKind` 生成片段占比，枚举项固定为 `HOST_TRANSITION`、`SAME_LANG_VERBATIM`、`CROSS_LANG_TRANSLATED`、`MEDIA_NOTICE`。

### 3.2 在线安全门禁 `OnlineStreamingSanityGuard` 拦截监控区

下半屏采用核心拦截率指标卡与时间序列折线图组合，逐项展示以下结构化安全比率：
* 幻觉 `unit_id` 丢弃率；
* 低结构置信度 `lineage_degraded` 平铺降级率；
* 跨语种语义极性或关键数值回检失败触发的重试率与最终阻断率；
* 主持人串场词命中未授权实体回退至静态安全模板的比例；
* 区域出声前合规机审触发的单条评论剔除率与整帖中止率。

---

## 四、供应商切流与缓存治理视图 `/ops/providers-cache`

### 4.1 服务端确认故障降级置顶控制条

页面顶部设独立高危控制面板，展示当前合规区域的服务端故障降级状态：
* 常态关闭时显示绿色运行徽章；当区域内云端编排或语音合成服务全线不可用时，`DEVOPS` 可点击 `开启区域故障降级` 打开模态确认框 `<Dialog>`。
* 确认框内必须二次渲染当前 `RegionCode` 锁定徽章，要求手动输入当前 `RegionCode` 精确字符串及故障事件单号方可激活提交按钮；开启后本区域客户端切换本机离线语音朗读并豁免云端配额核销，同时自动向内部审计库写入事后强审计记录。

### 4.2 主备 TTS 通道健康度与切流表

采用 `shadcn/ui` `<Table>` 按供应商行级展示：通道角色主路或备路、当前路由权重百分比、首包响应耗时 P50 与 P95 `ms`、合成失败率、超出 $T_{\text{hedge}}$ `ms` 触发并发对冲比率、超出 $T_{\text{tts\_timeout}}$ `ms` 实际切换至备路比率及通道健康状态徽章。
* 常规权重调整：`DEVOPS` 点击 `申请调整权重` 打开表单弹窗，修改主备分配比例并填写变更依据，提交后进入 `/governance/approvals` 待 `APPROVER` 异人复核生效。
* 单路紧急熔断：`DEVOPS` 点击单行 `紧急熔断此通道` 按钮并填写事故编号后可即时摘除故障供应商流量，界面状态徽章立即切换为已熔断并触发事后强审计通知。

### 4.3 公私隔离缓存域 `CacheDomain` 双栏治理面板

| 缓存域枚举 | 可见指标项与物理单位 | 允许的管理操作 | 绝对禁止的界面元素 |
| :--- | :--- | :--- | :--- |
| `PUBLIC` | 切片命中率与目标值 $\eta_{\text{pub}}$ 差值、对象存储占用容量 `Bytes`、异步 `-16 LUFS` 且真峰值上限 `-1.0 dBTP` 标准化归档队列积压任务数、归档失败重试数 | `DEVOPS` 可输入精确 `64` 位小写十六进制 `Sha256Hex` 内容寻址哈希，经弹窗确认后清理编码异常的公共缓存切片 | 禁止按外链 URL 明文检索缓存，禁止批量清空全库公共缓存而无异人审批 |
| `PRIVATE` | 当前活跃加密缓存对象计数、在 $T_{\text{priv\_ttl}}$ `min` 时限内完成物理销毁的达标率 | 纯只读监控，无任何单对象操作入口 | 严禁渲染音频试听播放器、文件下载链接、密钥查看器或用户关联反查入口 |

---

## 五、源站采集健康度视图 `/ops/domain-health`

1. 泛化主域名脱敏硬约束：页面表格首列仅允许渲染剥离协议、路径、查询字符串与锚点后的源站泛化主域名，前端组件层额外执行正则校验，若检测到包含斜杠 `/`、问号 `?` 或井号 `#` 的字符串则拒绝渲染并上报脱敏异常。
2. 监控列与异常排序：表格列依次为源站泛化主域名、周期内上报采集总次数、采集成功率、采集超时率、`lineage_degraded` 评论回复结构降级率、对比历史基线偏移量及预警状态徽章。默认按基线负向偏离幅度降序排列，辅助客户端研发识别外部站点 DOM 结构变更。

---

## 六、脱敏异常日志检索与白名单导出视图 `/ops/sanitized-logs`

### 6.1 结构化筛选栏

顶部筛选表单包含：起止时间范围选择器、服务组件下拉单选或多选框限定 `backend-bff` 与 `backend-orchestrator`、标准错误枚举码选择器、HTTP 或 gRPC 状态码数字输入框、匿名任务标识 `ephemeral_task_id` 精确输入框及 `查询日志`、`重置筛选`、`白名单导出` 按钮。

### 6.2 白名单详情抽屉与受限导出弹窗

1. 日志行与侧滑抽屉 `<Sheet>`：点击单行异常记录在右侧展开只读详情抽屉，仅渲染以下白名单字段：时间戳、`RegionCode`、服务组件名、服务版本号、`ephemeral_task_id`、错误枚举码、请求处理耗时 `ms`、纯源码文件名及行号调用栈。界面彻底移除请求头、请求体、响应体及局部变量面板。
2. 白名单裁剪导出确认 `<Dialog>`：仅对 `DEVOPS` 开放。弹窗内显式列出当前筛选命中的记录条数与预估导出体积 `Bytes`，实时比对上限 $N_{\text{log\_exp\_max}}$ 与 $B_{\text{log\_exp\_bytes}}$；若超出任一上限则禁用确认导出按钮并提示缩小时间范围。导出执行前展示白名单字段清单与审计告知，确认后生成文件并将导出人、筛选条件及导出文件 `Sha256Hex` 摘要同步写入内部操作审计表。
