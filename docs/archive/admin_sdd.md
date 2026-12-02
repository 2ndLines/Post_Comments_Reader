# Post&Comments Reader 管理后台 — 系统设计文档 (Admin Console SDD)

---

## 一、文档管辖边界、版本履历与符号规范

### 1.1 管辖边界声明 (Scope & Responsibility)

* **主管收录范围 (In-Scope)**：本文档定义 `Post&Comments Reader` 管理后台（演进自 `admin-console`，目标收敛为同仓 `admin-api` 角色进程与 `apps/admin-web`）的全栈系统架构与工程契约映射，仅主管以下事项：
  * 中国大陆合规区（`CN-Region`）与海外合规区（`Global-Region`）管理后台物理隔离部署拓扑、企业零信任身份接入架构与数据库 `admin_limited` 列级最小权限约束；
  * 同仓角色分离架构（`apps/server/src/entry/admin-api.ts` 独立进程入口）与复用共享 `packages/ui`（`React 19 + Ant Design 6` 封装（含内置 `Form` 与 `Table`）`+ Tailwind CSS v4` 布局层，见 `docs/adr/0014-web-ui-antd.md`）的前端模块化控制台架构；
  * 单人多角色显式切换（日常只读 `viewer`、按需切换 `ops` / `compliance` / `owner`）、硬件通行密钥（`Passkey`）短窗二次验证、离线恢复码应急机制、必填操作原因、只追加（Append-Only）操作审计、独立通道告警以及面向团队扩张保留的双人异人复核开关（`require_maker_checker`）；
  * 基于 Git 配置即代码（Config-as-Code）的 `Ed25519` 签名配置包验签与 `JWS` 门禁证明校验、确定性分桶灰度发布与一键原子回滚、以及限时运行时应急开关机制；
  * 脱敏可观测性聚合、算力与语音对冲冗余成本（`tts_hedged_extra_cost`）核算、白名单裁剪异常日志导出、支持码精确查账、故障事件单关联批量毫点补偿、公共缓存 `denylist` 禁读下架及数据擦除履约状态追踪机制；
  * 进程内免端口自闭环联调拓扑与自动化验收门禁。
* **绝对排他范围 (Out-of-Scope)**：
  * **主产品绝对禁区延伸约束**：严禁引入任何本地截图上传或光学字符识别（OCR）模块；严禁在管理后台任何存储表、缓存、接口载荷或导出文件中记录、传输或展示**用户私有播报**的原帖/评论正文、完整原始外链、私有域解密音频或第三方平台登录 Cookie；严禁在线编辑提示词文本或面向客户端契约引入自由文本提示词字段；严禁建设内容推荐榜单或第三方平台互动热度计数、楼层顺位称谓相关组件。
  * **公开推荐流策展与预热代理边界（保留既定决议）**：管理服务端通过 `/admin/v1/operations/recommended-feed/*` 代理或调用本区域公开编辑推荐流策展与公共音频预热能力（仅面向非隐私公开资产，硬编码注入 `caller_source = admin_feed_summarize / admin_feed_warmup`，与用户私有域完全隔离）。所有相关路由必须实施严格 `Zod .strict()` 载荷校验、`RegionCode` 强锁定（跨区请求一律返回 `403 ADMIN_REGION_MISMATCH`）、写操作幂等锁与只追加 `admin_audit_logs` 审计记录（审计快照仅记录操作类型、资源 ID 与结构化元数据，严禁落盘正文或原始外链）。
  * **独立加密合规审计库职责隔离**：法规要求独立留存的加密合规审计库（含国内机审拦截记录）与常规业务读写严格物理与权限分离，仅具备 `compliance` 专属角色的管理员经 `Passkey` 重验后方可通过受控视图审阅，`owner` 在未显式切换并持有 `compliance` 角色时不可越权读取；其司法合规调阅规程归口《安全工程与运维规范》。
  * **外部权威归口领域**：后台业务范围与产品体验目标归口 `docs/prd/prd-admin-console.md`（及历史 `admin-console/docs/admin_prd.md`）；主业务流式网关与核心后端架构归口 `docs/sdd.md`（v2.9.0）与 `docs/backend_system_design.md`（v1.2.0）；容器部署与零信任入口配置归口 `docs/deployment_and_docker_spec.md`（v1.2.0）；订阅定价、统一毫点费率与配额精算真值归口 `config/quotas.yaml`、`config/credit-rates/` 与《商业化精算与配额配置表》。

