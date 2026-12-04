# 知识层

## 目的

在正确的时机给代理正确的上下文：项目约定、架构决策、领域规则和历史教训。知识层决定代理能做多好的上限，约束和验证只能拦住错误。

## 应对的失败

F2 缺少知识；F10 低效（读取过多无关内容）。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `knowledge.agents-root` | 根 `AGENTS.md`：精简入口（事实源优先级、绝对禁区、量纲底线、常用验证命令与按需指针） | active |
| `knowledge.runtime-entries` | `CLAUDE.md`：仅 `@AGENTS.md` 导入，不定义规则 | active |
| `knowledge.agents-modules` | 各子模块与重点子目录唯一 `AGENTS.md`（覆盖 `apps/*`、`packages/{contracts,ui}`、`ios/` 及 `ShareExtension`/`AudioEngine`/`Features`、`eval/`，含高频命令与隐性陷阱） | active |
| `knowledge.rule-zod-openapi` | `.agents/rules/zod-openapi.md`（`.claude/rules/` 符号链接）：跨端契约编写与消费，按路径加载 | active |
| `knowledge.rule-agent-docs` | `.agents/rules/agent-docs.md`（`.claude/rules/` 符号链接）：代理指令文件的分层归属、加载接线、单一事实源与写法，按路径加载 | active |
| `knowledge.rule-architecture-decisions` | `.agents/rules/architecture-decisions.md`（`.claude/rules/` 符号链接）：常驻决策索引 D-A–D-K，逐条链接 `docs/adr/0003`–`0014` | active |
| `knowledge.rule-server-architecture` | 已合入 `apps/server/AGENTS.md` 消除双轨重复并退役 | retired |
| `knowledge.rule-ios-architecture` | 已合入 `ios/AGENTS.md` 消除双轨重复并退役 | retired |
| `knowledge.rule-admin-web-architecture` | 已合入 `apps/admin-web/AGENTS.md` 消除双轨重复并退役 | retired |
| `knowledge.rule-typescript-antd6` | `.agents/rules/typescript-antd6.md`（`.claude/rules/` 符号链接）：Web 共享 TypeScript + `antd@6` 规范，按路径加载 | active |
| `knowledge.rule-testing-discipline` | `.agents/rules/testing-discipline.md`（`.claude/rules/` 符号链接）：全栈测试分层、G1–G11 与稳定性纪律，按测试路径加载 | active |
| `knowledge.rule-runtime-deps-and-ci` | `.agents/rules/runtime-deps-and-ci.md`（`.claude/rules/` 符号链接）：运行时、依赖目录与容器/CI 连锁设计原则，按路径加载 | active |
| `knowledge.rule-ts-toolchain-design` | `.agents/rules/ts-toolchain-design.md`（`.claude/rules/` 符号链接）：构建任务图、TS 增量编译、Biome 与打包测试配置设计原则，按路径加载 | active |
| `knowledge.rule-scripts-and-gates-design` | `.agents/rules/scripts-and-gates-design.md`（`.claude/rules/` 符号链接）：命令面板、共享脚本底座、幂等生成与钩子设计原则，按路径加载 | active |
| `knowledge.rule-ios-build-design` | `.agents/rules/ios-build-design.md`（`.claude/rules/` 符号链接）：iOS 工程规格、构建提速与双包隔离设计原则，按路径加载 | active |
| `knowledge.skill-worker-tdd-loop` | 开发代理的 TDD 与提交前防御清单 | active |
| `knowledge.skill-verifier-audit` | 审查代理的验收与证据标准 | active |
| `knowledge.skills-other` | `.agents/skills/`、`.claude/skills/` 中的其他技能（PRD、设计、动画等） | active |
| `knowledge.skill-create-unattended-task` | 已更名为 `unattended-tasks` 并并入 `knowledge.skill-unattended-suite` 退役 | retired |
| `knowledge.skill-unattended-suite` | 无人值守族技能（全族手动触发，`.agents/skills/unattended-{spec,tasks,next,loop}/SKILL.md` 及 `.claude/skills/` 符号链接，附 `evals/` 基准集）：技术 SPEC 与切片、原子拆卡、单卡预检推进与交接、循环预演清空队列 | active |
| `knowledge.canonical-spec` | 跨端清洗与指纹算法规格 | active |
| `knowledge.design-docs` | `docs/README.md`、`docs/hld.md`、`docs/lld/`、`docs/governance/`（由 `make docs-lint` 守卫） | active |
| `knowledge.ai-dev-playbook` | 已迁入只读归档并退役（`B-GOV-04`） | retired |

阅读路由见 [README](../README.md) 的"阅读路由"。

## 缺口

- 本层多数条目只读过开头（`evidence: inferred`），需通读确认后更新（`B-GOV-05`）。

## 归属与变更

- 根 `AGENTS.md` §2 红线归用户；其余条款按 [META R5](../../../.claude/rules/harness/META.md)。
- 新增规则前先检查能否下沉（[META R3](../../../.claude/rules/harness/META.md)）；已由脚本强制的规则，在文档中精简为一行"由某脚本保证"。
