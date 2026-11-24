# Post&Comments Reader 管理后台 — 系统设计文档 (Admin Console SDD)

---

## 一、文档管辖边界、版本履历与符号规范

### 1.1 管辖边界声明 (Scope & Responsibility)

* **主管收录范围 (In-Scope)**：本文档定义 `Post&Comments Reader` 管理后台（`admin-console`）的全栈系统架构与工程契约映射，仅主管以下事项：
  * 中国大陆合规区（`CN-Region`）与海外合规区（`Global-Region`）管理后台物理隔离部署拓扑及企业零信任身份接入架构；
  * 同构 `TypeScript` 前后端全栈分层架构（`admin-console/server` 端口适配器架构与 `admin-console/web` 协议驱动视图架构）；
  * 角色权限拦截（RBAC）、职责分离异人复核（Maker-Checker）确定性状态机与数据库引擎级只追加（Append-Only）操作审计机制；
  * 动态运行时参数多级前置门禁管线（JSON Schema 数学不变量断言与离线黄金评测集回归阻断）及版本原子回滚机制；
  * 脱敏可观测性聚合、算力与对冲冗余成本核算、白名单裁剪异常日志导出、单点精确客服核查及数据擦除履约状态追踪机制；
  * 适配多智能体并发协作的进程内免端口自闭环联调拓扑与自动化验收门禁。
* **绝对排他范围 (Out-of-Scope)**：
  * **主产品绝对禁区延伸约束**：严禁引入任何本地截图上传或光学字符识别（OCR）模块；严禁在管理后台任何存储表、缓存、接口载荷或导出文件中记录、传输或展示**用户私有播报**的原帖/评论正文、完整原始外链、私有域解密音频或第三方平台登录 Cookie；严禁引入自由文本提示词（Prompt）字段；严禁建设内容推荐榜单或第三方平台互动热度计数、楼层顺位称谓相关组件。
  * **公开推荐流策展代理边界（2026-11-22 专项决议）**：管理服务端通过 `/admin/v1/operations/recommended-feed/*` 代理本区域 BFF 的公开编辑推荐流策展接口（仅面向非隐私公开资产，与用户私有域完全隔离）。所有代理路由必须实施严格 `Zod .strict()` 载荷校验、`RegionCode` 强锁定（跨区请求一律返回 `403 ADMIN_REGION_MISMATCH`）、写操作幂等锁与只追加 `admin_audit_logs` 审计记录（审计快照仅记录操作类型、资源 ID 与结构化元数据，严禁落盘正文或原始外链）。
  * **独立加密合规审计库物理断连**：法规要求独立留存的加密合规审计库与本管理后台网络及密钥完全物理隔离，本系统不配置任何指向该合规审计库的数据源连接或密钥读取权限（其司法合规调阅规程归口《安全工程与运维规范》）。
  * **外部权威归口领域**：后台业务范围与产品体验目标归口 `admin-console/docs/admin_prd.md`；主业务流式网关与安全编排引擎内部架构归口 `docs/sdd.md`；界面视觉规范、配色排版与微文案词表归口 `admin-console/design-system/`；订阅定价、月度配额精算真值与商业合同单价归口《商业化精算与配额配置表》。

### 1.2 文档元数据与版本履历

* **文档名称**：Post&Comments Reader 管理后台系统设计文档 (Admin Console SDD)
* **版本号**：v1.1.0
* **权威上游基线**：`admin-console/docs/admin_prd.md`（v1.1.0）、`docs/sdd.md`（v2.6.0）及 `contracts/`、`contracts/admin/` 冻结契约
* **全栈技术基线**：
  * 管理端服务端（`admin-console/server`）：`Node.js` / `TypeScript` / `Hono` / `Zod`（复用本机 `pnpm`、`Biome`、`Vitest` 工具链）
  * 管理端 Web 前端（`admin-console/web`）：`React` / `TypeScript` / `Vite`（对接 `admin-console/design-system/` 设计规范与微文案契约）
  * 治理与审计持久化：区域独立关系型存储（契约定义见 `contracts/admin/admin_db_schema.sql`，本地验证采用 SQLite / 内存确定性适配器）

