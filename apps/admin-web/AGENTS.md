# Admin Web 区域管理后台前端规约（`apps/admin-web`）

> 适用架构决策：D-C、D-F（见 `.agents/rules/architecture-decisions.md`）；详设见 [docs/lld/admin-console.md](../../docs/lld/admin-console.md)；`antd@6` 细则见 `.agents/rules/typescript-antd6.md`；契约步骤见 `.agents/rules/zod-openapi.md`。

## 1. 常用验证命令

- 增量快检：`pnpm --filter @pcr/admin-web run lint && pnpm --filter @pcr/admin-web run typecheck && pnpm --filter @pcr/admin-web run test && pnpm --filter @pcr/admin-web run build`
- 模块门禁：`node scripts/harness/run-gate.mjs --suite admin-web-v2`

## 2. 边界、授权与接口调用

- **单区零信任边界**：仅与本区 `admin-api` 通信，不直连 `bff` 或数据库，界面不提供跨区切换。
- **服务端权威授权**：前端角色判断仅控展示，安全授权以 `admin-api` 路由权限表 `ADMIN_ROUTE_PERMISSIONS`（`apps/server/src/modules/admin/permissions.ts`）、`Passkey` 重验与 `admin_limited` 为准；合法角色仅限 `viewer`、`ops`、`compliance`、`owner`（不新增已弃用的 `support`/`publisher`）。
- **强类型契约请求**：所有请求经 `src/lib/admin-api-client.ts` 与 `ADMIN_ROUTE_BY_ID`（`@pcr/contracts` Schema），不在视图直接 `fetch` 或手写路径字面量。新增接口须先在 `ADMIN_API_ROUTES` 声明并在 `ADMIN_ROUTE_PERMISSIONS` 登记，再补客户端调用。

## 3. 管理端专属交互

> 通用组件（`JsonViewer` 脱敏、`ConfirmAction`、`CreditText`）的约束见 [packages/ui/AGENTS.md](../../packages/ui/AGENTS.md)；全简体中文门禁与布局防溢出见 [typescript-antd6.md](../../.agents/rules/typescript-antd6.md)。本节只写管理端特有的规则。
- **常驻标识**：顶栏常驻不可隐藏的 `RegionBadge` 与 `RoleSwitcher`。
- **写操作一律走 `ConfirmAction`**：角色提权与所有写操作都经 `@pcr/ui` 的 `ConfirmAction`，要求处于有效 `Passkey` 重验窗口并填写操作原因。
- **输入防御**：毫点、时长与窗口输入经 `Number.isSafeInteger` 与上下界校验，拒绝模糊通配符扫表。
- **配置发布**：只支持验签包比对、灰度发布与回滚，不开放提示词在线编辑。
- **金额可见性**：非财务角色隐藏金额列（掩码复用 `CreditText`）。
