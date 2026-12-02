# Post&Comments Reader 详细设计（LLD）· 管理后台

> **管辖边界声明**
> - **主管收录范围（In-Scope）**：`apps/admin-web` 前端装配（Ant Design 6 `@pcr/ui` 封装 + Tailwind CSS v4 布局层 + TanStack Query/Router）与同仓独立角色进程 `admin-api` 工程设计、区域零信任物理隔离与 `admin_limited` 数据库列级禁读约束、单人多角色显式切换（`viewer`/`ops`/`compliance`/`owner`）与硬件 `Passkey` 重验、`argon2id` 离线恢复码与 `require_maker_checker` 异人复核、Git `Ed25519` 配置包与 `JWS` 证明双重验签灰度发布、限时应急开关、算力与 `tts_hedged_extra_cost` 核算、白名单异常日志导出、支持码（`support_code`）查账、事件关联批量毫点补偿及公共缓存 `cache-denylist` 下架闭环。
> - **绝对排他范围（Out-of-Scope）**：全局架构与技术栈总览归口 [docs/hld.md](../hld.md)；后台产品需求归口 [docs/prd/prd-admin-console.md](../prd/prd-admin-console.md)；主业务流式编排归口 [docs/lld/backend.md](backend.md)；容器部署归口 [docs/lld/deployment.md](deployment.md)；接口契约归口 `packages/contracts/`。严禁在管理后台任何存储、接口或导出中展示用户私有正文、原始外链、解密音频或第三方 Cookie；严禁在线编辑提示词。

---

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.3（2026-12-01） |
| v1.3 变更 | 按 [ADR 0014](../adr/0014-web-ui-antd.md)（D-C）同步：管理后台与 `@pcr/ui` 组件库改用 Ant Design 6（`antd@6` + `@ant-design/cssinjs` + `@ant-design/icons@6`），保留 Tailwind CSS v4 仅作布局与专用可视化层；表单改用 `antd` 内置 `Form` + Zod 校验适配（不再引入 `react-hook-form`）；`ResourceTable` 随迁移改为基于 `antd` `Table`（替代 `@tanstack/react-table`）；前端组件测试环境迁至 `jsdom` + `@testing-library/react` |
| v1.2 变更 | §4.2、§7.3、§9 中的任务（jobs）引用改为流式会话，§7.3 数据库权限按现行迁移文件；按 06 已决定事项同步（D-C）：技术栈由 Refine + Ant Design 改为 Tailwind 4 + Radix / shadcn（`@pcr/ui`），数据层为注册表驱动的 `callRoute` + TanStack Query（§2、§3、§4、§6、§12）。§7.1 接口表与 §7.2 权限矩阵改为由 `ADMIN_API_ROUTES` 与 `ADMIN_ROUTE_PERMISSIONS` 导出的现行内容；§13.2、§14.2 标注为未实现的增补设计 |
| v1.1 变更 | 新增 §13–§14（后台闭环：开关、数据请求、告警、事件、缓存治理、系统设置、经营指标的路由与权限）；依据改为主 PRD v2.7 草案与《管理后台 PRD》；统一额度池：新增 `CreditText`、`UsageBreakdown` 组件，配额参数页展示费率表 |
| 依据 | 主 PRD v2.7 草案（重点：7.1、7.3、9.3、9.5、9.6、11、12）；《管理后台 PRD》v1.3；`../hld.md`、`backend.md`、`../hld.md`、[ADR 0014](../adr/0014-web-ui-antd.md) |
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

原 Refine 的 resource 声明与 dataProvider 已由 [ADR 0014](../adr/0014-web-ui-antd.md)（D-C）与 [07 §6.2](../hld.md) 取代。现行与目标装配：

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

---

## 附录：零信任隔离、Passkey 治理、签名配置发布与运维闭环规格（收敛自原 Admin SDD）

### 1.3 自定义符号与外部依赖参数说明

本文档引用的跨规范工程符号与待标定治理参数统一采用抽象符号与参数接口表达，严禁在源码实现中将待标定阈值硬编码为固定常量：

| 符号代号 | 物理或工程意义 | 量纲与数学约束 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $[N_{\min}, N_{\max}]$ | `STANDARD` 档位单帖入选评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$ | 配置注入 | `docs/hld.md`、`config/runtime.yaml` |
| $N_{\text{brief}}, N_{\text{deep}}$ | `BRIEF` 与 `DEEP` 档位单帖入选评论上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 配置注入 | `docs/hld.md`、`config/runtime.yaml` |
| $\theta_{\text{brief}}, \theta_{\text{junk}}$ | `BRIEF` 最低信息密度准入阈值与灌水过滤阈值 | 无量纲实数，$0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$ | 配置注入 | `docs/hld.md`、`config/runtime.yaml` |
| $K_{\text{voice}}$ | 单帖会话网友多角色声线槽位数 | 正整数，硬约束 $K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/hld.md`、`config/runtime.yaml` |
| $T_{\text{hedge\_ms}}, T_{\text{tts\_timeout\_ms}}$ | 主线语音合成触发对冲提前量与首包超时切换阈值 | 正整数毫秒（`_ms`），$0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | 配置注入 | `docs/hld.md`、`config/routing/` |
| $T_{\text{priv\_ttl\_hours}}$ | `PRIVATE` 域加密对象云端最长存活时间 | 正整数小时（`_hours`） | 配置注入 | `docs/hld.md`、`config/privacy.yaml` |
| $Q_{\text{pool\_mc}}, R_{\text{daily}}$ | 账户统一额度池毫点余额（`1` 点 `= 1000` 毫点）与单日公平使用调用上限 | 整数毫点（`_mc`）/ 正整数次/日 | 配置注入 | `docs/lld/backend.md`、`config/quotas.yaml` |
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