| 版本号 | 发布日期 | 变更类型 | 核心架构设计说明 |
| :--- | :--- | :--- | :--- |
| **v1.1.0** | 2026-11-24 | 安全基线与代理边界升级 | 启用 HS256 JWT 密码学验签、过期与吊销校验、登录/登出强审计、写接口 CSRF 校验与显式 CORS 白名单；补充公开推荐流策展代理的严格契约与区域强锁定约束；补充运行时参数字段组级 RBAC 与版本化费率表追加落库设计。 |
| **v1.0.0** | 2026-11-20 | 初始创建 | 确立区域物理隔离零信任管理网关、同构 TypeScript 端口适配器分层架构、DDL 级异人复核与只追加审计约束、参数黄金集前置门禁及白名单日志导出架构。 |

### 1.3 自定义符号与外部依赖参数说明

本文档引用的跨规范工程符号与待标定治理参数统一采用抽象符号与参数接口表达，严禁在源码实现中将待标定阈值硬编码为固定常量：

| 符号代号 | 物理或工程意义 | 量纲与数学约束 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $[N_{\min}, N_{\max}]$ | `STANDARD` 档位单帖入选评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$ | 配置注入 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $N_{\text{brief}}, N_{\text{deep}}$ | `BRIEF` 与 `DEEP` 档位单帖入选评论上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 配置注入 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $\theta_{\text{brief}}, \theta_{\text{junk}}$ | `BRIEF` 最低信息密度准入阈值与灌水过滤阈值 | 无量纲实数，$0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$ | 配置注入 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $K_{\text{voice}}$ | 单帖会话网友多角色声线槽位数 | 正整数，硬约束 $K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $T_{\text{hedge}}, T_{\text{tts\_timeout}}$ | 主线语音合成触发对冲提前量与首包超时切换阈值 | 毫秒（`ms`），$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | 配置注入 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $T_{\text{priv\_ttl}}$ | `PRIVATE` 域加密音频对象云端最长存活时间 | 分钟（`min`），正整数 | 配置注入 | `docs/sdd.md`、`contracts/runtime_params.schema.json` |
| $Q_{\text{free}}, Q_{\text{plus}}, Q_{\text{pro}}$ | 各订阅档位月度按 `1.0x` 计云端合成时长配额 | 标准秒/月（`sec`） | 配置注入 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $R_{\text{daily}}$ | 单账号单日采编与重生成公平使用调用上限 | 次/日，正整数 | 配置注入 | `docs/prd.md`、`contracts/runtime_params.schema.json` |
| $T_{\text{admin\_idle\_min}}$ | 管理后台会话连续无操作强制失效阈值 | 分钟（`min`），正整数 | 安全配置注入 | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| $W_{\text{ops\_audit\_days}}$ | 管理后台内部操作审计记录最短留存天数 | 天（`days`），正整数 | 安全配置注入 | `admin-console/docs/admin_prd.md`、《安全工程与运维规范》 |
| $N_{\text{log\_exp\_max}}, B_{\text{log\_exp\_bytes}}$ | 单次脱敏异常日志导出的最大条数与字节数上限 | 条 / 字节（`Bytes`），正整数 | 系统配置注入 | `admin-console/docs/admin_prd.md`、本文档 |
| $\alpha_{\text{exp\_max}}$ | 参数对照实验单实验组最大允许流量分配占比 | 百分比，$\alpha_{\text{exp\_max}} \in (0, 50\%]$ | 实验配置注入 | `admin-console/docs/admin_prd.md` |
| $\theta_{\text{cost\_warn}}$ | 算力估算成本占同期折算订阅营收预警阈值 | 百分比，$\theta_{\text{cost\_warn}} \in (0, 100\%)$ | 经营配置注入 | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |
| $Q_{\text{comp\_max\_sec}}$ | 客服单笔工单可申请人工补偿时长上限 | 标准秒（`sec`），正整数 | 风控配置注入 | `admin-console/docs/admin_prd.md`、《商业化精算与配额配置表》 |

