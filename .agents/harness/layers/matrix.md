# 能力 × 阶段覆盖矩阵

## 目的

从"研发阶段"维度检查覆盖情况，补充 README 中按失败编号的检查。每格列出资产 id；`—` 表示该阶段不需要；`缺` 表示需要但尚无资产。

## 应对的失败

F12：用两个维度交叉检查，避免只在"实现、验证"阶段堆积资产而遗漏需求和上线后的环节。

## 资产

| 能力 \ 阶段 | 需求 | 实现 | 验证 | 集成 | 发布与运营 |
|---|---|---|---|---|---|
| 意图 | `intent.prd`、`intent.adr` | 缺（`B-INT-01`） | 缺（`B-INT-01`） | — | `release.manual-checklist` |
| 知识 | `knowledge.design-docs` | `knowledge.agents-root`、`knowledge.agents-modules`、`knowledge.skill-worker-tdd-loop` | `knowledge.skill-verifier-audit` | `orchestration.rules` | `release.deployment-spec` |
| 编排 | 缺（`B-INT-02`） | `orchestration.task-manifest`、`orchestration.rules` | `orchestration.worktree-deliverable` | `orchestration.master-todo` | — |
| 边界 | `boundaries.redline-rules` | `boundaries.guard-pre-tool`、`boundaries.swiftlint`、`boundaries.biome` | `boundaries.redline-scanner` | `orchestration.worktree-deliverable` | `release.cn-binary-check` |
| 环境 | — | `environment.make-targets`、`environment.port-isolation` | `environment.ui-test-stubs`、`environment.real-db` | — | 缺（staging，未评估） |
| 验证 | 缺（需求可测性检查） | `verification.contracts`、`verification.precheck` | `verification.test-guardrails`、`verification.anti-false-green`、`verification.ios-tests`、`verification.server-tests`、`verification.eval` | `verification.gate-runner`、`release.pre-commit` | `release.nightly`、`release.manual-checklist` |
| 学习 | 缺 | `learning.mistake-ledger` | `verification.test-guardrails` | `learning.role-mistakes` | 缺（`B-REL-01`） |
| 治理 | — | `governance.meta` | `governance.inventory-check` | — | 缺（`B-GOV-03`） |

## 缺口

覆盖最薄的是**需求**和**发布与运营**两列：质量问题的源头（意图）和终点（真实用户）都缺少资产，投入集中在实现与验证。

## 归属与变更

由代理维护。新增或退役资产时同步更新对应格子。
