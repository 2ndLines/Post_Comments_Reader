# 发布层

## 目的

把通过验证的改动安全地集成、发版，并让真实环境中的问题回流。

## 应对的失败

F8 协作冲突（集成时）；F14 上线后才暴露。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `release.pre-commit` | `.githooks/pre-commit`：测试守卫 → 契约变更时跑评测 → worktree 快检或 `run-gate --suite auto` | active |
| `release.pre-push` | `.githooks/pre-push`：`run-gate --suite all` | active |
| `release.commit-msg` | `.githooks/commit-msg`：高风险守卫代码须带具体 `Mutation-Proof:`；`fix` 提交须带 `Harness-Escape:` | active |
| `release.merge-queue` | `scripts/harness/merge-queue.mjs`：标准范围低风险分支串行同步复验并自动合入本地主干（严禁 `git push`） | active |
| `release.nightly` | `scripts/nightly-local.sh` + `install-nightly-launchd.sh`：隔离只读 worktree + 单步超时保护下执行全量门禁、真实 Postgres、UI 测试 | active |
| `release.manual-checklist` | `docs/testing/manual-checklist.md`：真机与不稳定场景，发版前逐条执行；移出自动化必须在此登记 | active |
| `release.cn-binary-check` | `scripts/verify-ios-cn-binary.sh`：CN 包无 Firebase 符号 | active |
| `release.deployment-spec` | `docs/deployment_and_docker_spec.md`：容器化与生产暴露约束 | active |
| `release.production-feedback` | 线上崩溃与失败率回流到错题本 | missing |

## 缺口

- 线上问题（Crashlytics / MetricKit）没有回流到 `learning.mistake-ledger` 的流程（`B-REL-01`）。
- 项目为纯本地、主干开发，暂不需要按分支分层的测试；若引入 release 分支再评估。

## 归属与变更

- 推送、发布、生产部署由用户决定。
- 测试日志沿用 `release.nightly` 的目录约定，不另建日志目录（[META R2](../../../.claude/rules/harness/META.md)）。