---

## 二、总体分层架构与区域零信任隔离拓扑

### 2.1 区域物理隔离与零信任接入拓扑

管理后台在 `CN-Region` 与 `Global-Region` 各自独立部署完整的前后端与治理数据库实例，不同合规区域之间无任何数据库复制、无内部 RPC 互通、无跨区管理员令牌共享：

```text
  [ 授权内部人员桌面浏览器 (Web UI: admin-console/web) ]
                            │ (TLS 1.3 + MFA 多因素认证)
                            ▼
  [ 企业零信任接入网关 (Zero Trust Access: 签发含 bound_region + roles + mfa_verified 的短效 JWT) ]
                            │
                            ▼ (携带 X-Admin-Region 与 X-Idempotency-Key)
  [ 区域独立管理服务端 (admin-console/server: Hono + Zod + RBAC & Audit Middleware) ]
       │                    │                         │                        │
       ▼                    ▼                         ▼                        ▼
 [ 区域治理与审计库 ] [ 区域脱敏遥测与计量只读端口 ] [ 区域配置与账本写端口 ] [ 离线黄金评测门禁端口 ]
 (admin_db_schema)   (SLO/AI门禁/泛化域名/成本)     (快照下发/配额补偿/清理)   (eval/ 回归验证执行器)

  ================== 物理断连禁区 ==================
  [ 独立 KMS 加密合规审计库 ]  <-- 物理无网络路由、无密钥授权、常规后台绝对不可达
```

### 2.2 全栈单向模块依赖规约

工程目录严格实施单向无环依赖（DAG），确保多智能体并行开发零耦合：
* **契约基座层（只读权威源）**：`contracts/`（主系统枚举、参数 Schema、SLO 门禁）与 `contracts/admin/`（后台枚举、治理库 DDL、脱敏日志导出 Schema、`admin_api_v1.openapi.yaml`）。
* **后端领域与端口层（`admin-console/server/src/`）**：
  * `domain/`：纯函数与确定性状态机（RBAC 权限判定矩阵、Maker-Checker 状态流转、`runtime_params` 跨字段数学不变量校验、算力与对冲冗余成本计算、财务字段按角色脱敏裁剪、白名单日志裁剪序列化器）；不依赖任何外部 I/O。
  * `ports/`：定义治理存储库端口、区域遥测只读查询端口、区域线上配置与配额账本联动端口、以及黄金评测集门禁运行器端口。
  * `pipeline/`：组装零信任身份校验、区域匹配门禁、会话空闲超时（$T_{\text{admin\_idle\_min}}$）检查、RBAC 路由拦截、幂等锁与只追加操作审计写入中间件。
  * `adapters/local/`：内存/SQLite 确定性模拟适配器，支撑免网络、免端口冲突的进程内全量自动化测试与本地全栈预览。
* **前端协议与视图层（`admin-console/web/src/`）**：
  * `protocols/`：严格对齐 `admin_api_v1.openapi.yaml` 的强类型请求客户端、前端角色菜单显隐纯函数及表单前置校验逻辑（可脱离 DOM 独立单测）。
  * `views/` & `components/`：严格遵循 `admin-console/design-system/MASTER.md` 与 `ui_copy_spec.md` 构建无 Emoji 纯 SVG 图标、高对比度、显式标注物理量纲单位的企业级响应式控制台界面。

---

## 三、核心安全门禁与治理状态机设计

### 3.1 零信任鉴权、区域强绑定与 RBAC 裁剪中间件