### 1.2 文档元数据与版本履历

* **文档名称**：Post&Comments Reader 管理后台系统设计文档 (Admin Console SDD)
* **版本号**：v1.3.0
* **权威上游基线**：`docs/prd/prd-admin-console.md`、`docs/sdd.md`（v2.9.0）、`docs/backend_system_design.md`（v1.2.0）、`docs/arch/07-tech-selection-and-architecture.md`、`docs/adr/0014-web-ui-antd.md` 及 `contracts/`、`contracts/admin/`、`packages/contracts/` 契约
* **全栈技术基线**：
  * 管理端服务端（目标收敛为同仓独立角色进程 **`admin-api`**，`apps/server/src/entry/admin-api.ts`；过渡期兼容 `admin-console/server`）：`Node.js LTS` / `TypeScript` / `Hono` / `Zod` / `Drizzle ORM`
  * 管理端 Web 前端（目标收敛为 **`apps/admin-web`**，复用共享 **`packages/ui`**；过渡期兼容 `admin-console/web`）：`React 19` / `TypeScript` / `Vite` / `Ant Design 6`（`@pcr/ui` 封装，含内置 `Form` 与 `Table`）/ `Tailwind CSS v4`（仅布局与专用可视化）/ `TanStack Query` / `TanStack Router`
  * 治理与审计持久化：区域独立 `PostgreSQL`（`admin-api` 独占绑定列级受限角色 **`admin_limited`**，`REVOKE SELECT` 全部加密列 `*_enc` 与 `user_keys`，`REVOKE UPDATE, DELETE` `admin_audit_logs`）+ `Redis`（运行时应急开关广播与缓存禁止名单同步）

| 版本号 | 发布日期 | 变更类型 | 核心架构设计说明 |
| :--- | :--- | :--- | :--- |
| **v1.3.0** | 2026-12-01 | Web 组件库选型同步（ADR 0014） | 按 `docs/adr/0014-web-ui-antd.md`（D-C）将 `packages/ui`（`@pcr/ui`）与管理后台前端组件栈由 `shadcn/ui + TanStack Table` 同步更新为 `Ant Design 6`（`@pcr/ui` 统一封装 `<StyleProvider layer>`、`<ConfigProvider locale={zhCN}>` 及内置 `Form`/`Table`）+ `Tailwind CSS v4` 布局层；不引入 Refine 与 `react-hook-form`，测试底座迁至 `jsdom` + `@testing-library/react`。 |
| **v1.2.0** | 2026-11-26 | **全栈架构融合收敛重构** | **1. 同仓角色进程与列级禁读**：管理端后端收敛为同仓独立进程 `admin-api`，数据库强制绑定 `admin_limited` 角色对密文列与 `user_keys` 执行列级物理禁读。<br>**2. 共享 UI 与模块化重构**：与测试台架共享 `packages/ui`（`React 19 + Tailwind v4 + shadcn + TanStack Table`），拆分模块化控制台页面。<br>**3. Config-as-Code 签名发布与应急开关**：取消后台在线编辑配置，改为 Git `config/` 维护、`Ed25519` 签名配置包验签（强制核验测试台架 `JWS` 门禁证明）按比例灰度发布与一键回滚，辅以限时运行时应急开关。<br>**4. 单人多角色 `Passkey` 重验与运维闭环**：确立日常只读 + 显式角色切换 + 硬件 `Passkey` 二次验证 + `argon2id` 离线恢复码 + 必填原因 + 只追加审计 + 独立通道告警（保留团队扩张开关 `require_maker_checker`）；保留推荐流策展预热代理与 `tts_hedged_extra_cost` 核算；新增支持码精确查账、故障事件单关联批量毫点补偿与公共缓存 `denylist` 下架闭环。 |
| **v1.1.0** | 2026-11-24 | 安全基线与代理边界升级 | 启用 HS256 JWT 密码学验签、过期与吊销校验、登录/登出强审计、写接口 CSRF 校验与显式 CORS 白名单；补充公开推荐流策展代理的严格契约与区域强锁定约束；补充运行时参数字段组级 RBAC 与版本化费率表追加落库设计。 |
| **v1.0.0** | 2026-11-20 | 初始创建 | 确立区域物理隔离零信任管理网关、同构 TypeScript 端口适配器分层架构、DDL 级异人复核与只追加审计约束、参数黄金集前置门禁及白名单日志导出架构。 |

