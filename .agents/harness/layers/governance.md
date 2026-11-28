# 治理层

## 目的

保持 Harness 本身正确：登记所有资产、检查一致性、度量效果、定期复审、及时退役。

## 应对的失败

F12 体系自身腐化；F6（Harness 文档只写"应当"而无检查）。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `governance.meta` | [META.md](../../../.claude/rules/harness/META.md)：Harness 元规范，约束自身 | active |
| `governance.methodology` | [方法论](../../../.claude/rules/harness/README.md)：模型、候选原则、流程（项目无关） | active |
| `governance.harness-docs` | 本目录的 README、各层文档、BACKLOG | active |
| `governance.inventory` | [inventory.json](../inventory.json)：资产单一事实来源 | active |
| `governance.inventory-check` | `scripts/verify-harness-inventory.mjs`：检查必填字段、路径存在、复审到期、F 编号、文档章节、文档引用的 id | active |
| `governance.module-inventory` | `scripts/verify-module-inventory.mjs`：**产品**模块盘点（非 Harness），列此以免混淆 | active |
| `governance.metrics` | Harness 度量的采集与报告 | missing |

### 度量（定义，采集方式待建）

| 类别 | 指标 |
|---|---|
| 产出质量 | 逃逸缺陷数、需求返工次数、红线违规数 |
| 产出效率 | 任务周期、返工轮次、门禁耗时、每任务人工介入次数 |
| 体系健康 | 资产数量趋势、门禁误报率、不稳定测试数、过期未复审资产数、`evidence: inferred` 条目数 |

### 复审

`review_after` 到期时，复审者读取该资产的度量与相关摩擦记录，给出结论：保留 / 修改 / 合并 / 退役（[META R7](../../../.claude/rules/harness/META.md)）。

## 缺口

- `governance.inventory-check` 未接入任何门禁或夜间任务，目前需手动运行（`B-GOV-02`）。
- 度量没有采集机制（`B-GOV-03`）。

## 归属与变更

- `governance.meta` 归用户；其余由代理维护，变更后必须通过 `governance.inventory-check`。
