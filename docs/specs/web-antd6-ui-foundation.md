# 任务级 SPEC：`web-antd6-ui-foundation`（`@pcr/ui` `antd@6` 底座与双端样式对齐）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.0（2026-12-01） |
| 关联决策与规范 | [ADR 0014](../adr/0014-web-ui-antd.md)（`D-C`）、[typescript-antd6.md](../../.agents/rules/typescript-antd6.md)、[08-library-governance-registry.md](../arch/08-library-governance-registry.md)（`W-01`、`W-02`、`W-03`、`W-04`）、[DEFINITION_OF_DONE.md](../../.agents/specs/DEFINITION_OF_DONE.md) |
| 适用任务卡 | `.scratch/tasks/pending/web-antd6-ui-foundation.json` |
| 主管收录范围（In-Scope） | 1. Web 前端与 `@pcr/ui` 的 `antd@6` 依赖安装、冗余依赖清理与 `peerDependencies` 规范化；<br>2. `@pcr/ui` 新增根包装（`PcrUiProvider`）、错误边界（`ErrorBoundary`）与 Zod-to-Antd 表单校验适配器；<br>3. `@pcr/ui` 基础与复合组件迁移至 `antd@6` 内部实现及对外 Props 兼容约定；<br>4. `apps/admin-web`、`apps/testbench/web` 的全局 CSS `@layer` 入口清理与 `@pcr/ui` `jsdom` 交互测试底座 |
| 绝对排他范围（Out-of-Scope） | 1. 不在本任务中重写 `apps/admin-web/src/views/**` 或 `apps/testbench/web/src/pages/**` 业务页面（由下游任务卡 `admin-web-antd6-adopt` 与 `testbench-web-antd6-adopt` 承接）；<br>2. 不引入 TanStack Query / Router 或修改 `packages/contracts/` 接口契约；<br>3. 不重复复述全仓通用工程 DoD（归口 `DEFINITION_OF_DONE.md`） |

---

## 1. 依赖矩阵与清理边界

1. **新增与对齐依赖**：
   - `apps/admin-web/package.json` 与 `apps/testbench/web/package.json` 的 `dependencies` 新增 `antd@^6`、`@ant-design/cssinjs`、`@ant-design/icons@^6`、`dayjs`；
   - `packages/ui/package.json`：
     - 将 `react`、`react-dom`、`antd`、`@ant-design/cssinjs`、`@ant-design/icons`、`dayjs` 声明在 `peerDependencies`（`antd` 与 `@ant-design/icons` 主版本锁定 `^6`），并在 `devDependencies` 中安装以支撑自身类型检查与单元测试；
     - **严禁**将 `antd`、`@ant-design/*`、`react`、`react-dom` 留在 `packages/ui` 的 `dependencies` 中（受 `check-workspace-deps.test.mjs` 拦截）。
   - `packages/ui`、`apps/admin-web`、`apps/testbench/web` 的 `devDependencies` 新增 `jsdom`、`@testing-library/react`（版本号在全仓保持一致并执行 `pnpm dedupe`）。
2. **清理冗余依赖**：
   - 移除 `packages/ui` 与 `apps/testbench/web` 中未使用的 `radix-ui`、`tw-animate-css`、`shadcn`、`cn`、`class-variance-authority`；
   - 若 `ResourceTable` 仍需短期兼容 `ColumnDef` 类型供未迁移的 `admin-web` 视图通过编译，可暂留 `@tanstack/react-table` 至 `admin-web-antd6-adopt` 完成后移除（严禁破坏 `admin-web` 类型检查与构建）；若在不破坏现有视图调用的前提下完成替代，可同步清理。

---

## 2. `@pcr/ui` 新增根包装与工具导出

1. **`PcrUiProvider`（统一根包装）**：
   - 按 `typescript-antd6.md` 固定层级顺序封装：
     `StyleProvider(layer)` → `ConfigProvider(locale={zhCN}, theme={...})` → `AntdApp`；
   - 同步导入 `dayjs/locale/zh-cn` 并执行 `dayjs.locale("zh-cn")`；
   - 支持可选 `themeMode?: "light" | "dark"`（对应 `theme.defaultAlgorithm` / `theme.darkAlgorithm`）与可选 `tokenOverrides`，将项目现有核心语义色（品牌主色、边框、背景、文字）映射至 `antd` `theme.token`。
2. **`ErrorBoundary`（视图级错误边界）**：
   - 捕获子树渲染异常，展示纯简体中文降级面板（不含任何英文字符），提供“重新加载视图”恢复按钮与可选 `onReset` / `fallback` 回调；不向界面暴露明文堆栈或敏感信息。
3. **`createZodAntdRule`（轻量 Zod 契约校验适配器）**：
   - 接收 `zod` schema（以及可选自定义中文报错），返回 `antd` `Form` 兼容的 `RuleObject`（基于 `safeParse` 异步校验返回 `Promise.resolve()` / `Promise.reject(new Error(zhMessage))`），不引入 `react-hook-form`。

---

## 3. 既有组件向后兼容与 `antd@6` 重构约定

为确保 `apps/admin-web` 与 `apps/testbench/web` 在本任务合入后即可零修改通过 `typecheck` 与 `build`，以下对外导出符号与核心 Props 必须保持向后兼容：

