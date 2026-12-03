# 编排层

## 目的

决定谁做、怎么拆分、用什么模型、并行如何隔离，以及卡住时怎么办。

## 应对的失败

F3 能力与任务不匹配；F8 协作冲突；F9 卡住或空转；F10 低效。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `orchestration.task-manifest` | `.agents/harness/roles/*.base.json` + `scripts/lib/role-resolver.mjs` + `.agents/specs/task_manifest.json`：领域角色最小基座、受控 `extends` 任务级合成、路径自动路由与单任务实时写拦截 | active |
| `orchestration.master-todo` | 原 `.agents/todos/MASTER_TODO.md`，2026-12-01 删除 | retired |
| `orchestration.worker-todos` | 原 `.agents/todos/worker_*_TODO.md`，2026-12-01 删除 | retired |
| `orchestration.rules` | `.agents/rules/orchestration.md`（`.claude/rules/` 符号链接）：批量工具调用、worktree 并行、模型分层、风险分级审查 | active |
| `orchestration.worktree-deliverable` | `scripts/verify-worktree-deliverable.mjs`：阻止空交付与越界写入 | active |
| `orchestration.risk-map` | `.agents/harness/risk-map.json` + `scripts/harness/score-risk.mjs`：模块风险分级与基于真实 Diff 的只升不降打分脚本 | active |
| `orchestration.agent-definitions` | Claude Code 子代理定义（`.claude/agents/`），用工具权限实现角色隔离 | missing |
| `orchestration.stop-escalation` | `scripts/harness/circuit-breaker.mjs` + `scripts/harness/unattended-runner.mjs`：外置熔断与无人值守状态机调度器 | active |
| `orchestration.unattended-queue` | `scripts/harness/unattended-queue.mjs`：多任务无人值守目录队列调度器（`pending`/`done`/`review`/`blocked` 流转、`depends_on` 防空跑与环检测、全局预算熔断与晨间汇总报告） | active |
| `orchestration.unattended-cli` | `scripts/unattended.mjs` + `scripts/lib/unattended-progress.mjs` + `scripts/lib/unattended-skills.mjs` + `Makefile`（`unattended-*` / `task-*`）：多代理无头入口、终端实时进度、上游 handoff 同步、按需 skills 解析与任务卡 CRUD 命令封装 | active |
| `orchestration.templates` | `.agents/harness/templates/`（含 `role.template.json`、`task-handoff.template.json`）：Harness 工程模板目录、角色模板与任务交接模板 | active |

注：`/swarm`、`Workspace: "share"`、`flash_lite` 等术语来自 Antigravity 运行时，Claude Code 中的对应方式见 `B-ORC-02`。

## 缺口

- 风险分级目前只是 `AGENTS.md` 中的一句话，没有"模块 → 等级"的映射（`B-ORC-01`）。
- 没有子代理定义，Claude Code 中无法用工具权限隔离测试编写与实现（`B-ORC-02`）。
- 没有成文的停止与升级条件（`B-ORC-03`）。

## 归属与变更

- 高风险模块清单（"什么坏了承受不起"）归用户确认；打分规则与脚本归代理维护。
- 风险等级只能由脚本自动上调；下调视为降低强度，按 [META R5](../../../.claude/rules/harness/META.md) 第 3 条处理。
