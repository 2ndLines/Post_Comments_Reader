---
trigger: glob
globs: .agents/**, .claude/**, .githooks/**, .specify/**, scripts/harness/**, scripts/precheck-compile.mjs, scripts/run-worktree-fast-gate.mjs, scripts/verify-worktree-deliverable.mjs
paths:
  - ".agents/**"
  - ".claude/**"
  - ".githooks/**"
  - ".specify/**"
  - "scripts/harness/**"
  - "scripts/precheck-compile.mjs"
  - "scripts/run-worktree-fast-gate.mjs"
  - "scripts/verify-worktree-deliverable.mjs"
description: >-
  Multi-agent orchestration, worktree isolation, model tiering, referee write-lock,
  port isolation, and mistake-ledger promotion rules for Post&Comments Reader.
---

# 编排、工作副本隔离、模型分层与错题晋升规约

> 本文件承接根 [AGENTS.md](../../AGENTS.md) 下沉的编排与协作细则；仅在并行任务拆解、子代理派发、Worktree 集成、错题复盘或提交流程决策时按需加载。

## 1. 并行执行与任务聚焦
- **批量并行工具调用**：在同一轮次内一次性并行发起全部独立的文件读取、检索与无重叠文件修改；禁止逐个文件分多轮串行读取，禁止无新改动重复运行已通过的测试。
- **任务聚焦与歧义分级**：
  - 严格限定在当前任务声明的目录与目标内修改，禁止范围外的顺手重构。
  - 低风险可逆的实现细节：选择最简且与既有代码一致的方案，并显式记录假设。
  - 核心规格缺失、需求冲突或安全/计费/契约未决项：立即停止并上报阻塞，严禁猜测。

## 2. Worktree 隔离、端口隔离与裁判写锁
- **独立工作副本（Worktree）**：
  - 公共契约锁定后，目录互不重叠的子任务通过 `Workspace: "share"` 在独立工作副本并行开发并直接 `git commit`；`.githooks/pre-commit` 会自动路由至免模拟器快检 `scripts/run-worktree-fast-gate.mjs`。
  - 主代理合入前须运行 `node scripts/verify-worktree-deliverable.mjs`。
- **端口隔离**：自测严禁占用常驻端口（`8787`、`8788`、`8791`、`5178`、`5179`），一律使用内存实例（`app.request()`）或动态临时端口（`127.0.0.1:0`，`finally` 销毁）。
- **受保护裁判资产只读锁**：
  - `contracts/`、`scripts/harness/`、`.githooks/`、`.claude/rules/harness/`、`AGENTS.md`、门禁脚本、测试基线与 Lint 配置默认只读锁定，由 `scripts/harness/guard-pre-tool.mjs` 拦截。
  - 确需修改须由用户在宿主终端执行 `make unlock-referee TTL_MIN=10` 授权，完成后立即执行 `make lock-referee` 回收。
  - 无人值守模式（`PCR_UNATTENDED=1`）硬禁止一切 `git push`。

## 3. 分层门禁与风险模型路由
- **编译前置快检 vs 提交门禁**：
  - 主分支合入多模块改动或跨文件重构后，先运行 `make precheck`（`node scripts/precheck-compile.mjs`），一次性清空全部静态红线、TypeScript 与 Swift 编译错误；
  - 再执行单次 `git commit` 触发完整门禁，禁止把提交钩子当作编译试错循环。
- **增量快检 vs 阶段总检**：子代理开发与审查期间仅执行本模块增量校验（`node scripts/harness/run-gate.mjs --suite <模块>`）；全量跨端回归（`--suite all`）收敛在阶段收尾合入节点集中执行。
- **风险分级审查**：脚手架、文档同步与纯静态配置由确定性脚本门禁直接准出；涉及计费账本、认证授权、密码学擦除与并发流控状态机的任务执行独立对抗审查（单任务返工上限 `1` 轮）。
- **分层模型路由**：
  - `flash_lite`（`/swarm` 对应 `Hydrogen`）：仅限零写入只读盘点或单文件纯机械替换，禁止指派新建多文件、跨组件状态接线或编写测试套件任务；
  - `flash`：独立单模块视图与常规单测增补；
  - `inherit`：并发流控、安全密码学与跨模块深度耦合集成。

## 4. 错题归档与晋升纪律
- 开工前读取 `.agents/mistakes/MISTAKE_LEDGER.md` 及 `.agents/skills/worker-tdd-loop/SKILL.md` 的前置防御清单。
- 发生返工须归档 `pattern_id`；同一 `pattern_id` 累计超过 `3` 次即晋升写入规则文件或下沉为自动化守卫（遵循 `.claude/rules/harness/META.md` R3）。