每次管理 API 请求按以下确定性顺序执行前置拦截：
* **令牌与多因素认证核验**：管理服务端通过 `POST /admin/v1/auth/login` 核验最小权限操作员口令与 6 位 MFA 动态码并签发带 `jti` 与过期时间的 HS256 JWT 及绑定 `X-Admin-CSRF` 令牌（登录与 `POST /admin/v1/auth/logout` 吊销均写入 `ADMIN_LOGIN` / `ADMIN_LOGOUT` 只追加审计日志）；每次请求均执行密码学签名、有效期、吊销表与写接口 CSRF 校验；若 `mfa_verified != true`，立即返回 `401 ADMIN_MFA_REQUIRED`；若距上次有效交互超过 $T_{\text{admin\_idle\_min}}$，拒绝会话并返回 `401 ADMIN_SESSION_IDLE_EXPIRED`。
* **区域强绑定校验**：提取令牌声明的 `bound_region`、请求头 `X-Admin-Region` 与当前服务端实例配置的部署区域码；令牌区域、请求头区域与实例部署区域必须完全一致，任意失配立即阻断并返回 `403 ADMIN_REGION_MISMATCH`。
* **RBAC 路由、字段组授权与敏感字段按角色掩码**：
  * 对照 `admin_api_v1.openapi.yaml` 中声明的 `x-required-roles` 校验管理员角色集合，无交集立即返回 `403 ADMIN_RBAC_FORBIDDEN`；
  * 针对 `RUNTIME_PARAMS` 变更申请，在通过 Schema 与黄金集门禁后按字段组校验写权限（`selection`、`reranker` 与 `synthesis.pause_*` 归属 `PM`；`ingestion`、`client_limits` 与其余 `synthesis` 字段归属 `DEVOPS`；`commercial` 归属 `OPERATIONS`），越权修改返回 `403 ADMIN_RBAC_FORBIDDEN`；
  * 当仅具备 `DEVOPS` 角色（不含 `PM`、`OPERATIONS`、`APPROVER`）的管理员访问 `/admin/v1/operations/overview` 或 `/admin/v1/operations/compute-costs` 时，领域层自动将 `financial_fields_visible` 置为 `false`，并将营收、单价与估算金额字段物理置为 `null`，仅保留纯用量与技术指标。

### 3.2 提交人与审批人职责分离状态机 (Maker-Checker)

针对 `RUNTIME_PARAMS`、`PROVIDER_ROUTING`、`CLOUD_DEGRADE_SWITCH`、`STATIC_SAMPLE_POST`、`AB_EXPERIMENT`、`QUOTA_COMPENSATION` 变更请求，系统在应用层与数据库 DDL 层同步强制异人复核：
* **提交阶段（`POST /admin/v1/governance/change-requests`）**：
  * 校验提交者角色具备对应变更类型的发起权限（例如 `QUOTA_COMPENSATION` 仅允许 `SUPPORT` 发起且补偿秒数不得超过 $Q_{\text{comp\_max\_sec}}$，超限返回 `422 COMPENSATION_CAP_EXCEEDED`）；
  * 执行前置自动门禁（见 3.3 节），通过后生成状态为 `PENDING_APPROVAL` 的记录，锁定变更前快照 `before_payload_json` 与目标快照 `after_payload_json`。
* **复核生效阶段（`POST /admin/v1/governance/change-requests/{request_id}/approve`）**：
  * 强制校验审批者具备 `APPROVER` 角色；
  * **异人复核硬断言**：若 `approver_admin_id == proposed_by_admin_id`，应用层立即阻断并返回 `403 MAKER_CHECKER_VIOLATION`；同时底层 `admin_change_requests` 表通过 SQL `CHECK (approved_by_admin_id IS NULL OR approved_by_admin_id != proposed_by_admin_id)` 提供存储引擎级兜底拒绝；
  * 审批通过后，在单一原子事务内更新工单为 `APPROVED`、写入目标配置快照或执行配额账本原子加款、并追加 `CHANGE_REQUEST_APPROVE` 内部审计日志。

