---
trigger: glob
globs: "**/tests/**, ios/Tests/**, eval/**, evals/**, scripts/*.test.*"
paths:
  - "**/tests/**"
  - "ios/Tests/**"
  - "eval/**"
  - "evals/**"
  - "scripts/*.test.*"
description: >-
  Full-stack test layering, guardrails G1-G11, anti-flakiness rules, Mutation-Proof
  commit requirements, and test execution environment discipline.
---

# 全栈测试分层、守卫 G1–G11 与稳定性纪律

> 本文件承接根 [AGENTS.md](../../AGENTS.md) 下沉的测试通用细则，各模块 `AGENTS.md` 仅补充本模块差异，不重复本文件。

## 1. 测试分层与命名（守卫 G2、G11）
- **单元/组件测试**：使用替身隔离外部依赖，替身装配测试命名 `*ComponentTests`（严禁命名为 `*IntegrationTests`）。
- **真实依赖测试**：`apps/server/tests/int/*.int.ts` 仅放真实依赖测试（如 Testcontainers Postgres；本地缺 Docker 时跳过并告警，`PCR_REQUIRE_REAL_DB=1` 时直接失败）。
- **真实进程联调与 UI 测试**：真实进程冒烟放 `tests/e2e/`（动态端口）；iOS UI 测试经 `--uitest` 桩服务运行。
- **手工清单**：真机或无法稳定自动化的场景统一登记至 [docs/testing/manual-checklist.md](../../docs/testing/manual-checklist.md)；从自动化中移除用例须同步在此登记。

## 2. 替身契约、路由覆盖与鉴权反例（守卫 G1、G3、G4、G10）
- **双后端契约（G1、G10）**：有内存替身的端口（如 `DbTransactionPort`）新增或修改方法时，须在 `apps/server/tests/int/database-port-contract.int.ts` 同步覆盖双后端断言；存在多个唯一键的表禁止带目标列的 `ON CONFLICT DO NOTHING`。
- **行为测试优先**：读取源码文本做断言仅用于架构禁令，须表达意图而不锁定具体写法，不能替代行为测试。
- **路由与 HMAC 反例（G3、G4）**：
  - 每个已注册路由至少一条 HTTP 层测试；
  - 每个 `hmacRequired` 路由至少一个篡改签名返回 `401` 的必败反例。非生产环境缺少会话 `requestSigningKey` 时服务端会跳过签名校验，仅有正例不足以证明校验生效。

## 3. 破坏证明（`.githooks/commit-msg`）
- 修改高风险防线代码（路径清单由 `.agents/harness/risk-map.json` 定义）时，提交信息必须包含 `Mutation-Proof:`，写明移除哪道防线会导致哪个具体用例失败；确无防线行为变化时写明 `Mutation-Proof: n/a (<具体原因>)`。
- `fix` 类型提交须附 `Harness-Escape:` 说明应由哪项资产拦住该缺陷。

## 4. 稳定性与依赖配置（守卫 G5、G6、G7、G8、G9）
- **异步与竞态（G8、G9）**：
  - 异步订阅类测试先建立监听再触发事件；驱动系统服务（如 StoreKit）的测试套件设置 `.timeLimit`。
  - 出现“单独通过、合跑失败”须定位真实竞态，禁止用整体重试或固定时长 `sleep` 掩盖；接口按设计异步完成时，轮询明确的完成条件并设截止时间。
  - 严禁提交 `.only`、`.skip`、`.todo` 与无理由的 `.disabled`。
- **依赖与 iOS 工程（G5、G6、G7）**：
  - 新增依赖后执行 `pnpm dedupe` 与 typecheck（锁文件中 vitest 只允许一种 peer 变体）；需原生构建脚本的依赖在 `pnpm-workspace.yaml` 的 `allowBuilds` 中显式声明。
  - iOS 单元测试须在 CN 与 Intl 双宿主运行；关闭“警告即错误”仅限守卫白名单内的 target。

## 5. 守卫位置、覆盖率与执行环境
- **守卫入口**：
  - `make guardrails`（`scripts/verify-test-guardrails.mjs`，G1–G11）已接入 pre-commit、`make lint`、`make precheck`、Worktree 快检、每晚任务（`scripts/nightly-local.sh`）与 CI。
  - 棘轮基线 `scripts/guardrails/baseline.json` 只允许缩小，新增缺口须补测试。
  - 服务端导出或路由契约变更时，pre-commit 追加 golden eval。
- **覆盖率与证据**：评审与测试结论严格区分“实测”与“推断”；基于 grep 或文件名的发现仅标为推断，有运行结果或覆盖率（`make coverage-server`、`make coverage-ios`）后方可写成结论。门禁失败先排查是否由本次改动引起。
- **Shell 与构建环境**：
  - zsh 下 `--include=*.ext` 等通配参数须加引号，按空格拆分变量改用 `bash -c`；
  - 预计超过 2 分钟的构建与测试放后台运行；
  - 多个 `xcodebuild` 不得并发共用同一 `DerivedData`；自动化测试使用专用模拟器，不占用用户正在使用的模拟器。
