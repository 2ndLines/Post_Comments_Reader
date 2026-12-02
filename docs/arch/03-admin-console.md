# Post&Comments Reader 架构设计 · 03 管理后台

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.3（2026-12-01） |
| v1.3 变更 | 按 [ADR 0014](../adr/0014-web-ui-antd.md)（D-C）同步：管理后台与 `@pcr/ui` 组件库改用 Ant Design 6（`antd@6` + `@ant-design/cssinjs` + `@ant-design/icons@6`），保留 Tailwind CSS v4 仅作布局与专用可视化层；表单改用 `antd` 内置 `Form` + Zod 校验适配（不再引入 `react-hook-form`）；`ResourceTable` 随迁移改为基于 `antd` `Table`（替代 `@tanstack/react-table`）；前端组件测试环境迁至 `jsdom` + `@testing-library/react` |
| v1.2 变更 | §4.2、§7.3、§9 中的任务（jobs）引用改为流式会话，§7.3 数据库权限按现行迁移文件；按 06 已决定事项同步（D-C）：技术栈由 Refine + Ant Design 改为 Tailwind 4 + Radix / shadcn（`@pcr/ui`），数据层为注册表驱动的 `callRoute` + TanStack Query（§2、§3、§4、§6、§12）。§7.1 接口表与 §7.2 权限矩阵改为由 `ADMIN_API_ROUTES` 与 `ADMIN_ROUTE_PERMISSIONS` 导出的现行内容；§13.2、§14.2 标注为未实现的增补设计 |
| v1.1 变更 | 新增 §13–§14（后台闭环：开关、数据请求、告警、事件、缓存治理、系统设置、经营指标的路由与权限）；依据改为主 PRD v2.7 草案与《管理后台 PRD》；统一额度池：新增 `CreditText`、`UsageBreakdown` 组件，配额参数页展示费率表 |
| 依据 | 主 PRD v2.7 草案（重点：7.1、7.3、9.3、9.5、9.6、11、12）；《管理后台 PRD》v1.3；`00-overview.md`、`02-backend.md`、`07-tech-selection-and-architecture.md`、[ADR 0014](../adr/0014-web-ui-antd.md) |
| 技术基线 | React 19、TypeScript 5、Vite、Ant Design 6（`@pcr/ui` 封装，含内置 `Form` 与 `Table`）+ Tailwind CSS v4（仅布局与专用可视化）、TanStack Query / Router（D-C，[ADR 0014](../adr/0014-web-ui-antd.md)）、ECharts |
| 部署 | 国内、海外各一套；静态资源在本区对象存储 + CDN，前置零信任网关；后端为 `admin-api` 角色 |

---

## 1. 定位与原则

管理后台是内部运营工具，供运营、客服、合规与发布者使用。设计原则：

1. **数据不出区**：每个区域一套后台，只连本区 `admin-api`，不存在汇总两区数据的全局后台。
2. **配置不在线编辑**：提示词、站点规则、音色表等共享配置在 Git 中修改，后台只做「发布 / 灰度 / 回滚」。
3. **权限三层执行**：零信任网关（谁能打开）→ `admin-api` RBAC（能做什么）→ 数据库列级授权（能读到什么）。前端的按钮隐藏只是体验，不是安全边界。
4. **默认看不到内容**：后台没有查看帖子正文、评论、译文、邮箱明文的能力。

---

## 2. 目录结构

```text
apps/admin-web/
├─ index.html
├─ vite.config.ts
├─ public/runtime-config.json        # 部署时写入：apiBase、region、sentryDsn
├─ src/
│  ├─ main.tsx
│  ├─ App.tsx                         # 应用壳与路由装配
│  ├─ providers/
│  │  ├─ auth-provider.ts             # Passkey 会话
│  │  ├─ access-control-provider.ts   # RBAC
│  │  ├─ i18n-provider.ts
│  │  └─ notification-provider.ts
│  ├─ api/
│  │  └─ client.ts                    # 基于 ADMIN_ROUTE_BY_ID 的调用（现为 lib/admin-api-client.ts；D-C 后改用 callRoute）
│  ├─ views/                          # 每个页面域一个目录（现行目录名）
│  │  ├─ dashboard/
│  │  ├─ accounts/
│  │  ├─ quota/
│  │  ├─ subscriptions/
│  │  ├─ deletions/
│  │  ├─ config-releases/
│  │  ├─ site-adapters/
│  │  ├─ samples/
│  │  ├─ compliance/                  # 仅 region=cn 注册
│  │  ├─ risk/
│  │  ├─ audit/
│  │  └─ admin-users/
│  ├─ layout/                         # 顶栏（区域徽标、用户、角色切换）、侧栏
│  ├─ hooks/
│  └─ utils/
├─ tests/
│  ├─ unit/                           # Vitest + Testing Library
│  └─ e2e/                            # Playwright
└─ AGENTS.md
```