### 3.3 动态运行时参数校验与离线黄金评测门禁管线

为防止后台调参破坏线上安全边界或重排稳定性，任何针对 `runtime_params` 或 `AB_EXPERIMENT` 参数组的提交必须串行通过以下确定性校验：
* **结构与跨字段数学不变量断言**：
  * 严格校验 `contracts/runtime_params.schema.json`（拒绝任何未声明扩展属性）；
  * 显式校验跨字段不等式约束：
    * $1 \le N_{\text{brief}} < N_{\min} \le N_{\max} < N_{\text{deep}}$
    * $w_u + w_d + w_s > 0$ 且 $0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$
    * $K_{\text{voice}} \ge 4$ 且 $0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$
    * `audio_lru_max_bytes` + `db_hwm_bytes` $<$ `disk_total_max_bytes`
    * 若为 A/B 实验，校验 `0 < traffic_allocation_pct <=` $\alpha_{\text{exp\_max}}$ 且同实验层（`layer_key`）运行中实验总流量占比不超过 `100%`。
  * 任一不变量违反立即返回 `422 SCHEMA_INVARIANT_VIOLATION`。
* **离线黄金评测集回归门禁**：
  * 通过 `GoldenEvalGatePort` 将候选参数注入评测运行器（对齐 `eval/fixtures/golden_suite.json`）；
  * 若候选参数导致极性反转拦截失败、相邻声线碰撞、摘要失配或预估延迟越界，立即返回 `422 GOLDEN_GATE_REJECTED` 并阻断入库待审。

---

## 四、关键业务子系统工程设计

### 4.1 算力成本核算、对冲冗余拆分与毛利预警引擎

成本核算模块基于 `admin_daily_compute_rollups` 与按生效时间戳匹配的 `admin_provider_rate_cards` 执行确定性聚合计算：
* **大模型成本估算**：按 `LlmPipelineStage` 分别汇总输入与输出 Token 总量，乘以生效费率表的千 Token 输入/输出单价。
* **语音合成与对冲冗余成本拆分**：
  * 实际采用主备合成字符数 `tts_primary_chars_total` 与因达到 $T_{\text{hedge}}$ 并发发起但未最终采用的冗余合成字符数 `tts_hedged_extra_chars_total` 分列统计；
  * 单独输出 `estimated_hedged_extra_cost`，使运维与运营可量化评估调整 $T_{\text{hedge}}$ 对首包延迟与算力支出的双向影响；
  * 根据 `public_cache_saved_sec_total` 折算因公共缓存复用免除合成所节省的估算金额 `estimated_cache_saved_cost`。
* **毛利预警判定**：计算周期内估算总算力成本占同期对应订阅折算净营收的比率 `cost_to_revenue_ratio_pct`；当该比率超过配置阈值 $\theta_{\text{cost\_warn}}$ 时，置位 `cost_warn_triggered = true`。

### 4.2 脱敏异常日志白名单裁剪导出器

为消除异常日志导出夹带用户敏感数据的风险，导出管道（`POST /admin/v1/ops/logs/export`）实施结构级物理清洗：
* **配额硬上限拦截**：导出前预检匹配记录条数与序列化后字节体积；若记录条数超过 $N_{\text{log\_exp\_max}}$ 或字节体积超过 $B_{\text{log\_exp\_bytes}}$，拒绝导出并返回 `422 EXPORT_LIMIT_EXCEEDED`（引导缩小时间窗口或过滤错误码）。
* **纯白名单构造与正则清洗**：导出序列化器不透传底层原始日志对象，而是按 `contracts/admin/sanitized_log_export.schema.json` 逐字段显式提取构造新对象；对 `stack_frames.module_file` 强制校验安全相对路径字符集 `^[A-Za-z0-9_./-]+$`，彻底剥离任何查询参数、完整外链、请求头或内存局部变量字符串；生成结果在出站前再次通过 Schema 校验器核验，并同步写入 `SANITIZED_LOG_EXPORT` 审计记录。

