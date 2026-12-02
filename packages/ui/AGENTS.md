# Web 共享 UI 与主题基础包规约（`packages/ui`，`@pcr/ui`）

> 适用架构决策：D-C（见 [architecture-decisions.md](../../.agents/rules/architecture-decisions.md)）；`antd@6` 官方 API、Tailwind v4 `@layer`、表单/表格类型与交互测试细则见 [typescript-antd6.md](../../.agents/rules/typescript-antd6.md)（本文不复述）；迁移目标规格见 [web-antd6-ui-foundation.md](../../docs/specs/web-antd6-ui-foundation.md)。

## 1. 常用验证命令
- 本包快检：`pnpm --filter @pcr/ui run lint && pnpm --filter @pcr/ui run typecheck && pnpm --filter @pcr/ui run test`
- 依赖位与 `antd@6` 静态边界守卫：`node --test scripts/check-workspace-deps.test.mjs`
- 共享包增量门禁：`node scripts/harness/run-gate.mjs --suite packages`

## 2. 导出入口、过渡现状与依赖位边界
- **对外导出**：仅通过 `src/index.ts`、`./styles/tokens.css` 与 `./styles/base.css` 暴露公开能力；本包是两个后台应用唯一的根上下文包装（`StyleProvider`、`ConfigProvider(zhCN)`、`AntdApp`、`ErrorBoundary`）与共享业务组件落点。
- **迁移过渡态边界**：当前 `package.json` 尚存迁入 `antd@6` 前的旧过渡依赖，严禁继续新增 `radix-ui` 或 `shadcn` 风格基础原语。
- **强制 `peerDependencies` 约束**：`antd` 与 `@ant-design/*` 严禁写入本包 `dependencies`（由 `scripts/check-workspace-deps.test.mjs` 机器拦截），目标态的 `react`/`react-dom` 亦声明于 `peerDependencies`；禁止引入 `@ant-design/v5-patch-for-react-19`、`@refinedev/*` 或 `react-hook-form`。

## 3. 共享业务组件安全与全中文底线
- **`JsonViewer`（`src/components/JsonViewer.tsx`）**：键名级与值级双重脱敏，覆盖面以文件内 `SUBSTRING_SENSITIVE_PATTERNS`、`SEGMENT_SENSITIVE_PATTERNS`、`VALUE_SECRET_PATTERNS` 与 `*_enc` 后缀判断为准，只增不减；同时维持循环引用占位（`CIRCULAR_VALUE`）与 `bigint` 安全序列化。
- **`ConfirmAction`（`src/components/ConfirmAction.tsx`）**：写操作确认组件必须同时校验 `Passkey` 重验有效窗口与最小操作原因长度；严禁在 React 渲染函数体中直接调用 `Date.now()`，保持受控时钟输入以符合 React 19 渲染纯度。
- **`CreditText`（`src/components/CreditText.tsx`）**：毫点与微单位货币格式化及非财务角色掩码统一复用本组件，数值展示启用 `tabular-nums`。
- **全简体中文门禁**：本包 `src/i18n/` 提供 `useT()`、`glossary.zh-CN.ts` 与门禁函数，规则定义见 [typescript-antd6.md](../../.agents/rules/typescript-antd6.md) §2。
