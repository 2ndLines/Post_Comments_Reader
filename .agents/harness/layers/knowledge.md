# 知识层

## 目的

在正确的时机给代理正确的上下文：项目约定、架构决策、领域规则和历史教训。知识层决定代理能做多好的上限，约束和验证只能拦住错误。

## 应对的失败

F2 缺少知识；F10 低效（读取过多无关内容）。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `knowledge.agents-root` | 根 `AGENTS.md`：事实源优先级、红线、命名、编排、测试纪律 | active |
| `knowledge.runtime-entries` | `CLAUDE.md`：仅 `@AGENTS.md` 导入，不定义规则 | active |
| `knowledge.agents-modules` | 各模块 `AGENTS.md`（server、admin-web、testbench、ios、ShareExtension、eval） | active |
| `knowledge.rule-zod-openapi` | `.agents/rules/zod-openapi.md`（`.claude/rules/` 符号链接）：契约编写与跨端消费，按路径加载 | active |
| `knowledge.rule-architecture-decisions` | `.agents/rules/architecture-decisions.md`（`.claude/rules/` 符号链接）：常驻加载的决策索引 D-A–D-K，逐条链接 `docs/adr/0003`–`0014` | active |
| `knowledge.rule-server-architecture` | `.agents/rules/server-architecture.md`（`.claude/rules/` 符号链接）：`apps/server/**` 按路径加载的模块边界与适用决策 | active |
| `knowledge.rule-ios-architecture` | `.agents/rules/ios-architecture.md`（`.claude/rules/` 符号链接）：`ios/` 按路径加载的代码归属、端侧数据归属与适用决策 | active |
| `knowledge.rule-admin-web-architecture` | `.agents/rules/admin-web-architecture.md`（`.claude/rules/` 符号链接）：`apps/admin-web/**` 按路径加载的边界、授权归属与适用决策 | active |
| `knowledge.rule-typescript-antd6` | `.agents/rules/typescript-antd6.md`（`.claude/rules/` 符号链接）：`packages/ui/**`、`apps/admin-web/**`、`apps/testbench/web/**` 按路径加载的 TypeScript + `antd@6` 官方规范与工程实践 | active |
| `knowledge.skill-worker-tdd-loop` | 开发代理的 TDD 与提交前防御清单 | active |
| `knowledge.skill-verifier-audit` | 审查代理的验收与证据标准 | active |
| `knowledge.skills-other` | `.agents/skills/`、`.claude/skills/` 中的其他技能（PRD、设计、动画等） | active |
| `knowledge.skill-create-unattended-task` | `.agents/skills/create-unattended-task/SKILL.md`（`.claude/skills/` 符号链接）：交互式起草任务级 SPEC 并通过 `make task-create` 创建校验通过的无人值守任务卡 | active |
| `knowledge.canonical-spec` | 跨端清洗与指纹算法规格 | active |
| `knowledge.design-docs` | `docs/sdd.md`、`docs/backend_system_design.md`、`docs/arch/0*.md` | active |
| `knowledge.ai-dev-playbook` | `docs/arch/ai-dev-playbook.md`，与本规范重叠，含失效路径 | unreconciled |

阅读路由见 [README](../README.md) 的"阅读路由"。

## 缺口

- `knowledge.ai-dev-playbook` 待用户决定去留（`B-GOV-04`）。
- 本层多数条目只读过开头（`evidence: inferred`），需通读确认后更新（`B-GOV-05`）。

## 归属与变更

- 根 `AGENTS.md` §2 红线归用户；其余条款按 [META R5](../../../.claude/rules/harness/META.md)。
- 新增规则前先检查能否下沉（[META R3](../../../.claude/rules/harness/META.md)）；已由脚本强制的规则，在文档中精简为一行"由某脚本保证"。