共用组件放在 `packages/ui`（见 §4），本应用只放业务页面。

---

## 3. 技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 构建 | Vite | 纯 SPA，产物为静态文件 |
| 框架 | React 19 + TypeScript strict | |
| 路由 | TanStack Router（D-C） | 类型安全路由；权限在路由守卫与 `PermissionGate` 中检查 |
| 组件库 | Ant Design 6（`antd@6`、`@ant-design/cssinjs`、`@ant-design/icons@6`）+ Tailwind CSS v4 布局层（D-C，[ADR 0014](../adr/0014-web-ui-antd.md)） | `@pcr/ui` 根包装统一配置 `<StyleProvider layer>` 与 `<ConfigProvider locale={zhCN}>`；Tailwind v4 仅用于布局栅格与专用可视化 |
| 业务组件 | `packages/ui`（`@pcr/ui`） | 基于 `antd@6` 统一封装主题与复合组件，后台与测试台架共用 |
| 数据请求 | `callRoute`（`packages/contracts`，读取注册表的方法、路径与 schema）+ TanStack Query（D-C） | 类型由 zod 契约推导，不手写路径与请求类型 |
| 表单校验 | `antd` 内置 `Form` + 契约 zod schema 校验适配（D-C，[ADR 0014](../adr/0014-web-ui-antd.md)） | 前后端同一份规则；不再引入 `react-hook-form` |
| 图表 | ECharts（`echarts-for-react`） | 仪表盘与趋势 |
| 日期 | dayjs | 显示本地时区，传输 UTC |
| 认证 | `@simplewebauthn/browser` | Passkey |
| 错误上报 | `@sentry/react`（区内实例） | `beforeSend` 去除 URL 参数与表单值 |
| 测试 | Vitest（`jsdom`）、Testing Library、Playwright | 覆盖真实 DOM 交互与无障碍状态；在测试 setup 中拦截 `[antd:` 弃用警告 |

未选：Next.js（无 SEO 与服务端渲染需求，额外部署复杂度）、Retool 等低代码平台（数据会经第三方 SaaS，违反数据不出区）、Refine（与 `callRoute` + TanStack Query 职责重叠）、`react-hook-form`（与 `antd` 内置 `Form` 重叠）；迁移期间及完成后不再新增 shadcn / Radix 原语。

---

## 4. 组件库（`packages/ui`）

### 4.1 主题

主题由 `@pcr/ui` 根包装组件统一封装 `<StyleProvider layer>` 与 `<ConfigProvider locale={zhCN} theme={...}>`（D-C，[ADR 0014](../adr/0014-web-ui-antd.md)），全局 CSS 顶部显式声明 `@layer theme, base, antd, components, utilities;` 以与 Tailwind CSS v4 无冲突共存，统一管理主色、圆角、字体与区域强调色 `regionAccent`（`cn` / `intl` 各一色），并确保全简体中文界面。

区域主色同时用于顶栏色条与 `RegionBadge`，降低在错误区域操作的风险。

### 4.2 组件清单