### 4.3 泛化域名健康度、单点客服核查与擦除履约追踪

* **源站采集去路径化聚合**：接收遥测数据时强制解析并仅保留二级/主注册域名（匹配正则 `^[a-z0-9.-]+$`），物理丢弃协议头、端口、路径与查询参数后统计抓取成功率与 `lineage_degraded` 率。
* **防遍历单点客服核查**：`/admin/v1/support/account-lookup` 仅支持 `POST` 方法，要求必须同时提供客诉工单号 `ticket_ref_id` 以及 `exact_masked_account_id` 或 `store_transaction_id` 精确凭据（缺失则返回 `422 EXACT_CREDENTIAL_REQUIRED`）；每次查询均写入 `SINGLE_ACCOUNT_LOOKUP` 审计记录，防止内部人员批量撞库或遍历用户状态。
* **24 小时擦除履约告警计算**：针对每条 `admin_erasure_tracking_jobs` 记录实时计算 `elapsed_min`；当任务未完成且距离 `sla_deadline_epoch_ms`（请求时间加 `24 小时`）剩余时间低于预警窗口或子步骤失败时，自动标记为 `SLA_BREACH_RISK` 并在运维与合规视图高亮置顶。

### 4.4 数据库级只追加（Append-Only）操作审计

`admin_audit_logs` 表在 `contracts/admin/admin_db_schema.sql` 中内置 `trg_admin_audit_no_update` 与 `trg_admin_audit_no_delete` 数据库触发器，任何通过 SQL 执行更新或删除审计记录的操作均由存储引擎直接中止（`APPEND_ONLY_VIOLATION`），确保内部审计轨迹不可篡改、不可抹除。

---

## 五、本地免端口联调与自动化验证门禁

### 5.1 多智能体并行开发与免端口测试拓扑

* **服务端免端口单测与契约校验**：`admin-console/server` 基于 `Hono app.request()` 在进程内直接注入模拟 JWT 令牌、模拟区域头与内存治理数据库适配器，毫秒级验证全部路由、RBAC 裁剪、Maker-Checker 拦截与导出白名单校验，无需监听宿主机 TCP 端口。
* **前端协议驱动开发与本地联调**：`admin-console/web` 通过 `protocols/` 层既可对接确定性 Mock 数据源运行快速组件单测，也可在本地启动开发服务器直连 `admin-console/server` 本地实例进行全流程可视化交互操作（切换不同演示管理员角色与区域实时体验完整闭环）。

### 5.2 上线与合入硬门禁清单

* **静态契约与红线门禁（`make check-contracts && make lint-redlines`）**：验证 `contracts/admin/` JSON Schema 合法性、SQL DDL 零敏感列与必含防删改触发器、OpenAPI 零自由文本 Prompt 与必含异人复核声明，以及 `admin-console/` 全量源码零违规词汇。
* **安全与治理不变量自动化测试（`make lint-admin && make test-admin`）**：
  * 跨区请求（如持 `CN-Region` 令牌请求 `Global-Region`）拦截率 `100%`；
  * 任意角色越权访问未授权端点或 `DEVOPS` 获取财务金额字段拦截/掩码率 `100%`；
  * 同一管理员自提自批变更单拦截率 `100%`（应用层与 SQL 约束同步验证）；
  * 尝试执行 `UPDATE` 或 `DELETE` 修改 `admin_audit_logs` 阻断率 `100%`；
  * 违反 `runtime_params` 数学不变量或黄金集门禁的参数提交阻断率 `100%`；
  * 异常日志导出载荷混入模拟正文、URL 或 Cookie 时的清洗剥离率 `100%`（敏感信息检出率 `0%`）。
