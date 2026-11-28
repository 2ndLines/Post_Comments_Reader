# Post&Comments Reader · Harness 实例

| 项 | 内容 |
|---|---|
| 状态 | 草案 v0.2（2026-11-28），未经用户评审 |
| 方法论 | [Harness 工程方法论](../../.claude/rules/harness/README.md)（元规范、模型、原则、流程） |
| 资产清单 | [inventory.json](inventory.json)（单一事实来源；文档只引用其 `id`） |
| 自检 | `node scripts/verify-harness-inventory.mjs` |

## 目的

记录 Harness 工程方法论在本项目上的落地结果：本项目有哪些 Harness 资产、效果如何、缺什么、先补什么。

产品红线和工程约定仍以根 [`AGENTS.md`](../../AGENTS.md) 和各模块 `AGENTS.md` 为准；本实例负责登记、评估、找出缺口，不复述它们。

## 应对的失败

失败编号 F1–F14 的定义见 [方法论 model.md](../../.claude/rules/harness/model.md)。本项目各层的覆盖情况：

| 层 | 文档 | 应对 |
|---|---|---|
| 意图 | [layers/intent.md](layers/intent.md) | F1 |
| 知识 | [layers/knowledge.md](layers/knowledge.md) | F2 |
| 编排 | [layers/orchestration.md](layers/orchestration.md) | F3、F8、F9、F10 |
| 边界 | [layers/boundaries.md](layers/boundaries.md) | F4、F13 |
| 环境 | [layers/environment.md](layers/environment.md) | F7 |
| 验证 | [layers/verification.md](layers/verification.md) | F5、F6 |
| 发布 | [layers/release.md](layers/release.md) | F14 |
| 学习 | [layers/learning.md](layers/learning.md) | F11 |
| 治理 | [layers/governance.md](layers/governance.md) | F12 |

能力 × 阶段覆盖见 [layers/matrix.md](layers/matrix.md)。

## 资产

### 评估概况（2026-11-28）

effective 1 项、costly 4 项、unproven 64 项。本项目现有做法多数尚无效果数据，**不应直接当作经验借鉴**（方法论 META R1a）。

### 本项目特有的做法

- **单一策略来源，每个运行时一个适配器**：写保护和红线策略只在 `scripts/harness/guard-pre-tool.mjs` 定义；Antigravity 经 `.agents/hooks.json`、Claude Code 经 `.claude/settings.json` + `scripts/claude-code-hook.mjs` 接入。结构可行，但策略存在只读命令误报（`boundaries.guard-pre-tool` 评估为 `costly`，见 `B-BND-02`）。
- **只减不增的测试守卫基线**：`scripts/guardrails/baseline.json` 只允许缩小，重写仅限人。
- 方法论文件在 Claude Code 中按 `paths` 自动加载；Antigravity 等其他运行时需经根 `AGENTS.md` 指向（待用户决定）。

### 阅读路由（代理首轮并行读取）

| 任务 | 必读 |
|---|---|
| 任何开发任务 | 根 `AGENTS.md`、所涉模块 `AGENTS.md`、`.agents/mistakes/MISTAKE_LEDGER.md`、`.agents/skills/worker-tdd-loop/SKILL.md` |
| 审查或验收 | 上一行 + `.agents/skills/verifier-audit/SKILL.md` |
| 新增或修改 Harness 资产 | 方法论 `META.md` 与 `process.md`、本文件、对应层文档、`inventory.json` |

## 缺口

- 本实例与 [`docs/arch/ai-dev-playbook.md`](../../docs/arch/ai-dev-playbook.md)（未纳入版本管理）职责重叠，尚未调和（`knowledge.ai-dev-playbook`，`B-GOV-04`）。
- 没有任何入口把代理引到本目录和方法论目录（待用户决定是否在根 `AGENTS.md` §4 加指针）。
- 其余缺口见各层文档与 [BACKLOG.md](BACKLOG.md)。

## 归属与变更

人类负责人只做价值判断：

| 决定 | 机制 |
|---|---|
| 什么坏了承受不起 | 确认高风险清单（`B-ORC-01`） |
| 产品红线与需求空白 | PRD、根 `AGENTS.md` §2 |
| 受保护区改动授权 | `make unlock-referee TTL_MIN=10` / `make lock-referee` |
| `owner: human` 资产的变更 | 方法论 META R5 |
| 推送、发布 | 未经明确指令代理不执行 |

其余变更由代理按方法论 META R5 执行，并以自检脚本验收。
