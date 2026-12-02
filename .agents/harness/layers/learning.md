# 学习层

## 目的

让每一次错误都强化体系，而不是被重复。

## 应对的失败

F11 重复犯错。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `learning.mistake-ledger` | `.agents/mistakes/MISTAKE_LEDGER.md`：标准化 `pattern_id`、累计次数、提升状态 | active |
| `learning.role-mistakes` | `.agents/mistakes/mistakes_<角色>.md` | active |
| `learning.promotion-rule` | `.agents/rules/orchestration.md`：同一 `pattern_id` 超过 3 次提升为规则或守卫 | active |
| `learning.mistake-to-asset` | 错误第一次出现就把触发输入加入 fixture 或守卫 | missing |
| `learning.friction-log` | `.agents/mistakes/FRICTION_LOG.md`：记录规则或机制本身造成的问题（误报、冲突、代价），与错题本对称 | active |
| `learning.escape-analysis` | `.githooks/commit-msg`：`fix` 提交必须带 `Harness-Escape:` 说明，指出本应拦住缺陷的资产 | active |

现状说明：`verification.test-guardrails` 的每条守卫都对应一次真实事故，说明"错误 → 守卫"已在实践，但尚未成文为规则。

## 缺口

- 提升机制是单向的：只有"错误 → 规则"，没有规则复审和退役（由 `layers/governance.md` 承接）。
- 错误首次出现即沉淀为资产的规则未建（`B-LRN-01`）。
- 摩擦日志和 `Harness-Escape` 说明只负责记录，汇总分析依赖度量报告（`B-GOV-03`）。

## 归属与变更

- 错题记录与归并由代理执行（Coordinator 汇总）；提升为红线类规则需用户批准。
