# Testbench 分层研发测试台架规约（`apps/testbench`）

## 1. 双环境权限物理分层
* **进程隔离与标签注入**：`apps/testbench/runner` 作为独立开发/预发进程直接库级调用 `@pcr/server/pipeline`，服务端入口强制注入 `workbench_*` 来源标签，确保台架调试与故障注入流量绝不污染生产网关或生产熔断器。
* **本机实验态（`APP_ENV=local`）vs 预发门禁态（`APP_ENV=staging`）**：仅 `local` 模式允许提示词在线对比、进化与草稿厂商探测（定稿须导出落盘至版本化 `config/`）；`staging` 模式强制锁定只读 Git 配置与样本库，拒绝任何未入库提示词或临时密钥覆盖，且同语种原帖与评论正文在任何模式下均保持只读锁定。

## 2. 预算熔断、必败反例与门禁证明签发
* **三级花费硬熔断**：发起真实厂商调用前必须经 `BudgetGuard` 原子预扣并校验单次运行（`*_run_micros`）、单套件（`*_suite_micros`）与单区单日（`*_day_micros`）预算上限，超限立即阻断。
* **防假绿证明签发（`JWS`）**：仅当必选评测套件全部通过**且** `evals/fixtures/must-fail/` 中的必败反例（摘要篡改、注入漏逸、相邻同槽位撞音）达成 `100%` 准确拦截时，方可签发绑定 `gitSha`、`configVersion`、`region` 与 `reportSha256` 的 `Ed25519 JWS` 门禁证明。

## 3. 前端共享组件库复用与布局约束
* **统一消费 `@pcr/ui`**：`apps/testbench/web` 的基础与通用复合组件（含 `Button`、`Badge`、`Card`、`RegionBadge`、`ConfigDiffViewer`、`JsonViewer`、`ResourceTable`、`DetailDrawer` 等）及样式入口必须统一从 `packages/ui`（`@pcr/ui`）引入，遵循 `docs/adr/0014-web-ui-antd.md`（D-C：基于 `antd@6` 封装 `<StyleProvider layer>` 与 `<ConfigProvider locale={zhCN}>`，Tailwind v4 仅用于布局与波形/差异等专用可视化）与 `.agents/rules/typescript-antd6.md`，禁止复制独立样式令牌副本、绕过 `@pcr/ui` 直接配置 `ConfigProvider`/`StyleProvider`、引入 Refine / `react-hook-form` 或新增 shadcn / Radix 原语；跨管理后台与测试台架的通用组件扩展须优先沉淀回 `packages/ui`（参考 `apps/admin-web/AGENTS.md` 与 `docs/admin_sdd.md`）。
* **布局与环境标识**：顶栏必须常驻不可隐藏的环境标识（本机实验 / 预发门禁）、证据模式标识（模拟 / 回放 / 真实厂商 / 真机）、区域标识（`RegionBadge`）、角色切换器与语言切换器（仅开放简体中文）；双栏与宽表格容器统一使用 `minmax(0, 1fr)` 与 `min-w-0` 防止水平溢出，数值与耗时列启用等宽对齐 `tabular-nums`。

## 4. 全界面简体中文与零英文缩写红线
* **零英文字符呈现**：`apps/testbench/web/src/**/*.tsx` 中的可见文本节点与 `aria-label`、`title`、`placeholder` 字符串字面量严禁出现任何 `[A-Za-z]` 英文字母或英文缩写，必须统一经 `@pcr/ui` 的 `useT()` 从页面词典与标准术语表（`glossary.zh-CN.ts`）读取；所有语言词典值同样必须满足零 `[A-Za-z]` 约束，并通过 `validateLocaleDictionary` 与 `scanTsxSourceForAsciiViolations` 自动门禁校验。
* **标准术语与角色映射**：接口契约与枚举值仍保持 `snake_case` 与既有协议编码，界面展示层必须按标准中文术语表映射为纯中文标签（如语音识别、字错率、语音合成、大语言模型、首段音频就绪耗时、满刻度响度单位、真峰值分贝、签名门禁证明、美元换算展示、毫点及门禁中文全名；台架角色显示为只读、开发、评审、审批）。
