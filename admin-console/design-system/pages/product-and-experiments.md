# 产品体验分析与动态参数实验页面设计规范

## 一、管辖边界声明与符号说明

### 1.1 管辖边界声明

* 主管收录范围：本文档定义产品优化与配置实验中心下属路由 `/product/listening-behavior`、`/product/runtime-params` 与 `/product/ab-experiments` 的页面结构、枚举交叉分析图表、契约参数分组表单、多级前置自动校验反馈及参数对照实验显著性对比表，继承并细化 `admin-console/design-system/MASTER.md`。
* 绝对排他范围：离线重排算子训练与黄金评测基准集样本构建归口《AI 采编策略与评测规范》及 `eval/`；跨端参数 Schema 定义真值归口 `contracts/runtime_params.schema.json`。本模块严禁展示任何帖子标题、原帖或评论正文及原始外链，严禁提供任何自由文本提示词输入框或系统指令编辑框，严禁展示第三方平台互动热度计数或楼层顺位称谓。

### 1.2 自定义符号与外部参数接口说明

| 符号代号 | 物理或业务意义 | 量纲与数学约束 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $\eta_{\text{comp\_target}}$ | 有效播报会话的目标收听完播率基准值 | 百分比，$\eta_{\text{comp\_target}} \in (0, 100\%)$ | `docs/prd.md`、`admin-console/docs/admin_prd.md` |
| $[N_{\min}, N_{\max}]$ | `STANDARD` 密度档位下单帖入选播报评论条数区间 | 正整数，$1 \le N_{\min} \le N_{\max}$ | `contracts/runtime_params.schema.json` |
| $N_{\text{brief}}, N_{\text{deep}}$ | `BRIEF` 与 `DEEP` 密度档位入选评论条数上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min} \le N_{\max} < N_{\text{deep}}$ | `contracts/runtime_params.schema.json` |
| $w_u, w_d, w_s, w_t$ | 重排算子中互动信号、信息密度、观点异质度与时间衰减权重 | 非负实数，$w_u + w_d + w_s > 0$ | `contracts/runtime_params.schema.json` |
| $\theta_{\text{brief}}, \theta_{\text{junk}}$ | `BRIEF` 最低信息密度准入阈值与低信息过滤阈值 | 无量纲实数，$0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$ | `contracts/runtime_params.schema.json` |
| $K_{\text{voice}}$ | 单帖会话除主持人与发帖人外可用网友声线槽位数 | 正整数，$K_{\text{voice}} \ge 4$ | `contracts/runtime_params.schema.json` |
| $T_{\text{hedge}}, T_{\text{tts\_timeout}}$ | 主线语音合成触发对冲提前量与首包超时切换阈值 | 毫秒 `ms`，$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | `contracts/runtime_params.schema.json` |
| $\alpha_{\text{exp\_max}}$ | 参数对照实验单个实验组允许分配的最大线上流量占比 | 百分比，$\alpha_{\text{exp\_max}} \in (0, 50\%]$ | `admin-console/docs/admin_prd.md`、《AI 采编策略与评测规范》 |

---

## 二、脱敏收听行为分析视图 `/product/listening-behavior`

### 2.1 分段完播与中断位置分析区

上半屏基于客户端脱敏枚举事件展示收听连续性指标，不关联任何具体内容标识：
1. 核心体验指标行：并排展示有效会话整体完播率及与目标值 $\eta_{\text{comp\_target}}$ 的差值、`UnitKind` 为 `POST_BODY` 含 `VIDEO_TRANSCRIPT` 阶段主动切帖离开率、`COMMENT` 序列前段与中段跳过率、单会话触发快退重听 `rewind_step_sec` `sec` 的平均次数，以及弱网或无网环境下本机离线语音朗读触发占比。
2. 播报进度留存曲线图：横轴为播报序列归一化进度百分比 `0%` 至 `100%`，纵轴为在线留存收听会话比例，使用垂直参考线标出 `POST_BODY` 与 `COMMENT` 阶段切换边界，水平虚线标出目标完播率 $\eta_{\text{comp\_target}}$。

### 2.2 结构化导播偏好交叉洞察区

下半屏展示纯封闭枚举偏好的选配分布及对完播率与次周留存的影响：
* 导播模式 `DirectorMode` 对比条形图：覆盖 `SOLO_RADIO`、`ROUNDTABLE`、`FIRESIDE`、`RAPID_FIRE`、`CROWDSOURCED_LIST` 各模式的选配占比与平均完播率。
* 密度与语种策略分布卡：分别展示 `DensityTier` 即 `BRIEF`、`STANDARD`、`DEEP` 选配占比，`PerPostOverride` 即 `AUTO`、`TRANSLATED_ONLY`、`ORIGINAL_AUDIO` 选配占比，播放倍速档位分布及反转加权布尔开关开启率。
* 偏好组合交叉矩阵表：采用结构化 `<Table>` 展示高频导播枚举组合对应的有效会话占比、平均收听时长 `sec`、完播率及次周留存率。

---

## 三、动态运行时参数配置中心视图 `/product/runtime-params`

### 3.1 契约分组导航与角色编辑边界

主工作区顶部提供历史版本下拉对照器与 `查看生效版本历史` 按钮；主体采用 `shadcn/ui` `<Tabs defaultValue="selection">` 完整映射 `contracts/runtime_params.schema.json` 的全部参数分组：

