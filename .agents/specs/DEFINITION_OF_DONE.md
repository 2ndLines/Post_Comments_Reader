# 全仓通用完成定义（Definition of Done, DoD）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.0（2026-12-01） |
| 主管收录范围（In-Scope） | 适用于本仓库所有交互式研发与无人值守任务的**通用工程质量完成门槛**：全局硬底线、按改动目录自动叠加的领域底线、以及风险分级与任务验收标准（AC）的准出闭环规则 |
| 绝对排他范围（Out-of-Scope） | 1. 具体需求的功能设计与业务行为验收条款（归口具体任务级 SPEC 与任务卡 `acceptance_criteria`）；<br>2. 产品红线与禁区明细（归口根 `AGENTS.md` §2）；<br>3. 模块风险路径映射白名单（归口 `.agents/harness/risk-map.json`）；<br>4. 无人值守运行协议与状态机流转细则（归口 `.agents/specs/UNATTENDED_PROTOCOL.md`） |

> 边界原则：通用工程 DoD 跨任务复用，**不复制到每份任务级 SPEC 中**；每份任务级 SPEC 与任务卡仅定义“本次要做什么”以及“证明做对了的具体行为验收标准（AC）”。

---

## 1. 全局硬底线（所有任务无条件必过）

1. **变更范围受控**：仅修改任务声明范围（无人值守模式下严格限于 `allowed_write_paths`）内的文件，无范围外顺手重构，无未授权触碰裁判受保护资产。
2. **静态与红线清零**：所涉模块 `lint` 与 `typecheck` 零报错；`node scripts/lint-redlines.mjs` 与 `node scripts/verify-test-guardrails.mjs`（G1–G11）全部通过。
3. **测试有效且防假绿**：所涉模块自动化测试全部通过；凡新增或修改测试，必须通过 `verify-red.mjs` 先红校验（旧基线必失败、新代码必通过）；严禁残留 `.only`、`.skip`、`.todo` 或空断言。
4. **交接证据可追溯**：工作分支完成本地提交并产出结构化交接报告（包含变更摘要、实际执行命令与退出码、低风险默认假设、以及逐条对应任务卡 `acceptance_criteria` 的 `criteria_evidence`）。
5. **严禁越权推送**：无人值守与常规交付默认仅做本地提交，未经人工明确指令严禁执行 `git push`。

---

## 2. 领域底线（按改动命中的目录自动叠加）

| 命中目录 | 额外必过的完成条件 |
| :--- | :--- |
| **Web 前端与 `@pcr/ui`**（`packages/ui/`、`apps/admin-web/`、`apps/testbench/web/`） | 受影响前端生产 `build` 通过；全简体中文零英文字符校验通过；交互组件变更须具备基于 `jsdom` + `@testing-library/react` 的真实 DOM 交互单测且无 `[antd:` 控制台弃用告警；依赖清单通过 `node --test scripts/check-workspace-deps.test.mjs`（符合 ADR 0014）。 |
| **跨端契约与服务端**（`packages/contracts/`、`apps/server/`、`apps/testbench/runner/`） | `pnpm contracts:check` 零漂移；路由改动通过 `make verify-api-routes`；`hmacRequired` 路由须有篡改签名返回 `401` 的反例（G4）；数据库端口或表结构变更同步覆盖双后端契约测试（G1）。 |
| **iOS 客户端**（`ios/`） | CN 与 Intl 双宿主 Scheme 编译与单元测试均通过（G5）；涉及依赖或构建配置变更时通过 `scripts/verify-ios-cn-binary.sh`（CN 包零 Firebase 符号）；生产代码无新增手写 `ClientTransport` 或 `*Wire` 类型（ADR 0011）。 |
| **依赖与 Harness 基建**（`package.json`、`pnpm-lock.yaml`、`.agents/harness/`、`scripts/`） | 依赖变更后执行 `pnpm dedupe` 并通过 `check-workspace-deps.test.mjs` 与锁文件单一 peer 校验（G7）；Harness 资产变更通过 `node scripts/verify-harness-inventory.mjs`。 |

---

## 3. 任务验收标准（AC）与风险分级准出

1. **任务级 AC 证据闭环**：
   - `locked_feature` 及非琐碎 `maintenance` 任务卡须在 `acceptance_criteria` 中声明具体可证伪的行为条款（每条含唯一 `id` 与可验证 `description`）；
   - 执行代理在交接报告（`agent-report.json`）中须输出 `criteria_evidence`，逐条写明验证该条款的测试文件、用例名与运行结果，供审阅方快速核验。
2. **基于真实 Diff 的风险分级最终状态（由 `score-risk.mjs` 客观判定）**：
   - **`LOW`**：通过全局 DoD、领域 DoD、任务 AC 与先红校验，并在隔离合并 worktree 中对最新本地 `main` 复验通过、原子合入本地 `main` → 签发 **`DONE`**。
   - **`MEDIUM`**：通过上述全部检查后停留在独立分支 `unattended/<task_id>`（`READY_FOR_HUMAN_REVIEW`），经人工审阅合入 `main` 并标记已合入后计为 **`DONE`**。
   - **`CRITICAL`**：除人工审阅合入外，改动高风险防线须附具体 `Mutation-Proof` 及独立对抗审查结论，合入后计为 **`DONE`**。
