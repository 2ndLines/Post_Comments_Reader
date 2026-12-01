# 0014 管理后台与测试台架 UI 改用 Ant Design 6（`@pcr/ui` 封装）并保留 Tailwind v4 布局层（D-C）

* 状态：已采纳（2026-12-01，负责人）；替代 [ADR 0005](0005-web-ui-shadcn.md)。
* 适用路径：`apps/admin-web/**`、`apps/testbench/web/**`、`packages/ui/**`
* 依据：Ant Design 6 官方文档（React 19 原生支持、Tailwind CSS v4 `@layer` 集成、`StyleProvider` 与 `ConfigProvider` 中文语言包），2026-12-01 经 Context7 查阅；项目全栈治理台账 [08-library-governance-registry.md](../arch/08-library-governance-registry.md)（`W-01`、`W-03`、`W-05`）。

## 背景

[ADR 0005](0005-web-ui-shadcn.md) 曾选定 Tailwind 4 + Radix / shadcn 并在 `@pcr/ui` 自建共享组件库。经 2026-12-01 全仓盘点，当前 `@pcr/ui` 仅落地少量基础原语，模态抽屉、弹窗表单、日期筛选、全局通知等中后台标准交互组件长期缺位，且管理后台尚未接入真实后端接口。两个后台本质均为高密度内部运营与研发工具，自行组装并维护无障碍与复杂表单交互的成本高于直接采用成熟企业级组件库。同时，`antd@6` 已默认原生支持 React 19 并支持通过 CSS `@layer` 与 Tailwind v4 无冲突共存，触发了原 ADR 0005 的重新评估条件。

## 决定

1. **组件库与表单**：管理后台与测试台架的通用中后台组件（表格、抽屉、弹窗、表单、筛选器、日期选择、标签、通知提示等）统一采用 `antd@6`（主版本固定为 6，配合 `@ant-design/cssinjs` 与 `@ant-design/icons@6`），通过 `@pcr/ui` 统一封装主题、全局配置与业务复合组件。表单直接使用 `antd` 内置 `Form` 配合轻薄的 Zod 契约校验适配，**不再引入 `react-hook-form`**，避免维护两套表单状态机。
2. **Tailwind CSS v4 边界**：保留 Tailwind v4 仅用于页面布局、间距栅格与专用可视化组件（如波形条、配置差异视图、音色矩阵）。入口必须按 `antd` 官方规范包裹 `<StyleProvider layer>` 并在全局 CSS 顶部声明 `@layer theme, base, antd, components, utilities;`。
3. **数据获取与路由保持不变**：接口调用仍经 `callRoute`（`packages/contracts`），服务端状态用 TanStack Query，路由用 TanStack Router；**仍禁止引入 Refine（`@refinedev/*`）**，避免其 `dataProvider` 与 `callRoute` 职责重叠。
4. **中文红线与全局封装**：`@pcr/ui` 统一提供根包装组件，固定配置 `<ConfigProvider locale={zhCN}>` 覆盖组件内置英文文案，继续执行全简体中文、零英文缩写界面校验。
5. **清理过渡期冗余依赖**：随迁移完成，移除 `packages/ui` 与 `apps/testbench/web` 中未使用的 `radix-ui`、`tw-animate-css`、误装进生产依赖的 `shadcn` / `cn` 以及已替代的 `class-variance-authority`、`@tanstack/react-table`；`packages/ui` 的 `react`/`react-dom`/`antd` 声明为 `peerDependencies`（开发测试放 `devDependencies`）。
6. **测试底座配套**：前端测试环境由 `node` + `renderToStaticMarkup` 迁至 `jsdom` + `@testing-library/react`（配套浏览器 API 桩），覆盖真实交互行为与无障碍状态。

## 必须保持

* 所有请求必须走统一契约路由与 Zod 校验，禁止在视图中手写路径字面量或绕过鉴权。
* 敏感字段脱敏（`JsonViewer`）、单人多角色 Passkey 重验守卫（`ConfirmAction`）、双人复核提示与区域/环境常驻标识（`RegionBadge`、`RoleSwitcher`）继续集中封装在 `@pcr/ui` 内，不分散至各业务页。
* `apps/admin-web` 与 `apps/testbench/web` 继续消费同一个 `@pcr/ui` 体系，不在各应用内另建独立主题或组件副本。

## 备选

* 维持 ADR 0005 并按 shadcn 官方规范补齐 `components.json`、`tailwind-merge`、`radix-ui` 交互原语：视觉完全自定义、包体更轻，但中后台复杂交互组件组装与无障碍维护成本持续偏高。
* 引入 Refine + Ant Design：Refine 的数据层与本仓单一契约 `callRoute` + TanStack Query 冲突，不采纳。

## 后果

* 新增依赖 `antd@^6`、`@ant-design/cssinjs`、`@ant-design/icons@^6`（仅限 Web 前端与 `@pcr/ui`）。
* 现有基于旧原语的页面按分批计划迁至 `@pcr/ui`（`antd@6` 封装层），迁移完成前不得新增基于 `radix-ui` / `shadcn` 的新组件。

## 机器检查

`scripts/check-workspace-deps.test.mjs`（`boundaries.architecture-dependency-rules`）执行以下检查并附带负向自测用例：
* 依赖边界：禁止 `@refinedev/*`、`react-hook-form`、`@ant-design/v5-patch-for-react-19`；`antd` 与 `@ant-design/icons` 必须为主版本 `6`；`packages/ui` 不得将 `antd` / `@ant-design/*` 写入 `dependencies`；
* 源码边界：禁止命名空间全量导入 `antd`/`@ant-design/icons`；禁止业务应用绕过 `@pcr/ui` 直接使用 `ConfigProvider`/`StyleProvider`；`@pcr/ui` 的 `ConfigProvider` 须显式声明 `locale`；禁止静态反馈方法（`message.*`/`notification.*`/`Modal.confirm` 等）及 `antd@6` 高频废弃 Props（`destroyOnClose`、`bodyStyle`、`overlayStyle`、`dropdownRender`、`bordered`、`iconPosition`、`size="middle"`、`Button.Group` 等）；
* 运行时与清理加严：底座迁移时在 `jsdom` 测试公共 setup 中拦截 `[antd:` 控制台弃用警告；完成依赖清理后补充禁止生产依赖混入 `shadcn`、`cn` 与新增 `radix-ui`。