| 组件 | 用途 | 关键 props | 说明 |
| --- | --- | --- | --- |
| `AppShell` | 页面框架：顶栏、侧栏、面包屑 | `region`、`user`、`menu` | 顶栏常驻区域色条 |
| `RegionBadge` | 显示当前区域 | `region` | 不可隐藏 |
| `RoleSwitcher` | 切换当前生效角色（最小权限原则） | `roles`、`active` | 切换高权限需重新认证 |
| `ResourceTable<T>` | 统一列表 | `columns`、`useTableResult`、`rowKey` | 基于 `antd@6` `Table` 封装（替代旧 `@tanstack/react-table`）；支持受控分页与服务端排序筛选 |
| `FilterBar` | 列表筛选 | `fields: FilterField[]` | 文本、枚举、时间范围、ID 精确匹配 |
| `DetailDrawer` | 侧滑详情 | `title`、`items`、`extra` | 列表页内查看详情，减少跳页 |
| `DescriptionsCard` | 只读键值展示 | `items` | |
| `StatusTag` | 枚举状态标签 | `value`、`dict` | 颜色映射来自字典，不在页面写死 |
| `DurationText` | 毫秒格式化为 `h:mm:ss` | `ms` | 音频与任务时长 |
| `CreditText` | 毫点格式化为点数（保留 2 位小数），负数标红 | `mc` | 统一额度池余额、扣减、补偿 |
| `UsageBreakdown` | 单个流式会话按「阶段 × 模型类别」展开扣点、计量用量与厂商实际用量 | `ephemeralTaskId` | 配额流水（ADM-QUO-08） |
| `MoneyText` | 微单位金额 | `micros`、`currency` | 成本 |
| `MaskedId` | 脱敏 ID 显示与复制 | `value`、`kind: 'user' \| 'email_hash' \| 'task'` | 默认只显示前后各 4 位 |
| `CountdownTag` | 距期限倒计时 | `deadline`、`warnBeforeMs` | 注销工单 24 h 期限 |
| `MetricCard` | 指标卡 | `title`、`value`、`unit`、`delta?`、`target?` | 与目标值比较着色 |
| `TimeSeriesChart` | 时间序列图 | `series`、`yUnit`、`thresholds?` | ECharts 封装，统一配色与 tooltip |
| `HistogramChart` | 分布图 | `buckets`、`markers: { p50, p95 }` | TTFA 分布 |
| `JsonViewer` | 结构化数据查看 | `value`、`redactPaths` | 渲染前按路径脱敏 |
| `ConfigDiffViewer` | 配置包版本对比 | `from`、`to` | 按文件分组的行级差异 |
| `EvalReportLink` | 跳转评测报告 | `runId`、`status` | 链接到测试台架运行详情 |
| `RolloutSlider` | 灰度比例 | `value`、`steps = [1, 5, 20, 50, 100]` | 只允许预设档位 |
| `ConfirmAction` | 危险操作确认 | `title`、`requireReason`、`requireReauth`、`confirmText?` | 补偿、发布、回滚、吊销会话；可要求输入原因与 Passkey 重新验证 |
| `PermissionGate` | 按权限渲染 | `action`、`resource`、`fallback?` | 基于登录后拉取的权限表本地查表 |
| `AuditTrail` | 某对象的审计记录 | `targetType`、`targetId` | 详情页底部 |
| `EmptyState` · `ErrorState` | 空 / 错状态 | `title`、`action?` | |
| `PageErrorBoundary` | 页面级错误边界 | — | 上报 Sentry 并显示 `traceId` |

每个组件附 Storybook 式示例（用 Ladle 或 Vitest 浏览器模式，择一）与单元测试；组件内不直接请求接口，数据由页面传入。

---

## 5. 路由、页面与角色