### 1.3 自定义符号与外部依赖参数说明

本文档引用的跨规范工程符号与待标定治理参数统一采用抽象符号与参数接口表达，严禁在源码实现中将待标定阈值硬编码为固定常量：

| 符号代号 | 物理或工程意义 | 量纲与数学约束 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $[N_{\min}, N_{\max}]$ | `STANDARD` 档位单帖入选评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$ | 配置注入 | `docs/sdd.md`、`config/runtime.yaml` |
| $N_{\text{brief}}, N_{\text{deep}}$ | `BRIEF` 与 `DEEP` 档位单帖入选评论上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 配置注入 | `docs/sdd.md`、`config/runtime.yaml` |
| $\theta_{\text{brief}}, \theta_{\text{junk}}$ | `BRIEF` 最低信息密度准入阈值与灌水过滤阈值 | 无量纲实数，$0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$ | 配置注入 | `docs/sdd.md`、`config/runtime.yaml` |
| $K_{\text{voice}}$ | 单帖会话网友多角色声线槽位数 | 正整数，硬约束 $K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/sdd.md`、`config/runtime.yaml` |
| $T_{\text{hedge\_ms}}, T_{\text{tts\_timeout\_ms}}$ | 主线语音合成触发对冲提前量与首包超时切换阈值 | 正整数毫秒（`_ms`），$0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | 配置注入 | `docs/sdd.md`、`config/routing/` |
| $T_{\text{priv\_ttl\_hours}}$ | `PRIVATE` 域加密对象云端最长存活时间 | 正整数小时（`_hours`） | 配置注入 | `docs/sdd.md`、`config/privacy.yaml` |
| $Q_{\text{pool\_mc}}, R_{\text{daily}}$ | 账户统一额度池毫点余额（`1` 点 `= 1000` 毫点）与单日公平使用调用上限 | 整数毫点（`_mc`）/ 正整数次/日 | 配置注入 | `docs/backend_system_design.md`、`config/quotas.yaml` |
| $T_{\text{admin\_idle\_sec}}$ | 管理后台会话连续无操作强制失效阈值 | 正整数秒（`_sec`） | 安全配置注入 | `config/ops.yaml`、《安全工程与运维规范》 |
| $T_{\text{reauth\_sec}}$ | 切换高权限角色及敏感写操作前的硬件 `Passkey` 重验有效窗口 | 正整数秒（`_sec`） | 安全配置注入 | `config/ops.yaml` |
| $T_{\text{flag\_max\_hours}}, T_{\text{flag\_apply\_sec}}$ | 限时运行时应急开关最大有效时长与全实例热生效时限 | 正整数小时（`_hours`）/ 正整数秒（`_sec`） | 运维配置注入 | `config/ops.yaml` |
| $T_{\text{purge\_min}}$ | 违规公共缓存经 `cache-denylist` 全区禁读下架时限 | 正整数分钟（`_min`） | 合规配置注入 | `config/ops.yaml` |
| $W_{\text{ops\_audit\_days}}$ | 管理后台内部操作审计记录最短留存天数 | 正整数天（`days`） | 安全配置注入 | 《安全工程与运维规范》 |
| $N_{\text{log\_exp\_max}}, B_{\text{log\_exp\_bytes}}$ | 单次脱敏异常日志导出的最大条数与字节数上限 | 正整数条 / 正整数字节（`_bytes`） | 系统配置注入 | 本文档、`config/ops.yaml` |
| $\alpha_{\text{exp\_max}}$ | 灰度配置实验单组最大允许流量分配占比 | 百分比，$\alpha_{\text{exp\_max}} \in (0, 50\%]$ | 实验配置注入 | `config/ops.yaml` |
| $\theta_{\text{cost\_warn}}$ | 算力估算成本占同期折算订阅营收预警阈值 | 百分比，$\theta_{\text{cost\_warn}} \in (0, 100\%)$ | 经营配置注入 | 《商业化精算与配额配置表》 |
| $C_{\text{comp\_max\_mc}}, C_{\text{comp\_daily\_mc}}$ | 单笔单用户额度补偿毫点上限与单管理员单日累计补偿毫点上限 | 正整数毫点（`_mc`） | 风控配置注入 | `config/quotas.yaml` |

---

## 二、总体分层架构与区域零信任隔离拓扑

### 2.1 区域物理隔离、同仓 `admin-api` 进程与列级禁读拓扑

管理后台在 `CN-Region` 与 `Global-Region` 各自独立部署完整的前后端与治理数据库实例，不同合规区域之间无任何数据库复制、无内部 RPC 互通、无跨区管理员令牌共享；服务端作为统一后端仓库 `apps/server` 内的独立角色进程 **`admin-api`** 启动，与面向终端用户的 `bff` 进程完全物理隔离：

```text
  [ 授权内部人员桌面浏览器 (apps/admin-web · 复用 packages/ui) ]
                            │ (TLS 1.3 + 硬件 Passkey 认证)
                            ▼
  [ 企业零信任接入网关 (Zero Trust Access: 签发含 bound_region + roles 的短效身份断言) ]
                            │
                            ▼ (携带 X-Admin-Region / X-Idempotency-Key / Passkey 重验凭据)
  [ 同仓独立管理端角色进程 (admin-api: apps/server/src/entry/admin-api.ts) ]
       │                     │                         │                         │
       ▼                     ▼                         ▼                         ▼
 [ PostgreSQL (admin_limited) ] [ Redis Pub/Sub ] [ 区域脱敏观测与成本库 ] [ 独立外部通道告警器 ]
 - REVOKE SELECT *_enc        - 限时应急开关广播  - vendor_usage / 对冲成本 - 高危写操作即时通知
 - REVOKE SELECT user_keys    - 公共缓存 denylist - 推荐流策展/预热代理     - 恢复码使用全员告警
 - REVOKE UPDATE/DELETE audit - T_flag_apply_sec  - 擦除 SLA / 投诉队列
 - 签名配置包发布与灰度分桶

  ================== 物理与角色隔离禁区 ==================
  [ 加密正文列 *_enc / 每用户 DEK (user_keys) ] <-- 数据库角色 admin_limited 引擎级拒绝读取
  [ 独立 KMS 加密合规审计库 (国内机审拦截) ]    <-- 仅 compliance 角色经重验后受控只读，owner 默认不可读