| 参数分组键名 | 包含契约字段 | 显式物理单位标注 | 可提交变更申请的角色 |
| :--- | :--- | :--- | :--- |
| `selection` | `n_brief`, `n_min`, `n_max`, `n_deep` | 条 | `PM` |
| `ingestion` | `n_pre_posts`, `c_batch_comments`, `n_redir_max`, `b_max_bytes`, `tau_lineage`, `ext_grab_timeout_ms` | `b_max_bytes` 标 `Bytes`，`ext_grab_timeout_ms` 标 `ms` | `DEVOPS` |
| `reranker` | `w_u`, `w_d`, `w_s`, `w_t`, `l_sat`, `theta_brief`, `theta_junk`, `beta_op`, `beta_warn`, `t_half_hours` | `t_half_hours` 标 `hours` | `PM` |
| `synthesis` | `k_voice`, `eta_pub_target_pct`, `t_hedge_ms`, `t_tts_timeout_ms`, `t_utt_max_sec`, `t_sil_max_ms`, `t_priv_ttl_min`, `target_loudness_lufs`, `max_true_peak_dbtp`, `pause_turn_ms`, `pause_topic_ms`, `pause_narrative_ms` | 对应标注 `%`, `ms`, `sec`, `min`, `LUFS`, `dBTP` | `DEVOPS` 全字段；`PM` 仅限全部 `pause_*_ms` 停顿字段 |
| `client_limits` | `ext_ram_max_bytes`, `bg_ram_max_bytes`, `audio_lru_max_bytes`, `db_hwm_bytes`, `disk_total_max_bytes`, `unbookmarked_retention_days`, `audio_preload_buffer_sec`, `prev_guard_sec`, `rewind_step_sec` | 对应标注 `Bytes`, `days`, `sec` | `DEVOPS` |
| `commercial` | `q_free_standard_sec`, `q_plus_standard_sec`, `q_pro_standard_sec`, `p_plus_usd`, `p_pro_usd`, `r_daily_fup` | 配额时长标 `sec`，定价标 `USD` | `OPERATIONS` |

当前登录角色无编辑权限的参数分组，输入框统一设为 `readOnly` 并填充 `--bg-muted` 底色，分组标题右侧渲染 `<Lock />` 与 `当前角色只读` 标签。所有参数控件严格限定为数值输入框 `<input type="number">`，严禁渲染任何自由文本指令框。

### 3.2 多级前置自动校验门禁与提审反馈区

页面右侧或底部固定挂载 `aria-live="polite"` 校验状态面板，按顺序执行并可视化展示以下门禁结果：
1. Schema 类型与跨字段数学不变量校验：管理员输入失焦 `onBlur` 时即时校验单字段上下界及跨字段关系，逐条展示检验状态项：`1 <= n_brief < n_min <= n_max < n_deep`、`0 < theta_junk < theta_brief < 1`、`w_u + w_d + w_s > 0`、`k_voice >= 4`、`0 < t_hedge_ms < t_tts_timeout_ms`。任一条件不成立时，对应输入项渲染 `--status-p0-critical` 红色边框与具体违反公式说明，并锁死后续评测与提审按钮。
2. 离线黄金评测集自动回归门禁：当待提交变更包含 `selection`、`reranker` 或 `synthesis` 分组字段时，必须点击 `执行黄金评测集校验` 触发后端针对 `eval/fixtures/golden_suite.json` 的脱敏回归验证。面板实时展示重排忠实度达标状态、相邻与父子发言人零声线碰撞达标状态、首包时延预估达标状态；若任一回归项失败，面板切换为红色阻断告警并禁止流转至人工审批。
3. 字段级 Diff 确认与提交异人审批：前置自动门禁全部显示绿色 `<CheckCircle2 />` 通过后，激活 `预览差异并提交审批` 按钮，弹出模态框展示当前线上值与目标值的结构化 Diff 表，填写封闭变更事由枚举及关联需求单号后提交至 `/governance/approvals`。

### 3.3 历史快照与一键回滚交互

点击 `查看生效版本历史` 打开侧滑抽屉，按生效时间倒序列出本区域历史参数版本号、生效时间、提交人、复核审批人及变更摘要。点击任一历史稳定版本的 `申请回滚至此版本` 按钮，自动生成将当前值恢复为该历史快照的 Diff 预览单并走快速复核通道。

---

## 四、参数对照实验管理视图 `/product/ab-experiments`

### 4.1 实验列表与创建抽屉

1. 实验主列表：按运行中、待异人复核、已完结关停分类展示当前合规区域实验单，列包含实验唯一编码、互斥分桶层标识、实验参数名列表、实验组流量分配比例、运行时长 `hours` / `days`、门禁状态与操作入口。
2. 受控创建实验抽屉：仅对 `PM` 开放。参数选择器严格限定在可实验白名单数值字段即 `w_u`、`w_d`、`w_s`、`w_t`、`theta_brief`、`theta_junk`、`pause_turn_ms`、`pause_topic_ms`、`pause_narrative_ms` 内；实验组线上流量比例数字框上限硬性绑定 $\alpha_{\text{exp\_max}}$，且自动校验所选互斥实验层剩余可用桶容量；提交前同样强制执行 Schema 边界与离线黄金评测集回归校验。

### 4.2 实验显著性同屏对比与推全闭环

点击单个实验进入详情区，渲染标准统计显著性对比表：
* 核心评估行固定包含：有效播报完播率、单会话平均收听时长 `sec`、首包出声延迟 P95 `ms`、主动切帖率及单会话平均估算算力成本。
* 列依次展示：基准对照组样本量与均值、实验组样本量与均值、相对变化百分比、`95%` 置信区间范围、内嵌水平误差棒、`p-value` 及统计结论徽章。
* 决策操作区：若护栏指标如首包延迟 P95 `ms` 或主动切帖率出现统计显著劣化，`申请胜出参数转全量` 按钮自动禁用并提示护栏退化，仅保留 `申请关停并回退对照组` 按钮；各项指标达标时，点击转全量将自动预填参数变更申请单送交 `APPROVER` 复核。