| 路由 | 页面 | 主要内容 | 最低角色 | PRD |
| --- | --- | --- | --- | --- |
| `/` | 仪表盘 | TTFA P95（分支）、完播率、降级率、`η_pub`、每分钟合成成本、注销 SLA、`stream_lag` | `viewer` | 2.2、10 |
| `/accounts` · `/accounts/:id` | 账户 | 按用户 ID 或邮箱哈希查询；档位、剩余配额、设备与风险标记、会话列表 | `support` | 7.1 |
| `/accounts/:id/sessions` | 会话 | 吊销单个或全部会话 | `support` + 确认 | 9.2 |
| `/quota/ledger` | 配额流水 | 按用户、任务、原因筛选 | `support` | 11.2 |
| `/quota/compensations/new` | 补偿 | 发放额度，必填原因，上限由配置限定 | `ops` + 原因 + 重新认证 | 11 |
| `/quota/settings` | 配额参数（只读） | 当前生效的 `tiers.yaml`、`quotas.yaml`、`credit-rates/<region>.yaml`（费率系数）与 `vendors/pricing/<region>.yaml`（渠道单价） | `viewer` | 11.1、11.2；ADM-QUO-04 |
| `/subscriptions/events` | 订阅事件 | App Store 通知与对账结果 | `support` | 11 |
| `/deletions` · `/deletions/:id` | 注销工单 | 状态、步骤进度、倒计时、手动重试 | `support`（重试需 `ops`） | 9.3 |
| `/config-releases` · `/:version` | 配置发布 | 候选列表、评测报告、差异、发布、灰度、回滚 | `publisher` | 6、7、8 |
| `/site-adapters` | 站点适配器 | 各站点提取成功率、失败原因分布、白名单状态（只读） | `viewer` | 7.1、9.1.3 |
| `/samples` | 预置样帖 | 上传静态音频与脚本、排序、上下线 | `ops` | 7.1、7.3 |
| `/compliance/moderation` | 机审拦截（仅 cn） | 按类别、时间统计，单条只显示 `taskId` 与类别 | `compliance` | 9.3 |
| `/compliance/disclosure` | 备案公示 | 当前生效的模型备案公示信息、合成标识资源版本（只读） | `compliance` | 9.3 |
| `/risk` | 风控 | App Attest 失败设备、频控命中、异常用量账户 | `ops` | 11.2.3 |
| `/audit` | 操作审计 | 后台全部写操作记录 | `owner` | — |
| `/admin-users` | 后台账号 | 邀请、角色、停用 | `owner` | — |

`compliance` 页面只在 `region = cn` 时注册到路由。

---

## 6. 前端装配（D-C 取代原 Refine 配置）

原 Refine 的 resource 声明与 dataProvider 已由 [ADR 0014](../adr/0014-web-ui-antd.md)（D-C）与 [07 §6.2](07-tech-selection-and-architecture.md) 取代。现行与目标装配：

### 6.1 路由声明

页面按 `views/<域>/` 组织；D-C 落地后由 TanStack Router 声明，`compliance` 仅在 `region = cn` 时注册。

### 6.2 数据访问

页面只调用 hooks，不直接 `fetch`。hooks 基于 TanStack Query，底层调用 `callRoute`：方法、路径、请求与响应 schema 都取自 `ADMIN_ROUTE_BY_ID`（`packages/contracts/src/admin.ts`）。现行实现为 `apps/admin-web/src/lib/admin-api-client.ts`。

### 6.3 认证（原 authProvider）

| 动作 | 现行路由（`ADMIN_ROUTE_BY_ID`） |
| --- | --- |
| 登录 | `admin_auth_challenge`（`POST /v3/admin/auth/challenge`）→ `startAuthentication()` → `admin_auth_passkey_login`（`POST /v3/admin/auth/passkey-login`），返回后台会话 Bearer 凭证（鉴权类型 `admin_bearer`） |
| 会话检查与身份 | `admin_session_me`（`GET /v3/admin/session/me`），返回 `AdminSessionProfileSchema`：`admin_id`、`display_name`、`bound_region`、`assigned_roles`、`active_role`、`reauth_valid_until_epoch_ms`、`idle_timeout_sec`；401 → 跳转登录 |
| 重新认证 | `admin_auth_reauth`（`POST /v3/admin/auth/reauth`） |
| 切换角色 | `admin_session_switch_role`（`POST /v3/admin/session/switch-role`，需重新认证并填写原因） |
| 恢复码绑定新 Passkey | `admin_auth_recovery_bind_passkey` |
| 登出 | 注册表中没有独立的登出路由，会话按 `idle_timeout_sec` 失效；是否需要显式登出待定 |
| 错误处理 | 401 → 回到登录；403 → 提示无权限 |

### 6.4 权限查表（原 accessControlProvider）

注册表中没有单独的权限查询路由。建议前端按 `admin_session_me` 返回的 `active_role`，对照与 `ADMIN_ROUTE_PERMISSIONS`（§7.2）一致的角色表决定显示与隐藏（前端现状未核对）；服务端仍对每个请求独立校验。

---

## 7. `admin-api`

### 7.1 接口

