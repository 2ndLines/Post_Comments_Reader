---
trigger: glob
globs: packages/ui/**, apps/admin-web/**, apps/testbench/web/**
paths:
  - "packages/ui/**"
  - "apps/admin-web/**"
  - "apps/testbench/web/**"
description: >-
  Official TypeScript and Ant Design v6 (antd@6) development standards and
  engineering best practices for @pcr/ui, admin-web, and testbench-web.
---

# TypeScript + Ant Design 6（`antd@6`）开发规范与工程实践

本规则承接 [ADR 0014](../../docs/adr/0014-web-ui-antd.md)（`D-C`），主管 `packages/ui`、`apps/admin-web` 与 `apps/testbench/web` 中 TypeScript 与 `antd@6` 的官方用法、样式隔离、类型安全、中文红线与测试标准。业务权限边界见 [apps/admin-web/AGENTS.md](../../apps/admin-web/AGENTS.md)，跨端接口契约见 [zod-openapi.md](zod-openapi.md)，全栈静态红线与复杂度上限以根 `AGENTS.md` 及 `biome.json` 为准，本文不复述。

## 1. 版本、依赖与封装边界

- **机器强制边界**：以下约束由 [check-workspace-deps.test.mjs](../../scripts/check-workspace-deps.test.mjs) 拦截（随 `pre-commit`、CI 与 `make verify-workspace` 运行）：
  - 版本与禁用依赖：`antd` 与 `@ant-design/icons` 锁定主版本 `6`；禁止 `@ant-design/v5-patch-for-react-19`、`@refinedev/*` 与 `react-hook-form`；`packages/ui` 不得将 `antd`/`@ant-design/*` 放进 `dependencies`。
  - 导入与封装：禁止命名空间全量导入 `antd`/`@ant-design/icons`；业务应用不得绕过 `@pcr/ui` 直接使用 `ConfigProvider`/`StyleProvider`；`@pcr/ui` 的 `ConfigProvider` 须显式传 `locale`。
  - 废弃写法：禁止静态反馈调用（`message.*`/`notification.*`/`Modal.confirm` 等）、`antd@6` 高频废弃 Props、`Button.Group` 与 `size="middle"`。
- **单点封装**：`ConfigProvider`、`<StyleProvider>`、`<App>`、主题 Token、错误边界（`ErrorBoundary`）及跨后台通用业务组件统一封装在 `@pcr/ui`；`packages/ui` 的 `react`、`react-dom` 同步声明为 `peerDependencies`。

## 2. 根上下文、Tailwind v4 `@layer` 与全简体中文红线

- **标准根包装层级**：由 `@pcr/ui` 导出统一根包装，顺序严格固定为：
  ```tsx
  import { StyleProvider } from "@ant-design/cssinjs";
  import { App as AntdApp, ConfigProvider } from "antd";
  import zhCN from "antd/locale/zh_CN";
  import dayjs from "dayjs";
  import "dayjs/locale/zh-cn";

  dayjs.locale("zh-cn");

  <StyleProvider layer>
    <ConfigProvider locale={zhCN} theme={{ /* 语义 Token 与算法 */ }}>
      <AntdApp>{children}</AntdApp>
    </ConfigProvider>
  </StyleProvider>;
  ```
- **Tailwind v4 共存规范**：Tailwind v4 仅用于页面排版、栅格布局与专用可视化（波形、配置差异、音色矩阵）。全局 CSS 顶部必须显式声明层序：
  ```css
  @layer theme, base, antd, components, utilities;
  @import "tailwindcss";
  ```
  启用 `<StyleProvider layer>` 时其内部必须包裹 `<ConfigProvider>` 以同步图标样式；若开启 `theme={{ zeroRuntime: true }}`，必须以 `@import url("antd/dist/antd.css") layer(antd);` 导入。严禁使用 `!important` 暴力覆盖组件样式，严禁在 `@theme inline` 中编写同名自引用 CSS 变量。
- **零英文残留**：除 `ConfigProvider locale={zhCN}` 外，必须同步导入 `dayjs/locale/zh-cn` 并调用 `dayjs.locale("zh-cn")`，避免 `DatePicker` / `RangePicker` 月份与星期回退为英文。
- **全简体中文门禁（三个前端包的唯一定义处）**：
  - 可见文案、`aria-label` / `title` / `placeholder` 与词典值一律经 `@pcr/ui` 的 `useT()` 与 `glossary.zh-CN.ts` 输出简体中文，不含 `[A-Za-z]` 字符，英文缩写映射为中文全名；
  - 变更须通过 `validateLocaleDictionary` 与 `scanTsxSourceForAsciiViolations`（`packages/ui/src/i18n/lint-helpers.ts`）检查。

## 3. `antd@6` 官方 API 规范（禁旧写法）

- **禁止静态反馈方法**：`message.*`、`notification.*`、`Modal.confirm/info/warning/error` 等静态方法在 `antd@6` 已废弃，无法读取 `ConfigProvider` 主题/语言并在开启 `layer` 时导致样式异常。统一通过 `const { message, notification, modal } = App.useApp();` 调用。
- **语义化 DOM 定制**：优先使用 `antd@6` 统一的 `classNames` 与 `styles`（支持对象或按 `info.props` 动态返回的函数）替代已废弃的散装样式属性；不要依赖内部 `.ant-*` 类名穿透样式。
- **高频废弃 API 替换对照**：

| 组件 | 禁止使用的旧 API（已废弃） | 必须使用的 `antd@6` 标准 API |
| --- | --- | --- |
| `Table` / `Descriptions` / `Switch` / `Badge` / `Avatar` | `size="middle"`、`size="default"` | 统一尺寸枚举 `'large' \| 'medium' \| 'small'`（`Descriptions` 原 `default` 为 `large`，其余为 `medium`） |
| `Modal` / `Drawer` / `Tooltip` / `Dropdown` | `destroyOnClose` / `destroyTooltipOnHide` / `destroyPopupOnHide` | `destroyOnHidden` |
| `Modal` / `Drawer` / `Card` / `Tooltip` / `Dropdown` / `Select` | `bodyStyle` / `headerStyle` / `overlayStyle` / `overlayInnerStyle` / `overlayClassName` / `dropdownStyle` / `dropdownClassName` / `popupClassName` | `styles={{ ... }}` 与 `classNames={{ ... }}`（如 `styles.body`、`styles.root`、`styles.container`、`styles.popup.root`） |
| `Select` / `AutoComplete` / `TreeSelect` / `Dropdown` | `dropdownRender` / `onDropdownVisibleChange` / `dropdownMatchSelectWidth` | `popupRender` / `onOpenChange` / `popupMatchSelectWidth` |
| `Input` / `Select` / `DatePicker` / `Card` 等 | `bordered={false}` | `variant="borderless" \| "filled" \| "outlined" \| "underlined"` |
| `Alert` | `message` / `closeText` / `closeIcon` / `onClose` / `afterClose` | `title` 与 `closable={{ closeIcon, onClose, afterClose }}` |
| `Button` / `Button.Group` | `iconPosition`、`Button.Group` | `iconPlacement`、`Space.Compact` |
| `Space` / `Breadcrumb` / `Anchor` | `Space direction="vertical"`、`Breadcrumb.Item`、`Anchor` 子节点 | `Space vertical`、`items` 数据驱动配置 |

## 4. TypeScript 严格模式与核心组件类型实践

- **编译器纪律**：严格遵守 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax` 与 `erasableSyntaxOnly`。纯类型引用一律写 `import type`；禁止 `any`、非空断言 `!` 与内联 Lint 抑制注释。
- **官方工具类型**：提取未直接导出的子组件 Props、属性类型或 Ref 时，使用 `antd` 导出的 `GetProps`、`GetProp`、`GetRef`（如 `type SelectOption = GetProp<SelectProps, "options">[number]`、`type InputRef = GetRef<typeof Input>`），禁止手写冗余接口复制第三方签名。
- **`exactOptionalPropertyTypes` 兼容**：向 `antd` 组件透传可选属性时，不得显式传入 `prop={undefined}`；通过条件展开（`...(value !== undefined ? { value } : {})`）或明确默认值保持严格类型通过。
- **表单与 Zod 契约集成**：
  - 始终为 `Form.useForm<TValues>()` 与 `<Form<TValues>>`、`<Form.Item<TValues>>` 标注来自 `@pcr/contracts` 的强类型；
  - 业务表单校验统一复用 `@pcr/contracts` 的 Zod schema，通过 `@pcr/ui` 提供的轻量 Zod-to-Antd `Rule` 适配器（基于 `safeParse` 返回中文错误文案）绑定到 `Form.Item` 的 `rules`，提交时再次经契约 schema 校验，不另建独立表单状态机；
  - 敏感写操作表单与重验守卫（`ConfirmAction`）不得在 React 渲染函数体中直接调用 `Date.now()`（违反 React 19 渲染纯度），须使用受控时钟或定时器状态。
