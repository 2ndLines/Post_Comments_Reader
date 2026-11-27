# Testbench 分层研发测试台架规约（`apps/testbench`）

## 1. 双环境权限物理分层
* **进程隔离与标签注入**：`apps/testbench/runner` 作为独立开发/预发进程直接库级调用 `@pcr/server/pipeline`，服务端入口强制注入 `workbench_*` 来源标签，确保台架调试与故障注入流量绝不污染生产网关或生产熔断器。
* **本机实验态（`APP_ENV=local`）vs 预发门禁态（`APP_ENV=staging`）**：仅 `local` 模式允许提示词在线对比、进化与草稿厂商探测（定稿须导出落盘至版本化 `config/`）；`staging` 模式强制锁定只读 Git 配置与样本库，拒绝任何未入库提示词或临时密钥覆盖，且同语种原帖与评论正文在任何模式下均保持只读锁定。

## 2. 预算熔断、必败反例与门禁证明签发
* **三级花费硬熔断**：发起真实厂商调用前必须经 `BudgetGuard` 原子预扣并校验单次运行（`*_run_micros`）、单套件（`*_suite_micros`）与单区单日（`*_day_micros`）预算上限，超限立即阻断。
* **防假绿证明签发（`JWS`）**：仅当必选评测套件全部通过**且** `evals/fixtures/must-fail/` 中的必败反例（摘要篡改、注入漏逸、相邻同槽位撞音）达成 `100%` 准确拦截时，方可签发绑定 `gitSha`、`configVersion`、`region` 与 `reportSha256` 的 `Ed25519 JWS` 门禁证明。

## 3. 前端共享组件库复用与布局约束
* **统一消费 `@pcr/ui`**：`apps/testbench/web` 的基础与通用复合组件（含 `Button`、`Badge`、`Card`、`RegionBadge`、`ConfigDiffViewer`、`JsonViewer`、`ResourceTable`、`DetailDrawer` 等）及样式令牌（`@pcr/ui/styles/tokens.css`、`@pcr/ui/styles/base.css`）必须统一从 `packages/ui`（`@pcr/ui`）引入，禁止复制独立样式令牌副本或重复实现同类基础组件；跨管理后台与测试台架的通用组件扩展须优先沉淀回 `packages/ui`（参考 `apps/admin-web/AGENTS.md` 与 `docs/admin_sdd.md`）。
* **布局与环境标识**：顶栏必须常驻不可隐藏的环境标识（`LOCAL` / `STAGING`）、证据模式标识（`REAL` / `MOCK`）与区域标识（`RegionBadge`）；双栏与宽表格容器统一使用 `minmax(0, 1fr)` 与 `min-w-0` 防止水平溢出，数值与耗时列启用等宽对齐 `tabular-nums`。
