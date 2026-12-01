# 0008 客户端与管理端接口前缀保持 `/v3`（D-F）

* 状态：已采纳（2026-11-29，负责人）
* 适用路径：`packages/contracts/src/routes.ts`、`packages/contracts/src/admin.ts`
* 背景：架构文档曾写 `/v1`；`/v3` 已贯穿契约、iOS 生成代码与测试。
* 决定：客户端与管理端路由一律以 `/v3` 开头。本决定不约束测试台架路由（`/api/*` 与 `/api/v1/*` 是否合并另行决定）。
* 后果：新增路由先在 `routes.ts` 声明并运行 `pnpm contracts:gen`；不在 `ios/` 或 `apps/admin-web/src` 手写路径字面量。
* 重新评估条件：出现不兼容的大版本变更。
* 机器检查：`make verify-api-routes`（`scripts/verify-api-route-alignment.mjs`）与 `scripts/lint-redlines.mjs` 的路径字面量检查。
