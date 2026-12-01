# 意图层

## 目的

让代理在动手前准确知道"要达成什么、怎样算达成"。意图错了，后面所有测试都在验证错误的东西。

## 应对的失败

F1 不理解意图。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `intent.prd` | `docs/prd/` 产品需求，"做什么"的依据 | active |
| `intent.adr` | `docs/adr/` 架构决策记录 | active |
| `intent.task-card` | `.agents/specs/task_card.template.json` + `scripts/harness/validate-task-card.mjs`：无人值守任务卡模板与准入预检 | active |
| `intent.unattended-protocol` | `.agents/specs/UNATTENDED_PROTOCOL.md`：无人值守运行协议、歧义分级与需求空白上报规范 | active |
| `intent.definition-of-done` | `.agents/specs/DEFINITION_OF_DONE.md`：全仓通用完成定义（全局底线、按目录叠加的领域底线与任务 AC / 风险分级准出闭环） | active |

## 缺口

- 尚待在实际无人值守流水线任务中积累 `intent.task-card` 与 `intent.unattended-protocol` 的运行效果数据。

## 归属与变更

- PRD 与 ADR 的内容决定归用户（`owner: human`），代理可起草、提议。
- 代理发现上游需求不可行、歧义或缺漏时，提出带依据的反馈，不得在代码、测试或契约中静默改变需求。