权威定义：路由在 `packages/contracts/src/admin.ts` 与 `routes.ts` 的 `ADMIN_API_ROUTES`（前缀 `/v3/admin`，逐条声明，不使用统一的 `/admin/<resource>` CRUD 形态）；角色与操作约束在 `apps/server/src/modules/admin/permissions.ts` 的 `ADMIN_ROUTE_PERMISSIONS`。下表由两者导出（2026-11-29，28 条，全部已登记权限）。

| 路由 ID | 方法与路径 | 允许角色 | 重新认证 | 必填原因 | 双人复核 | 仅 cn |
| --- | --- | --- | --- | --- | --- | --- |
| `admin_auth_challenge` | `POST /v3/admin/auth/challenge` | 公开 | — | — | — | — |
| `admin_auth_passkey_login` | `POST /v3/admin/auth/passkey-login` | 公开 | — | — | — | — |
| `admin_auth_recovery_bind_passkey` | `POST /v3/admin/auth/recovery-bind-passkey` | 公开 | — | 是 | — | — |
| `admin_session_me` | `GET /v3/admin/session/me` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_auth_reauth` | `POST /v3/admin/auth/reauth` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_session_switch_role` | `POST /v3/admin/session/switch-role` | `viewer`、`ops`、`compliance`、`owner` | 是 | 是 | — | — |
| `admin_support_lookup` | `POST /v3/admin/accounts/support-lookup` | `ops`、`owner` | — | — | — | — |
| `admin_metrics_compute_cost` | `GET /v3/admin/metrics/compute-cost` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_quota_compensate` | `POST /v3/admin/quota/compensate` | `owner` | 是 | 是 | 是 | — |
| `admin_approval_approve` | `POST /v3/admin/approvals/:approvalId/approve` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_compliance_interceptions` | `GET /v3/admin/compliance/interceptions` | `compliance`（职责分离） | — | — | — | 是 |
| `admin_compliance_complaints` | `GET /v3/admin/compliance/complaints` | `compliance`（职责分离） | — | — | — | 是 |
| `admin_compliance_complaint_resolve` | `POST /v3/admin/compliance/complaints/:complaintId/resolve` | `compliance`（职责分离） | 是 | 是 | — | 是 |
| `admin_config_releases_list` | `GET /v3/admin/config-releases` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_config_releases_publish` | `POST /v3/admin/config-releases/publish` | `owner` | 是 | 是 | 是 | — |
| `admin_config_releases_rollback` | `POST /v3/admin/config-releases/rollback` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_flags_list` | `GET /v3/admin/flags` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_flags_set` | `POST /v3/admin/flags/set` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_incidents_list` | `GET /v3/admin/incidents` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_incidents_create` | `POST /v3/admin/incidents` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_incident_status_transition` | `POST /v3/admin/incidents/:incidentId/status` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_cache_denylist_list` | `GET /v3/admin/cache-denylist` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_cache_denylist_add` | `POST /v3/admin/cache-denylist` | `owner`、`ops`、`compliance` | 是 | 是 | — | — |
| `admin_recommended_feed_list` | `GET /v3/admin/recommended-feed` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_recommended_feed_curate` | `POST /v3/admin/recommended-feed/curate` | `owner`、`ops` | 是 | 是 | — | — |
| `admin_audit_logs` | `GET /v3/admin/audit-logs` | `viewer`、`ops`、`compliance`、`owner` | — | — | — | — |
| `admin_feedback_list` | `GET /v3/admin/feedback` | `ops`、`owner` | — | — | — | — |
| `admin_feedback_update` | `PATCH /v3/admin/feedback/:feedbackId` | `ops`、`owner` | — | 是 | — | — |

### 7.2 权限矩阵（表驱动）

- 角色只有四个：`viewer`、`ops`、`compliance`、`owner`（`AdminRoleSchema`）。早期设计中的 `support`、`publisher` 未实现；本文 §5、§13、§14 中出现的这两个角色以本节为准。
- 每条规则声明 `allowedRoles`、`requiresReauth`、`requiresReason`、`supportsMakerChecker`、`financialFieldsVisibleRoles`、`cnOnly`、`strictRoleSeparation`。
- `admin-api` 启动时校验已挂载路由都在表中，未登记即抛 `UnregisteredAdminRouteError` 并中止启动；重复规则抛 `DuplicateAdminPermissionRuleError`。
- 合规路由带 `strictRoleSeparation`，只允许 `compliance`，`owner` 也不能访问（职责分离）。
- 测试遍历「全部路由 × 全部角色」，断言允许 / 拒绝与表一致。

### 7.3 数据访问

- 数据库角色 `admin_limited`（现行 `apps/server/drizzle/0002_roles_and_grants.sql`）：`users` 不可读 `email_enc`，`sessions` 不可读 `session_key_enc`，`user_keys` 无任何权限；`quota_balances`、`vendor_usage`、`quota_ledger`、`stream_sessions`、`cache_index`、`erasure_receipts`、`audit_subjects` 只读；`admin_audit_log` 只能 `SELECT`、`INSERT`。以下为设计要求：对业务表只有 `SELECT`，写操作只能通过 `admin` 模块调用其他模块的公开接口（例如补偿调用 `quota.grant`）。
- 返回给前端前，`users` 中只暴露 `id`、`email_hash` 前缀、`status`、`home_region`、`created_at`。

### 7.4 审计

`audit` 中间件包裹所有写接口：`admin_id`、`active_role`、`action`、`target_type`、`target_id`、`before`、`after`（个人信息字段先脱敏）、`reason`、`trace_id`、`at`。`admin_audit_log` 只允许 `INSERT`（数据库层 `REVOKE UPDATE, DELETE`）。

---

## 8. 认证与会话

1. `owner` 在 `/admin-users` 发出邀请 → 生成一次性邀请链接（24 h 有效）→ 被邀请人打开并注册 Passkey。
2. 登录：Passkey 断言 → 服务端设置 `__Host-admin_sid` Cookie（`HttpOnly`、`Secure`、`SameSite=Strict`、`Path=/`），8 h 绝对过期、30 min 无操作过期。
3. 所有写请求另带 `X-Admin-CSRF` 头（登录时下发、存内存），作为 `SameSite` 之外的第二道防护。
4. 敏感操作（补偿、发布、回滚、吊销全部会话、改角色）需在 5 min 内完成过一次 `reauth`。
5. 零信任网关在应用之前做身份校验：海外 Cloudflare Access 或 AWS Verified Access；国内阿里云 IDaaS 或 IP 白名单。网关身份与后台账号做邮箱绑定校验。

---

## 9. 配置发布页设计

```mermaid
flowchart LR
  A[候选版本列表] --> B[版本详情]
  B --> C[评测报告链接<br/>两区门禁结果]
  B --> D[与当前生效版本的差异]
  B --> E{发布}
  E -->|灰度 1/5/20/50/100%| F[观察指标卡<br/>TTFA、降级率、验证失败率]
  F -->|异常| G[一键回滚到上一版本]
  F -->|正常| H[提升灰度比例]
