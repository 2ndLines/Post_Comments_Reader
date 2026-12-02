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
| `governance.inventory-check` | `scripts/verify-harness-inventory.mjs`：检查必填字段、路径、复审到期、F 编号、文档章节与引用。提交时改动涉及 Harness 文件即运行（不查复审期限）；夜间任务运行（含复审期限） | active |
| `governance.gate-telemetry` | `scripts/harness/gate-telemetry.mjs`：门禁、守卫、写保护拦截逐条记录为 JSONL，只含结构字段 | active |
| `governance.module-inventory` | `scripts/verify-module-inventory.mjs`：**产品**模块盘点（非 Harness），列此以免混淆 | active |
| `governance.docs-ssot` | `scripts/verify-docs-ssot.mjs`（`make docs-lint`）：文档 SSOT 骨架、总索引登记、死链与归档防回流、管辖边界与 HLD 篇幅上限、ADR 索引同步 | active |
| `governance.metrics` | 基于下列数据源生成度量报告 | missing |

### 度量

| 类别 | 指标 | 数据源（已采集） |
|---|---|---|
| 产出质量 | 逃逸缺陷数、需求返工次数、红线违规数 | `fix` 提交的 `Harness-Escape:` 说明；门禁遥测中的红线失败 |
| 产出效率 | 任务周期、返工轮次、门禁耗时、每任务人工介入次数 | 门禁遥测中的 `duration_ms` |
| 体系健康 | 资产数量趋势、门禁误报率、不稳定测试数、过期未复审资产数、`evidence: inferred` 条目数 | 写保护拦截记录 + `FRICTION_LOG.md`；`inventory.json` |

日志目录：项目内 `.agents/harness/logs/`（已加入 `.gitignore`，不入库）。

### 复审

`review_after` 到期时，复审者读取该资产的度量与相关摩擦记录，给出结论：保留 / 修改 / 合并 / 退役（[META R7](../../../.claude/rules/harness/META.md)）。

## 缺口

- 数据已开始采集，但还没有把它们汇总成报告的脚本，也没有定期复审代理（`B-GOV-03`）。

## 归属与变更

- `governance.meta` 归用户；其余由代理维护，变更后必须通过 `governance.inventory-check`。
