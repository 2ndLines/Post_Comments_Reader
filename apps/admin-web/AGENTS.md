# Admin Web 区域管理后台前端规约（`apps/admin-web`）

> 适用架构决策：D-C、D-F（见 `.agents/rules/architecture-decisions.md`）；详设见 [docs/lld/admin-console.md](../../docs/lld/admin-console.md)；`antd@6` 细则见 `.agents/rules/typescript-antd6.md`；契约步骤见 `.agents/rules/zod-openapi.md`。

## 1. 常用验证命令
- 增量快检：`pnpm --filter @pcr/admin-web run lint && pnpm --filter @pcr/admin-web run typecheck && pnpm --filter @pcr/admin-web run test && pnpm --filter @pcr/admin-web run build`
- 模块门禁：`node scripts/harness/run-gate.mjs --suite admin-web-v2`

## 2. 边界、授权与接口调用
- **单区零信任边界**：仅与本区 `admin-api` 通信，不直连 `bff` 或数据库，界面不提供跨区切换。
- **服务端权威授权**：前端角色判断仅控展示，安全授权以 `admin-api` 路由权限表 `ADMIN_ROUTE_PERMISSIONS`（`apps/server/src/modules/admin/permissions.ts`）、`Passkey` 重验与 `admin_limited` 为准；合法角色仅限 `viewer`、`ops`、`compliance`、`owner`（不新增已弃用的 `support`/`publisher`）。
- **强类型契约请求**：所有请求经 `src/lib/admin-api-client.ts` 与 `ADMIN_ROUTE_BY_ID`（`@pcr/contracts` Schema），不在视图直接 `fetch` 或手写路径字面量。新增接口须先在 `ADMIN_API_ROUTES` 声明并在 `ADMIN_ROUTE_PERMISSIONS` 登记，再补客户端调用。

## 3. 组件复用、安全交互与全中文呈现
- **统一复用 `@pcr/ui`**：通用组件沉淀并复用于 `packages/ui`（遵循 `.agents/rules/typescript-antd6.md`，不另建样式副本或绕过 `@pcr/ui`）；顶栏常驻不可隐藏的 `RegionBadge` 与 `RoleSwitcher`；双栏与宽表格容器使用 `minmax(0, 1fr)`、`min-w-0` 与 `tabular-nums`。
- **重验与输入防御**：角色提权与所有写操作（`ConfirmAction`）在渲染期与提交回调内实时校验 `nowMs ?? Date.now()` 处于有效 `Passkey` 重验窗口且填写合规操作原因；毫点、时长与窗口输入经 `Number.isSafeInteger` 与上下界校验（拒绝模糊通配符扫表）；配置仅支持验签包比对、灰度发布与回滚，不开放提示词在线编辑。
- **脱敏与零英文字符**：`JsonViewer` 同时做键名级（`*_enc`/`*-enc`/`*Enc`/`*dek*`/密钥令牌）与值级（PEM、`Bearer`、`sk-*`）擦除并安全序列化 `bigint`；非财务角色隐藏金额列。所有可见文案与 `aria-label`/`title`/`placeholder` 统一经 `@pcr/ui` 的 `useT()` 读取纯简体中文，通过 `validateLocaleDictionary` 与 `scanTsxSourceForAsciiViolations` 门禁。