| 组件 | 内部实现要求（`antd@6`） | 向后兼容约束与关键行为 |
| :--- | :--- | :--- |
| `Button` | 基于 `antd` `Button` 封装 | 保留现有 `variant`（`default` / `outline` / `secondary` / `ghost` / `destructive`）与 `size`（`default` / `sm` / `lg`）映射；默认 `htmlType="button"`（兼容原 `type="button" \| "submit" \| "reset"`）；保留 `data-slot="button"`；不使用废弃 `iconPosition` 或 `Button.Group`。 |
| `Badge` | 基于 `antd` `Tag` 封装 | 保留现有 `variant`（`default` / `secondary` / `destructive` / `outline` / `cool` / `ok` / `warn`）语义视觉映射与 `data-slot="badge"`。 |
| `Card` 及子组件 | 基于 `antd` `Card` 或语义容器封装 | 保持 `Card`、`CardHeader`、`CardTitle`、`CardDescription`、`CardContent`、`CardFooter` 全部导出与既有组合用法不破坏，使用 `variant` 与 `styles`/`classNames` 替代废弃属性。 |
| `DetailDrawer` | 基于 `antd` `Drawer` 封装 | 保持 `open`、`title`、`subtitle`、`onClose`、`children`、`footer`、`className` Props；启用真模态层、支持按 `Esc` 键与点击遮罩触发 `onClose`；使用 `destroyOnHidden` 与 `styles`/`classNames`（禁止 `destroyOnClose` / `bodyStyle`）。 |
| `ConfirmAction` | 基于 `antd` `Form`、`Input.TextArea`、`Alert`（使用 `title` 非废弃 `message`）与 `Button` 封装 | 保持既有导出函数（`evaluateConfirmAction`、`canSubmitConfirmAction`、`guardConfirmActionSubmit`、`DEFAULT_MIN_REASON_LENGTH`）与 `ConfirmActionProps` 兼容；**禁止在渲染函数体内直接调用 `Date.now()`**（未传 `nowMs` 时通过状态时钟或定时刷新维护当前时间，满足 React 19 渲染纯度）；继续保留重验窗口校验、原因字数下限与双人审批提示。 |
| `ResourceTable` | 内部渲染迁至 `antd` `Table`（遵循 `size="small" \| "medium" \| "large"`、`scroll={{ x: "max-content" }}`、稳定 `rowKey`） | 保持现有 `ResourceTableProps<TData>` 兼容，使 `apps/admin-web` 全部视图零改动通过编译与构建；支持受控/响应外部 `pageSize` 变化；保留关键词筛选、排序、分页与行点击/键盘触发。 |

---

## 4. 全局样式入口对齐

- `apps/admin-web/src/index.css` 与 `apps/testbench/web/src/index.css` 顶部统一声明：
  ```css
  @layer theme, base, antd, components, utilities;
  @import "tailwindcss";
  ```
- 移除 `apps/testbench/web/src/index.css` 中的 `@import "shadcn/tailwind.css";` 与两套 CSS 中 `@theme inline` 内的同名自引用 CSS 变量（改用明确分层的底层变量命名）；
- `apps/testbench/web/src/components/ui/` 保持仅透传 `@pcr/ui`（或无冗余本地实现）。

---

## 5. 专属行为验收标准（Acceptance Criteria）

| 编号 | 可验证验收标准 |
| :--- | :--- |
| **AC-1** | `packages/ui` 的 `react`/`react-dom`/`antd`/`@ant-design/*` 均声明在 `peerDependencies`（不在 `dependencies`），全仓 `antd` 与 `@ant-design/icons` 为主版本 6，且未使用的 `shadcn`、`cn`、`radix-ui`、`tw-animate-css` 已清理，通过 `node --test scripts/check-workspace-deps.test.mjs`。 |
| **AC-2** | `@pcr/ui` 导出 `PcrUiProvider`（按 `StyleProvider(layer)` → `ConfigProvider(locale=zhCN)` → `AntdApp` 嵌套并初始化 `dayjs/locale/zh-cn`）、`ErrorBoundary` 与 `createZodAntdRule`，并有对应单元测试验证中文语言包生效、异常子树被降级 UI 捕获且点击恢复按钮触发重试、Zod 规则能正确放行与拦截非法输入。 |
| **AC-3** | `DetailDrawer` 底层使用 `antd` `Drawer`（`destroyOnHidden`），在 `jsdom` + `@testing-library/react` 交互测试中验证打开渲染内容、点击关闭按钮及按 `Escape` 键均触发 `onClose`。 |
| **AC-4** | `ConfirmAction` 在组件渲染函数体内不直接调用 `Date.now()`，在 `jsdom` 交互测试中验证：未重验或原因字数不足时提交按钮禁用并阻止提交；重验有效且输入合法原因后提交表单触发 `onConfirm` 传入去空白原因。 |
| **AC-5** | `packages/ui` 的 Vitest 运行在 `environment: "jsdom"` 下（含 `matchMedia` / `ResizeObserver` 桩），公共测试 setup 拦截并拒绝控制台 `[antd:` 弃用警告；全部测试无警告通过。 |
| **AC-6** | `apps/admin-web/src/index.css` 与 `apps/testbench/web/src/index.css` 均声明 `@layer theme, base, antd, components, utilities;` 且无 `@import "shadcn/tailwind.css"` 与同名自引用变量；两套前端 `typecheck` 与生产 `build` 零改动业务页即可全部通过。 |
| **AC-7** | 全简体中文零英文字符校验（`validateLocaleDictionary` 与 `scanTsxSourceForAsciiViolations`）在 `@pcr/ui` 全部组件上通过。 |