```

- 只有 CI 上传、签名校验通过、且两区门禁均为通过的版本才出现在候选列表；评测未通过的版本显示但不可发布。
- 灰度按 `hash(userId) mod 100` 分桶，服务端决定每个流式会话使用哪个配置版本，并记录版本号便于对比（现行 `stream_sessions` 无此列，未实施）。
- 同一时间只允许一个版本处于灰度中。

---

## 10. 构建、部署与运行时配置

- `vite build` 产出静态文件；CI 上传到本区 `admin-web` bucket，CDN 前置零信任网关。
- 运行时配置 `runtime-config.json`（`apiBase`、`region`、`sentryDsn`）在部署时写入，同一构建产物可部署到两区。
- CSP：`default-src 'self'; script-src 'self'; connect-src 'self' <apiBase> <sentry>; frame-ancestors 'none'`；不加载任何第三方脚本、字体或统计。
- `admin-api` 与后端同镜像，以 `ROLES=admin-api` 启动，独立服务、独立安全组。

---

## 11. 测试

| 层 | 工具 | 内容 |
| --- | --- | --- |
| 组件 | Vitest（`jsdom`）+ Testing Library | `packages/ui` 组件的真实 DOM 渲染、交互与无障碍状态；`JsonViewer` 脱敏；`ConfirmAction` 必填原因；拦截 `[antd:` 控制台弃用警告 |
| 页面 | Vitest + MSW | 用录制的 admin API 响应测试列表、筛选、权限隐藏 |
| 权限 | `admin-api` 集成测试 | 路由 × 角色全矩阵 |
| 端到端 | Playwright（预发） | 登录（虚拟认证器模拟 Passkey）→ 查账户 → 补偿 → 审计可见；发布 → 灰度 → 回滚 |

---

## 12. `apps/admin-web/AGENTS.md` 要点

1. 新页面先在 `packages/contracts/src/admin.ts` 声明路由并运行 `pnpm contracts:gen`，再经注册表调用；不手写路径与请求类型。
2. 只使用 `@pcr/ui`（基于 `antd@6` 封装，含全局 `ConfigProvider`/`StyleProvider`）组件，布局与专用可视化使用 Tailwind CSS v4；禁止绕过 `@pcr/ui` 直接使用 `ConfigProvider`/`StyleProvider` 或调用 `antd` 静态反馈方法，不引入 Refine、`react-hook-form` 或新增 shadcn / Radix 原语。
3. 每新增一个 `admin-api` 写接口，必须同时更新 `PERMISSIONS` 表与审计中间件覆盖，并补充权限矩阵测试。
4. 页面上不展示邮箱明文、帖子正文、评论、译文、URL。
5. 危险操作统一使用 `ConfirmAction`，按需要求原因与重新认证。
6. 需人工审阅：`providers/auth-provider.ts`、`modules/admin/permissions.ts`、审计中间件、任何 `compliance` 页面。

---

## 13. 业务闭环增补（《管理后台 PRD》v1.1）

### 13.1 新增路由

| 路由 | 页面 | 主要内容 | 最低角色 | 管理后台 PRD |
| --- | --- | --- | --- | --- |
| `/flags` | 运行时开关 | 白名单开关、当前值、剩余有效期、各实例生效确认、历史 | `viewer`（设置需 `ops` / `publisher` + 原因 + 重新认证） | 5.15 |
| `/data-requests` · `/:id` | 个人数据请求 | 导出请求进度、期限、步骤、重试 | `support`（重试需 `ops`） | 5.16 |
| `/compliance/complaints` · `/:id` | 投诉举报（仅 cn） | 队列、剩余时限、机审记录、处理结论 | `compliance` | 5.11 |
| `/settings/regions` | 区域状态 | 未启用 / 预发 / 生产 | `owner` + 重新认证 | 5.14 |

账户页搜索框同时接受支持码、用户 ID、任务 ID；订阅事件页增加「重新处理」动作（`ops`）。

### 13.2 新增接口与权限

> 本节为《管理后台 PRD》闭环增补的设计，所列 `/admin/*` 接口与 `support`、`publisher` 角色尚未进入现行注册表。实现时先在 `ADMIN_API_ROUTES` 声明 `/v3/admin/*` 路由，再登记 `ADMIN_ROUTE_PERMISSIONS`，并以 §7 为准。

```ts
// 追加到 PERMISSIONS
'GET /admin/runtime-flags':                      ['viewer', 'support', 'ops', 'publisher', 'compliance', 'owner'],
'POST /admin/runtime-flags':                     ['ops', 'publisher', 'owner'],   // 设置或续期
'POST /admin/runtime-flags/:key/clear':          ['ops', 'publisher', 'owner'],
'GET /admin/data-requests':                      ['support', 'ops', 'owner'],
'POST /admin/data-requests/:id/retry':           ['ops', 'owner'],
'POST /admin/subscription-events/:id/reprocess': ['ops', 'owner'],
'GET /admin/compliance/complaints':              ['compliance'],
'POST /admin/compliance/complaints/:id/resolve': ['compliance'],
'PATCH /admin/regions/:region':                  ['owner'],
'POST /admin/config-releases/:version/publish-tiers': ['owner'],   // 含档位参数变更的版本只能走此接口
```

- `POST /admin/config-releases/:version/publish` 在服务端检查版本差异：含 `tiers.yaml`、`quotas.yaml` 变更时拒绝并提示改用 `publish-tiers`。
- 发布前兼容性检查：读取各区域当前服务端版本（实例上报）与包声明的 `minServerVersion`；客户端包额外要求测试台架 G9、G2 通过。
- 样帖上传接口校验台架签名（台架签名公钥随配置包下发）与响度报告。
- 投诉详情中的用户自填文字由服务端用用户 DEK 解密后只返回给 `compliance`，响应不进入访问日志的 body 采样。

### 13.3 新增组件

| 组件 | 用途 |
| --- | --- |
| `FlagSwitchCard` | 开关名称、当前值、到期倒计时、生效实例数 / 总实例数、设置与清除按钮 |
| `DeadlineBadge` | 注销、导出、投诉共用的期限徽标：正常 / 临期 / 超期三态，文字 + 图标，不只靠颜色 |
| `RuleEffectDiff` | 订阅事件的档位与配额变化（前 → 后）及规则版本 |

---

## 14. 后台内部闭环增补（《管理后台 PRD》v1.2）

### 14.1 新增路由

| 路由 | 页面 | 主要内容 | 最低角色 | 管理后台 PRD |
| --- | --- | --- | --- | --- |
| `/alerts` | 告警中心 | 告警列表、确认、关闭结论、转为事件 | `viewer`（关闭需为路由到的角色） | 5.17 |
| `/incidents` · `/:id` | 事件记录 | 时间线（自动关联的开关、回滚、补偿）、影响估算、批量补偿、关闭 | `viewer`（创建与关闭需 `ops` / `publisher` / `owner`） | 5.18 |
| `/cache/denylist` | 公共缓存治理 | 按任务下架、禁止名单、容量与命中率 | `ops`（海外）/ `compliance`（国内）/ `owner` | 5.19 |
| `/settings/system` | 系统设置 | 值班渠道、告警阈值、测试告警 | `owner` | 5.20 |
| `/biz` | 经营指标 | 档位、订阅流转、拦截层转化、配额使用分布、成本；周导出 | `owner`、`publisher` | 5.2 DASH-09 |

### 14.2 新增接口与权限

> 本节为《管理后台 PRD》闭环增补的设计，所列 `/admin/*` 接口与 `support`、`publisher` 角色尚未进入现行注册表。实现时先在 `ADMIN_API_ROUTES` 声明 `/v3/admin/*` 路由，再登记 `ADMIN_ROUTE_PERMISSIONS`，并以 §7 为准。

```ts
'GET /admin/alerts':                                   ['viewer', 'support', 'ops', 'publisher', 'compliance', 'owner'],
'POST /admin/alerts/:id/ack':                          ['support', 'ops', 'publisher', 'compliance', 'owner'], // 服务端再校验 routed_role
'POST /admin/alerts/:id/close':                        ['support', 'ops', 'publisher', 'compliance', 'owner'],
'POST /admin/incidents':                               ['ops', 'publisher', 'owner'],
'POST /admin/incidents/:id/close':                     ['ops', 'publisher', 'owner'],
'POST /admin/incidents/:id/batch-compensations/preview': ['ops', 'owner'],
'POST /admin/incidents/:id/batch-compensations/confirm': ['owner'],
'POST /admin/cache/takedown':                          ['ops', 'compliance', 'owner'],  // 服务端按区域再限制 ops / compliance
'DELETE /admin/cache/denylist/:key':                   ['ops', 'compliance', 'owner'],
'PATCH /admin/system-settings':                        ['owner'],
'POST /admin/system-settings/test-alert':              ['owner'],
'POST /admin/config-releases/:version/promote':        ['publisher', 'owner'],          // 服务端检查 T_canary_min，owner 可带 skipReason
'POST /admin/access-reviews':                          ['owner'],
'GET /admin/biz-metrics':                              ['publisher', 'owner'],
```

### 14.3 新增组件

| 组件 | 用途 |
| --- | --- |
| `AlertRow` | 级别、类型、对象链接、计数、`T_ack` 倒计时、确认与关闭 |
| `IncidentTimeline` | 事件时间线：告警、开关、回滚、补偿、审计按时间排列 |
| `CanaryGate` | 当前灰度级别、剩余观察时间、对比指标是否越界、放量按钮状态 |
| `AttestationBadge` | 门禁证明验签结果、区域、豁免项与到期时间 |
