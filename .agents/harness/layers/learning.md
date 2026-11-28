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
| `learning.promotion-rule` | 根 `AGENTS.md` §5：同一 `pattern_id` 超过 3 次提升为规则 | active |
| `learning.mistake-to-asset` | 错误第一次出现就把触发输入加入 fixture 或守卫 | missing |
| `learning.friction-log` | 记录"规则本身造成的问题"，与错题本对称 | missing |
| `learning.escape-analysis` | 每个逃逸缺陷回答"应由哪一层哪项资产拦住" | missing |

现状说明：`verification.test-guardrails` 的每条守卫都对应一次真实事故，说明"错误 → 守卫"已在实践，但尚未成文为规则。

## 缺口

- 提升机制是单向的：只有"错误 → 规则"，没有规则复审和退役（由 `layers/governance.md` 承接）。
- `B-LRN-01`、`B-LRN-02`、`B-LRN-03`。

## 归属与变更

- 错题记录与归并由代理执行（Coordinator 汇总）；提升为红线类规则需用户批准。
