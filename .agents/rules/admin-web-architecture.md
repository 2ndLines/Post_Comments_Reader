---
trigger: glob
globs: apps/admin-web/**
paths:
  - "apps/admin-web/**"
description: >-
  Boundaries, data access and applicable architecture decisions for the
  regional admin console front end in apps/admin-web.
---

# 管理后台前端架构约束（`apps/admin-web`）

适用决定：D-C（Ant Design 6 + Tailwind v4 布局层、`@pcr/ui` 封装）、D-F（`/v3` 路由），索引见 [architecture-decisions.md](architecture-decisions.md)。组件、脱敏、重验、全中文界面细则见 `apps/admin-web/AGENTS.md`，本文不重复；接口改动的步骤见 [zod-openapi.md](zod-openapi.md)。

## 边界

- 只与本区部署的 `admin-api` 通信（零信任网关之后）；不直连 `bff`、数据库或其他服务。每区一套部署，界面不做跨区切换。
- 前端的角色判断只决定显示什么。授权以 `admin-api` 为准：路由权限表 `ADMIN_ROUTE_PERMISSIONS`（`apps/server/src/modules/admin/permissions.ts`）、Passkey 重验、列级受限数据库角色。不要把前端校验当作安全措施，也不要因为前端已拦截就省掉服务端检查。
- 角色只有 `viewer`、`ops`、`compliance`、`owner`。`docs/arch/03` 中的 `support`、`publisher` 是未实现的旧设计，不要据此新增角色。

## 接口调用（现状）

- 所有请求经 `src/lib/admin-api-client.ts`，路径取自 `ADMIN_ROUTE_BY_ID`，请求与响应用 `@pcr/contracts` 的 schema；不在视图里直接 `fetch`，不写路径字面量（红线扫描覆盖 `apps/admin-web/src`）。
- 新增后台接口：先在 `packages/contracts` 的 `ADMIN_API_ROUTES` 声明，再在 `ADMIN_ROUTE_PERMISSIONS` 登记角色、重验、原因与双人复核要求（未登记的路由会让 `admin-api` 启动失败），最后在 `admin-api-client.ts` 增加调用。
- 目标设计（`antd@6`、`callRoute`、TanStack Query、TanStack Router）尚未完成全量迁移。不要在单个功能里零散绕过 `@pcr/ui`；迁移按专项任务统一推进。

## 组件

- 新页面先复用 `@pcr/ui`（统一封装 `antd@6` 的 `StyleProvider layer`、`ConfigProvider(zhCN)`、主题与业务组件）；缺的通用组件加到 `packages/ui`，不在本应用另建组件体系。TypeScript + `antd@6` 具体 API、样式层级、表单与交互测试细则见 [typescript-antd6.md](typescript-antd6.md)；禁止引入 Refine、`react-hook-form` 与 `antd` 非 6 主版本（依赖检查拦截）。