- **表格（`Table`）规范**：
  - 列定义使用 `TableProps<TRow>["columns"]`（或 `ColumnsType<TRow>`）并配合 `useMemo` 稳定引用；
  - 必须提供稳定唯一 `rowKey`（优先函数 `(row) => row.id`），禁止缺省或用数组下标作 `rowKey`；
  - 宽表格统一配置 `scroll={{ x: "max-content" }}` 并放在 `min-w-0` 容器内防止水平溢出；数值、金额、耗时与配额列启用等宽数字 `tabular-nums`；
  - 双栏布局的栅格列使用 `minmax(0, 1fr)`，防止长内容撑破容器。
- **异步状态与错误兜底**：服务端数据读取与变更由 `callRoute` + TanStack Query 驱动（加载态直接透传至 `Table loading` / `Button loading`），视图层级用 `@pcr/ui` 的 `ErrorBoundary` 包裹防止局部异常导致整页白屏。

## 5. 前端交互测试规范

- **测试运行环境**：`packages/ui`、`apps/admin-web`、`apps/testbench/web` 的 Vitest 统一使用 `environment: "jsdom"` 与 `@testing-library/react`（在统一 setup 中补齐 `window.matchMedia`、`ResizeObserver` 与 `getComputedStyle` 桩），禁止退回 `environment: "node"` + `renderToStaticMarkup` 做纯静态字符串测试。
- **测试包装与断言**：所有涉及 `antd@6` 组件的用例必须通过 `@pcr/ui` 的根包装渲染（包含 `StyleProvider`、`ConfigProvider(zhCN)` 与 `AntdApp`），公共测试 setup 须拦截并拒绝控制台 `[antd:` 弃用警告；优先按用户可感知角色与标签断言交互结果（打开抽屉、`Esc` 关闭、表单校验拦截、禁用态、异步提交反馈与脱敏渲染），并继续通过全简体中文字典与源码扫描门禁。
