# Testbench 分层研发测试台架规约（`apps/testbench`）

> 适用架构决策：D-C（见 `.agents/rules/architecture-decisions.md`）；详设见 [docs/lld/testbench.md](../../docs/lld/testbench.md)；`antd@6` 细则见 `.agents/rules/typescript-antd6.md`。

## 1. 常用验证命令

- 增量快检与测试构建：`make verify-affected`（或 `pnpm exec turbo run lint typecheck test build --filter=@pcr/testbench-runner --filter=@pcr/testbench-web`）
- 冒烟门禁与模块全检：`make testbench-gates`、`node scripts/harness/run-gate.mjs --suite testbench`

## 2. 双环境硬隔离、预算熔断与 `JWS` 证明

- **进程隔离与标签注入**：`apps/testbench/runner` 库级导入 `@pcr/server/pipeline` 并强制注入 `workbench_*` 来源标签，流量绝不污染生产网关或生产熔断器；`APP_ENV=production` 启动即拒绝退出。
- **`local` 实验态 vs `staging` 只读门禁态**：仅 `APP_ENV=local` 允许提示词在线对比、进化与草稿探测（定稿导出至 `config/`）；`APP_ENV=staging` 强制锁定只读 Git 配置与样本库，拒绝未入库提示词或草稿密钥；同语种正文在任何模式下保持只读锁定。
- **三级预算硬熔断与防假绿证明**：真实厂商调用前经 `BudgetGuard` 原子预扣并校验 `*_run_micros`、`*_suite_micros` 与 `*_day_micros`；仅当必选套件全绿**且** `evals/fixtures/must-fail/` 必败反例达成 `100%` 拦截时，才签发绑定 `gitSha`、`configVersion`、`region` 与 `reportSha256` 的 `Ed25519 JWS` 门禁证明。

## 3. 台架前端专属规则

> 共享组件见 [packages/ui/AGENTS.md](../../packages/ui/AGENTS.md)；全简体中文门禁与布局防溢出见 [typescript-antd6.md](../../.agents/rules/typescript-antd6.md)。通用扩展优先沉淀回 `packages/ui`。
- **常驻标识**：顶栏常驻不可隐藏的环境标识（本机实验/预发门禁）、证据模式、区域标识（`RegionBadge`）、角色切换器与简体中文语言标识。
- **角色中文名**：台架角色显示为只读、开发、评审、审批（经 `glossary.zh-CN.ts` 映射）。