```

### 2.2 全栈单向模块依赖规约

工程目录严格实施单向无环依赖（DAG），复用单仓契约与组件基座：
* **契约与配置校验基座（只读权威源）**：`packages/contracts`（`Zod` 单一契约源及生成物）、`contracts/admin/`（兼容既有冻结 DDL 与 OpenAPI）及 `packages/config-schema`（`config/` YAML/JSON Schema 校验与 `Ed25519` 配置包验签工具）。
* **共享前端组件库（`packages/ui`）**：基于 **`React 19 + Ant Design 6`（`@pcr/ui` 统一封装 `<StyleProvider layer>`、`<ConfigProvider locale={zhCN}>` 及内置 `Form`/`Table`）`+ Tailwind CSS v4` 布局与专用可视化层**（遵循 `docs/adr/0014-web-ui-antd.md` 与 `.agents/rules/typescript-antd6.md`）抽取管理后台与测试台架共用的无业务状态基础与复合组件，涵盖 `ResourceTable`、`DetailDrawer`、`ConfirmAction`、`RegionBadge`、`RoleSwitcher`、`CreditText`、`UsageBreakdown`、`ConfigDiffViewer` 与带敏感路径遮蔽的 `JsonViewer`（严格遵循双栏网格 `minmax(0,1fr)` + `min-w-0` 防溢出规范及 `@layer theme, base, antd, components, utilities;` 样式层级隔离规范）。
* **后端角色入口与治理模块（`apps/server/src/entry/admin-api.ts` 与 `apps/server/src/modules/admin/`、`config-release/`、`runtime-flags/`、`ops-closure/`）**：
  * `permissions.ts`：表驱动路由权限矩阵拦截器（未在权限表登记的路由在服务启动期即失败报错，彻底消除漏配鉴权的端点）；
  * `passkey-auth.ts` & `recovery-codes.ts`：硬件 `Passkey` 登录、显式角色切换、近 $T_{\text{reauth\_sec}}$ 重验守卫与 `argon2id` 哈希离线恢复码验证；
  * `audit-logger.ts` & `alert-notifier.ts`：对用户标识写入 `HMAC` 假名引用的只追加审计写入器与独立外部通道告警推送器；
  * `config-release/`、`runtime-flags/`、`ops-closure/`：分别承接 `Ed25519` 配置包与 `JWS` 门禁证明验签灰度发布、限时应急开关广播、支持码查账、事件关联批量补偿与公共缓存 `denylist` 下架。
* **前端模块化控制台视图（`apps/admin-web/src/`）**：
  * 彻底拆分原 `admin-console/web` 单文件超大视图，按业务域划分为独立模块：`dashboard/`、`accounts/`、`quota/`、`recommended-feed/`、`config-releases/`、`flags/`、`alerts/`、`incidents/`、`cache-denylist/`、`compliance/`、`audit/`；
  * 顶栏常驻不可隐藏的区域标识色条（`RegionBadge`）与当前生效角色切换器（`RoleSwitcher`），通过强类型契约客户端对接 `admin-api`。

---

## 三、核心安全门禁、单人多角色认证与签名配置发布设计

### 3.1 零信任鉴权、单人多角色显式切换与硬件 `Passkey` 重验

为兼顾单人/精简研发团队日常操作效率与高危写操作绝对安全，每次管理 API 请求按以下确定性顺序执行前置拦截：
* **日常只读默认态与显式角色切换**：管理员完成零信任网关与硬件 `Passkey` 登录验证后，会话默认落入最小权限只读角色（`viewer`），严禁日常态直接持有写权限。执行运维配置发布、财务补偿、合规审阅或系统级操作前，必须在界面顶栏显式切换激活目标高权限角色（`ops` / `compliance` / `owner`），切换操作写入只追加审计日志。
* **硬件 `Passkey` 短窗二次验证（Re-authentication）**：角色提升及任何敏感写操作前，服务端强制核验当前会话在最近 $T_{\text{reauth\_sec}}$ 内完成过一次硬件 `Passkey`（WebAuthn）签名重验；超出重验窗口或缺失重验记录时立即阻断并返回 `401 ADMIN_REAUTH_REQUIRED`。同时维持无操作会话空闲超时（$T_{\text{admin\_idle\_sec}}$，超时返回 `401 ADMIN_SESSION_IDLE_EXPIRED`）与 CSRF / 显式 CORS 白名单防护。
* **离线恢复码应急闭环**：每位管理员在初始化阶段生成并离线保存经 `argon2id` 哈希落库的单次性离线恢复码；该恢复码**仅允许用于硬件通行密钥遗失后重新绑定新 `Passkey`**，严禁直接用于授权执行业务写操作，且任何恢复码验证尝试均即时触发全渠道高危安全告警并写入只追加审计。
* **区域强绑定与表驱动 RBAC 裁剪**：
  * 提取令牌声明的 `bound_region`、请求头 `X-Admin-Region` 与当前 `admin-api` 实例部署区域码；任一失配立即阻断并返回 `403 ADMIN_REGION_MISMATCH`。
  * 全部路由必须在表驱动权限矩阵登记（`compliance` 与 `owner` 职责分离，`owner` 未持有并切换至 `compliance` 角色时不可读国内机审拦截记录）；无权访问返回 `403 ADMIN_RBAC_FORBIDDEN`。
  * 仅具备纯技术排查角色访问概览或算力成本接口时，领域层自动将 `financial_fields_visible` 置为 `false` 并将金额、营收与单价字段物理置为 `null`。

### 3.2 必填原因、只追加审计、独立通道告警与可选异人复核（`require_maker_checker`）

针对配置包灰度发布、回滚、运行时应急开关、推荐流变更、批量毫点补偿与公共缓存下架等全部写操作，执行以下刚性治理链条：
* **必填操作原因与事件/工单关联**：所有敏感写操作请求体必须携带非空 `reason` 字段（及关联工单或故障事件单 ID），前端 `ConfirmAction` 弹窗与服务端 `Zod` 契约双重强制校验，缺失则拒绝执行。
* **数据库级只追加审计与假名脱钩**：`admin_audit_logs` 在 PostgreSQL 通过权限回收（`REVOKE UPDATE, DELETE`）与触发器（`trg_admin_audit_no_update`、`trg_admin_audit_no_delete`）双重禁止删改；审计载荷涉及终端用户标识时统一记录不可逆 `HMAC` 假名引用，支持终端用户注销擦除时完成隐私脱钩而无需修改审计表。
* **独立外部通道实时告警**：所有高危写操作（角色切换至高权限、配置包发布/回滚、运行时应急开关切换、单笔或批量毫点补偿、公共缓存 `denylist` 下架、离线恢复码使用）在事务提交后同步推送至与主业务库物理独立的外部告警通道，消除单人误操作或凭据被盗后的静默篡改风险。
* **面向团队扩张的异人复核开关（`require_maker_checker`）**：系统完整保留既有提交人/审批人职责分离状态机及底层数据库约束 `CHECK (approved_by_admin_id IS NULL OR approved_by_admin_id != proposed_by_admin_id)`，并通过受控配置开关 **`require_maker_checker`** 控制行为：
  * 单人精简运维阶段（`require_maker_checker = false`）：经“显式切换高权限角色 + 近 $T_{\text{reauth\_sec}}$ 硬件 `Passkey` 重验 + 必填原因 + 补偿硬上限（$C_{\text{comp\_max\_mc}}$ / $C_{\text{comp\_daily\_mc}}$）+ 只追加审计 + 独立通道告警”完成受控闭环；
  * 团队扩编阶段（`require_maker_checker = true`）：自动激活双人异人审批（提交人与审批人不得为同一管理员，违反返回 `403 MAKER_CHECKER_VIOLATION`）。

### 3.3 Git 配置即代码、`Ed25519` 签名配置包发布与限时运行时应急开关

为根除后台直接手工改参破坏线上安全不变量的风险，系统全面转向 **Config-as-Code** 交付模式，**管理后台禁止在线编辑提示词、路由表、音色增益表或费率表正文**：

* **`Ed25519` 签名配置包与 `JWS` 门禁证明双重验签**：
  * 全部共享配置统一维护于 Git 仓库 `config/` 目录，经代码评审后由预发环境 `testbench-runner`（`APP_ENV=staging`）执行 Schema 数学不变量（$1 \le N_{\text{brief}} < N_{\min} \le N_{\max} < N_{\text{deep}}$、$K_{\text{voice}} \ge 4$、$0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ 等）、对抗评测、语音回识别与必败反例集全量验收，通过后签发绑定 `git_sha`、`config_version`、`region` 与 `report_sha256` 的加密 **`JWS` 门禁证明**，再构建并签署 **`Ed25519`** 配置包。
  * `admin-api` 接收配置包发布请求时，必须先验签配置包 `Ed25519` 签名、核验随附 `JWS` 门禁证明有效且区域/版本哈希严格匹配（任一失败或缺失证明直接阻断并返回 `422` 拒绝发布）。
* **确定性分桶灰度发布与一键原子回滚**：
  * 验签通过的配置包支持按 `hash(user_id) mod 100` 确定性分桶逐级放量（服务端强制校验每级最短观察时长，防止跳过灰度直接全量引发服务可用性故障）；
  * 监控出现异常时支持在后台一键触发原子回滚，立即恢复至上一已验签稳定配置包版本并记录审计与独立通道告警。
* **限时运行时应急开关（Runtime Emergency Flags）**：
  * 仅对白名单应急开关开放即时在线切换（如故障厂商紧急摘流、云端降级保护、跨账号公共缓存计费策略开关 `charge_shared_cache_hit`）；
  * 每个应急开关强制设置到期时间且最长不得超过 $T_{\text{flag\_max\_hours}}$（到期自动复位，防止应急态长期遗留）；写入后经 Redis Pub/Sub 在 $T_{\text{flag\_apply\_sec}}$ 内推送至本区全部后端实例并聚合各实例热加载确认回执。

---

## 四、关键业务子系统工程设计

### 4.1 算力成本核算、语音对冲冗余拆分与毛利预警引擎

成本核算模块基于 `vendor_usage`（兼容 `admin_daily_compute_rollups`）与版本化配置 `config/vendors/pricing/` 执行确定性聚合计算，前端通过 `packages/ui` 的 `UsageBreakdown` 与 `CreditText` 组件展示：
* **大模型成本估算**：按 `LlmPipelineStage` 与 `caller_source` 分别汇总输入、缓存命中输入与输出 Token 总量，按厂商原口径核算微单位真实成本。
* **语音合成与对冲冗余成本拆分（保留 `tts_hedged_extra_cost` 独立核算）**：
  * 实际采用主备合成用量（`tts_primary_chars_total` / `billed_tokens` / `audio_duration_ms`）与因达到 $T_{\text{hedge\_ms}}$ 并发发起但未最终采用的冗余合成用量（`tts_hedged_extra_chars_total`）分列统计；
  * 单独输出 **`tts_hedged_extra_cost`**（及历史兼容字段 `estimated_hedged_extra_cost`），使运维与运营可量化评估调整 $T_{\text{hedge\_ms}}$ 对首包延迟与算力支出的双向影响；
  * 根据公共缓存命中记录折算免除上游合成所节省的成本，同时区分“本人复听零扣点”与“跨账号命中公共缓存按语音档位费率扣减毫点（底层厂商成本为 `0`）”的财务毛利贡献。
* **毛利预警判定**：计算周期内估算总算力成本占同期对应订阅折算净营收的比率 `cost_to_revenue_ratio_pct`；当该比率超过配置阈值 $\theta_{\text{cost\_warn}}$ 时，置位 `cost_warn_triggered = true` 并推送告警。

### 4.2 脱敏异常日志白名单裁剪导出器

为消除异常日志导出夹带用户敏感数据的风险，导出管道（`POST /admin/v1/ops/logs/export`）实施结构级物理清洗：
* **配额硬上限拦截**：导出前预检匹配记录条数与序列化后字节体积；若记录条数超过 $N_{\text{log\_exp\_max}}$ 或字节体积超过 $B_{\text{log\_exp\_bytes}}$，拒绝导出并返回 `422 EXPORT_LIMIT_EXCEEDED`（引导缩小时间窗口或过滤错误码）。
* **纯白名单构造与正则清洗**：导出序列化器不透传底层原始日志对象，而是按 `contracts/admin/sanitized_log_export.schema.json` 逐字段显式提取构造新对象；对 `stack_frames.module_file` 强制校验安全相对路径字符集 `^[A-Za-z0-9_./-]+$`，彻底剥离任何查询参数、完整外链、请求头或内存局部变量字符串；生成结果在出站前再次通过 Schema 校验器核验，并同步写入 `SANITIZED_LOG_EXPORT` 审计记录。

### 4.3 运维故障闭环：支持码精确查账、事件关联批量补偿与公共缓存禁读下架

为支撑“告警发现 $\to$ 应急隔离 $\to$ 精准补偿 $\to$ 违规下架 $\to$ 擦除履约”完整运维闭环，新增与升级以下核心能力：
* **支持码精确查账与防遍历客服核查（Support-Code Lookup）**：
  * `/admin/v1/support/account-lookup` 仅支持 `POST` 方法，要求同时提供工单/事件单号与以下精确凭据之一：客户端帮助中心展示的**支持码（`support_code`）**、精确脱敏账号 ID（`exact_masked_account_id`）或商店交易号（`store_transaction_id`）；缺失任一必填项返回 `422 EXACT_CREDENTIAL_REQUIRED`，严禁模糊搜索或遍历用户列表；
  * 查询结果仅返回账户状态、毫点余额 $Q_{\text{pool\_mc}}$、最近脱敏消费/失败诊断摘要，不返回任何帖子正文与外链，且每次查询写入只追加审计日志。
* **故障事件单关联批量毫点补偿（Incident-Linked Batch Compensation）**：
  * 运维可在 `incidents/` 模块建立故障事件单，关联触发的限时应急开关、配置包回滚记录与受影响时间窗内的目标账号集合；
  * 发起单笔或批量毫点补偿时，强制校验：单用户单笔补偿不超过 $C_{\text{comp\_max\_mc}}$、单管理员单日累计补偿不超过 $C_{\text{comp\_daily\_mc}}$（任一超限阻断并返回 `422 COMPENSATION_CAP_EXCEEDED`）；按事件单 ID 与目标账号组合幂等键防止重复发放；须由 `owner` 角色完成近 $T_{\text{reauth\_sec}}$ 硬件 `Passkey` 重验并填写原因（当 `require_maker_checker = true` 时叠加异人审批）；完成后推送独立通道告警。
* **公共缓存禁读下架与国内投诉队列（Public Cache Denylist Takedown）**：
  * 在 `cache-denylist/` 模块支持针对违规、侵权或投诉确认的公开贴文与音频切片执行即时下架：写入本区 `public_cache_denylist` 并通过 Redis 广播全实例，确保在 $T_{\text{purge\_min}}$ 内实现全区物理禁读（任何客户端再命中该缓存键即刻拦截并触发对象存储异步清理）；中国大陆区同步对接用户投诉处置队列与 `compliance` 专属审阅入口。
* **公开推荐流策展与公共音频预热代理（保留能力）**：
  * `recommended-feed/` 模块继续承接本区域公开推荐贴文的编辑策展、摘要生成（`caller_source = admin_feed_summarize`）与公共音频预热（`caller_source = admin_feed_warmup`），全流程锁定本区操作与公开域边界。
* **泛化域名健康度与 `24 小时` 擦除履约追踪**：
  * 接收采集遥测数据时仅保留二级/主注册域名（`^[a-z0-9.-]+$`），物理丢弃路径与查询参数；
  * 实时计算每条擦除任务的 `elapsed_min`，临近 `24 小时` SLA 上限或子步骤失败时自动标记 `SLA_BREACH_RISK` 并告警置顶。

### 4.4 数据库级列级禁读与只追加（Append-Only）操作审计

* **列级物理禁读**：`admin-api` 数据库连接独占使用 `admin_limited` PostgreSQL 角色，由迁移脚本 `admin-role-grants.sql` 在引擎层撤销对全部静态加密正文列（`*_enc`）及每用户密钥表（`user_keys`）的 `SELECT` 权限，任何越权查询均由数据库引擎直接拒绝报错。
* **只追加审计防篡改**：`admin_audit_logs` 通过 PostgreSQL `REVOKE UPDATE, DELETE` 及 `trg_admin_audit_no_update` / `trg_admin_audit_no_delete` 触发器双重锁定（违反抛出 `APPEND_ONLY_VIOLATION`），确保内部审计轨迹不可篡改、不可抹除。

---

## 五、本地免端口联调与自动化验证门禁

### 5.1 免端口进程内测试与联调拓扑

* **服务端免端口单测与集成测试**：`admin-api`（及过渡期 `admin-console/server`）基于 `Hono app.request()` 进程内测试与隔离数据库角色测试桩，验证路由权限矩阵全覆盖、硬件 `Passkey` 重验超时、`admin_limited` 越权读密文列失败、`Ed25519` 配置包与 `JWS` 门禁证明验签、应急开关广播、批量补偿幂等与上限拦截及缓存 `denylist` 下架，严禁在单测中常驻占用标准端口（`8787`、`8788`、`5178`、`5179`）。
* **共享 UI 与前端协议测试**：`packages/ui` 与 `apps/admin-web` 均通过强类型契约与组件测试验证脱敏遮蔽（`JsonViewer`）、必填原因确认（`ConfirmAction`）、技术角色金额隐藏与深浅色对比度。

### 5.2 上线与合入硬门禁清单

* **静态契约与红线门禁（`make check-contracts && make lint-redlines`）**：验证契约 Schema 合法性、DDL 零明文敏感列与防删改触发器、OpenAPI 零自由文本 Prompt、以及全量源码零违规词汇。
* **安全与治理不变量自动化测试**：
  * 跨区请求（持 `CN-Region` 凭据请求 `Global-Region`）拦截率 `100%`；
  * 未登记路由启动即阻断、`owner` 未持 `compliance` 角色读取国内机审记录拦截率 `100%`、技术角色财务金额掩码率 `100%`；
  * 切换高权限角色超过 $T_{\text{reauth\_sec}}$ 未重验提交写操作返回 `401 ADMIN_REAUTH_REQUIRED` 拦截率 `100%`；
  * 单笔超 $C_{\text{comp\_max\_mc}}$ 或单日超 $C_{\text{comp\_daily\_mc}}$ 补偿返回 `422 COMPENSATION_CAP_EXCEEDED` 拦截率 `100%`；
  * `admin_limited` 数据库角色查询 `*_enc` 或 `user_keys` 及对 `admin_audit_logs` 执行 `UPDATE` / `DELETE` 引擎级拒答率 `100%`；
  * 缺失有效 `JWS` 门禁证明或签名篡改的 `Ed25519` 配置包发布阻断率 `100%`；开启 `require_maker_checker = true` 时自提自批阻断率 `100%`；
  * 公共缓存写入 `denylist` 后全区禁命中率 `100%`；异常日志导出混入正文、URL 或 Cookie 时的清洗剥离率 `100%`。
