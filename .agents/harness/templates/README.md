# Harness 工程模板目录

本目录集中存放本仓库 Harness 工程使用的各类结构化模板，涵盖任务卡、任务交接、任务报告及其他受控流程模板。

## 模板清单

| 模板文件 | 编写方 | 消费方 | 说明 |
| :--- | :--- | :--- | :--- |
| [role.template.json](role.template.json) | 人 / 架构维护者 | `scripts/lib/role-resolver.mjs` 与执行 Agent | 角色定义标准结构模板（约束 `.agents/harness/roles/*.base.json` 与任务级动态合成 `role.json`） |
| [task-handoff.template.json](task-handoff.template.json) | 执行 Agent | 下游接棒 Agent | 无人值守任务完成后的高信噪比交接模板（实现方式、复用入口、过渡兼容项与避坑提示）；不含测试日志与风险打分 |
| [task_card.template.json](../../specs/task_card.template.json)（历史位置兼容保留） | 人 / 拆卡技能 | 外置准入校验与调度器 | 结构化任务卡标准模板（由受保护自测直接引用，暂保留原路径避免破坏既有裁判门禁） |

## 扩展约定
- 新增 `task-report` 等模板时直接落在本目录，并在 `.agents/harness/inventory.json` 的 `orchestration.templates` 条目中补充路径登记。
- 面向 Agent 的模板（如 `task-handoff.template.json`）应保持低冗余、短字段结构，避免混入面向人类审阅的冗长构建日志或审批流水。
