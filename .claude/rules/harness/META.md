---
paths:
  - ".claude/rules/harness/**"
  - ".agents/harness/**"
  - "scripts/verify-harness-inventory*"
---

# Harness 元规范（META）

> 规定"怎样编写和修改 Harness"，适用于本方法论目录和所有 Harness 实例。它同样受自身约束：拥有下面要求的全部章节，由同一个检查脚本验证。递归到此为止，不再设"元元规范"。

## 目的

让任何代理在新增或修改 Harness 资产时，产出的结构一致、可检查、可评估、可退役。

## 应对的失败

- F12 体系自身腐化：资产只增不减、互相重复、无人复审。
- F6 声称做对：Harness 文档写了"应当"，却没有任何机器检查。

## 资产

**R1 登记**：每项 Harness 资产必须登记在 Harness 实例目录的 `inventory.json` 中，必填字段：

| 字段 | 含义 |
|---|---|
| `id` | `<层>.<名称>`，全局唯一；层名见 [model.md](model.md) |
| `layer` | `intent` / `knowledge` / `orchestration` / `boundaries` / `environment` / `verification` / `release` / `learning` / `governance` |
| `type` | `doc` / `rule` / `contract` / `fixture` / `test` / `script` / `gate` / `hook` / `config` / `agent` / `ledger` |
| `paths` | 资产所在路径数组；`status` 为 `missing` 或 `retired` 时可为空 |
| `purpose` | 一句话；文字规则须说明为何无法下沉（R3） |
| `failures` | 应对的失败编号数组（`F1`–`F14`），至少一个 |
| `owner` | `human`（只有人能改）或 `agent`（代理可改，需走 R5） |
| `enforceable` | `true`：由机器强制；`false`：依赖代理自觉 |
| `self_test` | 证明该资产本身有效的测试路径；没有则为 `null` 并登记为待建事项 |
| `evidence` | `verified`：读过全文或运行过；`inferred`：只看过文件名或开头。`missing` 条目填 `verified` 表示已检索确认不存在 |
| `status` | `active` / `missing` / `stale` / `unreconciled` / `retired` |
| `review_after` | `YYYY-MM-DD`，到期必须复审 |
| `assessment` | `effective`（有证据表明有效）/ `costly`（有效或必要，但有可观察的代价）/ `unproven`（无证据，默认）/ `harmful`（有证据表明弊大于利） |
| `assessment_evidence` | 支撑评估的具体证据及来源；没有证据时写明"无效果数据" |

**R1a 登记不等于认可**：只有 `assessment: effective` 的资产可以作为经验推广、借鉴或提议写入方法论。`costly` 进入复审并改进，`harmful` 进入退役流程。"源于真实事故"只证明需要，不证明有效。

**R2 唯一归宿**：新增任何资产前，先在 `inventory.json` 和仓库中检索同类资产。已有就扩展或链接，禁止新建平行文档或平行脚本。

**R3 下沉优先**：同一约束按顺序选择第一个能表达它的形式：契约 → 类型 → fixture + 测试 → 脚本 → 门禁 → 文字规则。

**R4 不复述**：Harness 文档只放资产 `id`、链接、缺口与取舍，不复制规则文件、技能或脚本中已有的规则正文。方法论文档不引用任何具体项目的资产 `id`。

## 缺口

- 检查脚本目前只存在于首个实践项目中，尚未抽取为可复用的独立工具。

## 归属与变更

**R5 变更流程**：
1. `owner: human` 的资产（本目录全部文件、产品红线、受保护区、门禁阈值、只减基线的重写）：代理只能提议，用户批准后修改。
2. `owner: agent` 的资产：修改时同步更新 `inventory.json`，运行检查脚本，退出码为 0 才算完成。
3. 降低任何资产的强度（删除、放宽、`enforceable` 由 `true` 改 `false`）一律按 `owner: human` 处理。

**R6 写法**（面向代理）：
- 每篇 Harness 文档包含五个二级标题：`目的`、`应对的失败`、`资产`、`缺口`、`归属与变更`。
- 用指令句写要求，用表格列资产，每条要求能对应到一个可检查的条件。
- 单篇不超过 200 行；超出说明内容应下沉为脚本或拆分。
- 方法论文档带 `paths` 前置元数据，只在处理 Harness 相关文件时加载。

**R7 退役**：资产不再需要时，把 `status` 改为 `retired` 并写明原因，不删除条目，防止以后被重新加回。
