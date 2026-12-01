# 0005 管理后台与测试台架 UI 采用 Tailwind + shadcn（`@pcr/ui`）（D-C）

* 状态：已替代（2026-12-01，被 [ADR 0014](0014-web-ui-antd.md) 替代；原采纳于 2026-11-29，负责人）
* 适用路径：`apps/admin-web/**`、`apps/testbench/web/**`、`packages/ui/**`
* 背景：架构文档曾规划 Refine + Ant Design 5 + ECharts。两个后台以运营视图和专用可视化（波形、配置差异）为主；“全简体中文、零英文字符”界面规则（`validateLocaleDictionary`、`scanTsxSourceForAsciiViolations`）基于 `@pcr/ui` 执行。
* 决定：Tailwind 4 + Radix / shadcn，共享组件统一封装在 `@pcr/ui`；表格用 TanStack Table。服务端数据状态用 TanStack Query，路由用 TanStack Router，表单用 react-hook-form + 契约 schema，接口调用经 `callRoute`（见 [07 §6.2](../arch/07-tech-selection-and-architecture.md#62-web-前端appsadmin-webappstestbenchweb)）。
* 备选：Refine + Ant Design——适合大量标准 CRUD；其 dataProvider 与 `callRoute` + TanStack Query 职责重叠。
* 后果：新页面先复用 `@pcr/ui` 组件；缺的组件加到 `@pcr/ui`，不在应用内另建组件体系。
* 重新评估条件：后台新增页面以大量标准 CRUD 为主，且现有组件明显拖慢交付。
* 机器检查：`scripts/check-workspace-deps.test.mjs` 禁止上述路径直接依赖 `antd`、`@ant-design/*`、`@refinedev/*`。
