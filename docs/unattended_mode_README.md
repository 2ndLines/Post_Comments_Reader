# 无人值守模式使用与运维指南（Unattended Mode README）

## 1. 文档边界与职责声明

* **主管收录范围（In-Scope）**：本仓库无人值守执行体系的架构总览、已落地组件索引、任务卡准备、启动运行、结果审阅、熔断排查与安全操作指引。
* **绝对排他范围（Out-of-Scope）**：
  * 不定义产品需求、业务规则与安全红线明细（权威归口：`AGENTS.md` 与 `docs/prd/`）；
  * 不复述模块风险分级具体路径白名单（权威归口：`.agents/harness/risk-map.json`）；
  * 不复述面向 AI 执行代理的运行时行为细则（权威归口：`.agents/specs/UNATTENDED_PROTOCOL.md`）；
  * 不复述 Harness 元规范与资产登记规则（权威归口：`.claude/rules/harness/META.md` 与 `.agents/harness/inventory.json`）。

---

## 2. 适用范围与核心约束

无人值守模式采用**“确定性外置控制程序调度 + 受控沙箱内模型执行”**架构，确保任务在无人工实时值守时满足以下底线：验证通过才可交付、出错影响不扩散、无进展即刻停机并保留现场。

* **允许入队的任务类型**：
  * **常规维护（`maintenance`）**：具备明确验收命令的缺陷修复、测试补齐、静态告警治理、文档与局部视图维护。
  * **已锁定契约的新功能实现（`locked_feature`）**：需求与跨端接口契约已在人工交互阶段定稿并锁定的实现与自测阶段。未经契约锁定的需求禁止进入无人值守队列。
* **自动化放行边界**：
  * 风险等级不以任务标题或代理自报为准，统一由脚本扫描真实代码差异（`diff`）按**只升不降**原则评定。
  * 仅标准范围的 `LOW` 风险变更在通过全量验证与先红校验后，自动进入串行合并队列并**合入本地 `main` 分支**。
  * `MEDIUM` 与 `CRITICAL` 风险变更停留在独立工作分支，等待人工集中审阅合入。
  * 无人值守模式**严禁执行任何 `git push`**（由前置钩子硬拦截），远端推送始终由人工触发。

---

## 3. 执行控制流与已落地组件

```text
结构化任务卡 (.scratch/tasks/<task_id>.json)
       │
       ▼
[validate-task-card.mjs] ──(准入不合格)──▶ REJECTED_ADMISSION
       │ 通过
       ▼
[unattended-runner.mjs] ──▶ 创建隔离 git worktree + 注入 PCR_UNATTENDED=1
       │
       ▼
[受控执行器循环] ◀── guard-pre-tool.mjs (裁判只读 + 禁 push + Fail-Closed)
   │        │
   │  (上报 NEEDS_HUMAN) ──▶ 保留分支并输出 handoff.json
   ▼
[宿主侧独立执行 acceptance_commands]
   │ 失败 ──▶ [circuit-breaker.mjs] (同错 / 震荡 / 爆炸半径 / 超时)
   │            ├─ 未触发：写 last-failure.json，重置上下文重试
   │            └─ 触发熔断：保留分支并输出 BLOCKED
   │ 通过
   ▼
[merge-queue.mjs] (独占串行锁)
   ├─ verify-worktree-deliverable.mjs (防空交付 / 防越界)
   ├─ score-risk.mjs (基于真实 diff 只升不降打分)
   ├─ verify-red.mjs (隔离 worktree 验证新测试在 base 上必须失败)
   │
   ├─ tier == LOW 且隔离同步复验通过 ──▶ 原子推进本地 main ──▶ DONE
   ├─ tier == MEDIUM / CRITICAL ──────▶ 保留分支待审 ──────▶ READY_FOR_HUMAN_REVIEW
   └─ 冲突 / 验败 / 主工作区脏态 ──────▶ 回滚保主干 ────────▶ BLOCKED / DEFERRED
```

### 核心组件索引

| 组件路径 | 职责说明 | 归口与自测 |
| :--- | :--- | :--- |
| `.agents/specs/UNATTENDED_PROTOCOL.md` | 面向代理的无人值守运行协议、歧义分级与需求空白上报规程 | 规则文档 |
| `.agents/specs/DEFINITION_OF_DONE.md` | 全仓通用完成定义（全局硬底线、领域底线与任务 AC 证据闭环） | 规则文档 |
| `.agents/specs/task_card.template.json` | 结构化任务卡标准模板 | `scripts/harness-batch2.test.mjs` |
| `.agents/harness/templates/task-handoff.template.json` | Harness 工程模板目录与面向下游 Agent 的任务交接模板（由执行 Agent 编写） | `scripts/unattended-cli.test.mjs` |
| `.agents/harness/roles/*.base.json` + `scripts/lib/role-resolver.mjs` | 领域角色最小基座（`architect`/`ios`/`web`/`server`/`verifier`）、受控 `extends` 任务级合成与路径自动路由（联动 `guard-pre-tool.mjs` 单任务实时写拦截） | `scripts/role-resolver.test.mjs` |
| `scripts/unattended.mjs` | 面向日常运维的极简无头入口（支持 `agy`/`claude`/`codex`/`gemini`）与 Task CRUD CLI | `scripts/unattended-cli.test.mjs` |
| `scripts/harness/validate-task-card.mjs` | 任务卡准入预检（校验验收命令、白名单、禁受保护路径与已锁契约） | `scripts/harness-batch2.test.mjs` |
| `.agents/harness/risk-map.json` | 模块风险分级单一事实源与自动合入策略（默认写锁保护） | `scripts/harness-batch2.test.mjs` |
| `scripts/harness/score-risk.mjs` | 基于真实 `diff` 的只升不降风险打分与断言缩减检测 | `scripts/harness-batch2.test.mjs` |
| `scripts/harness/verify-red.mjs` | 在隔离临时 worktree 中验证新增/修改测试在 `base` 上先红、在 `head` 上变绿 | `scripts/harness-batch2.test.mjs` |
| `scripts/harness/circuit-breaker.mjs` | 外置硬熔断控制器（同错、震荡、爆炸半径、超时） | `scripts/harness-batch3.test.mjs` |
| `scripts/harness/merge-queue.mjs` | 低风险串行自动合入本地 `main` 队列（独占锁、隔离复验、失败回滚） | `scripts/harness-batch3.test.mjs` |
| `scripts/harness/unattended-runner.mjs` | 确定性外置状态机调度器与最终状态签发器 | `scripts/harness-batch3.test.mjs` |
| `scripts/harness/unattended-queue.mjs` | 多任务无人值守目录队列调度器（`pending`/`done`/`review`/`blocked` 流转、`depends_on` 防空跑与晨间汇总报告） | `scripts/harness-batch4.test.mjs` |
| `scripts/harness/guard-pre-tool.mjs` | 跨运行时统一前置硬拦截（裁判只读、无人值守禁 `push`、Fail-Closed） | `scripts/check-harness-rules.test.mjs` |
| `scripts/nightly-local.sh` | 夜间本地全量回归（基于 `HEAD` 隔离只读 worktree + 单步超时保护） | `scripts/harness-batch3.test.mjs` |

---

## 4. 符号、环境变量与状态说明

### 4.1 环境变量与可调参数

| 符号 / 参数 | 作用与约束 | 权威归口 / 默认参考值 |
| :--- | :--- | :--- |
| `PCR_UNATTENDED` | 设为 `1` 开启无人值守硬边界（强制拦截全部 `git push`） | `scripts/harness/guard-pre-tool.mjs` |
| `PCR_TASK_ID` / `PCR_TASK_CARD` | 调度器注入给执行器的当前任务编号与任务卡绝对路径 | `scripts/harness/unattended-runner.mjs` |
| `PCR_WORKTREE_DIR` / `PCR_RUN_DIR` | 调度器分配的隔离工作副本目录与运行态产物目录 | `scripts/harness/unattended-runner.mjs` |
| `PCR_AGENT_REPORT_PATH` | 执行器写入的结构化交接路径（参照 `.agents/harness/templates/task-handoff.template.json`，或上报 `NEEDS_HUMAN`） | `scripts/harness/unattended-runner.mjs` |
| `PCR_RESOLVED_SKILLS_PATH` | 包装器在启动执行器前按优先级解析任务卡 `skills` 短名生成的真实 `SKILL.md` 路径清单 | `scripts/lib/unattended-skills.mjs` |
| `PCR_LAST_FAILURE_PATH` | 调度器落盘的上一轮失败日志尾部，供下一轮全新上下文读取 | `scripts/harness/unattended-runner.mjs` |
| `PCR_ATTEMPT_NUM` | 当前执行尝试轮次编号（从 `1` 递增） | `scripts/harness/unattended-runner.mjs` |
| `budgets.max_duration_min` | 单任务运行时间熔断阈值（单位：分钟，任务卡可配） | 默认 `30`（参数接口，可按任务覆写） |
| `budgets.max_same_error_retries` | 同一规范错误签名连续出现熔断上限（任务卡可配） | 默认 `3`（参数接口，可按任务覆写） |
| `budgets.max_oscillation_window` | 短轮次树状态哈希回退震荡检测窗口（任务卡可配） | 默认 `2`（参数接口，可按任务覆写） |
| `budgets.max_non_test_files` | 单任务非测试源码文件修改上限（任务卡可配） | 默认 `15`（参数接口，可按任务覆写） |
| `PCR_NIGHTLY_STEP_TIMEOUT_SEC` | 夜间回归单步骤超时上限（单位：秒） | 默认 `1800`（`scripts/nightly-local.sh`） |

### 4.2 最终交接状态（仅由外部调度器签发）

| 状态码 | 含义 | 分支与主干状态 |
| :--- | :--- | :--- |
| `DONE` | 标准范围 `LOW` 风险任务已通过全部验证、先红校验与合并复验 | 已原子合入本地 `main`，临时分支已清理 |
| `READY_FOR_HUMAN_REVIEW` | `MEDIUM` 或 `CRITICAL` 任务已通过执行验收，等待人工审阅 | 保留在 `unattended/<task_id>`，本地 `main` 未改动 |
| `NEEDS_HUMAN` | 执行期间发现需求空白、规则冲突或需人工决策事项 | 立即中止并保留 `unattended/<task_id>` 现场 |
| `BLOCKED` | 触发熔断、先红失败、交付越界、合并冲突、复验失败或主工作区脏态 | 立即中止并保留现场，本地 `main` 未改动 |
| `REJECTED_ADMISSION` | 任务卡未通过准入预检（未启动执行） | 未创建工作副本与分支 |

---

## 5. 标准操作流程

### 准备并存放任务卡

1. 新任务卡统一存放在已被 `.gitignore` 忽略的本地目录（推荐 `.scratch/tasks/<task_id>.json`），**不要把未提交任务卡放在未被忽略的仓库目录中**，否则本地 `main` 会被判定为脏工作区并触发 `DEFERRED_MAIN_WORKTREE_DIRTY`。
2. 任务卡不需要也不应登记到 `.agents/harness/inventory.json`（该清单仅管理长期复用的 Harness 基础设施资产）。
3. 复制 `.agents/specs/task_card.template.json` 或直接调用项目专属 Skill（`.agents/skills/unattended-tasks/SKILL.md`，触发 `/unattended-tasks`）由交互式 AI 调研目录、基于 `/unattended-spec` 锁定的技术 SPEC 通过 `pnpm task create` 写入 `.scratch/tasks/pending/`：
   * `type`：`maintenance` 或 `locked_feature`（后者必须填写仓库中真实存在的 `locked_contracts`）；
   * `allowed_write_paths`：精确目录或文件白名单，禁止通配符 `*` 或受保护裁判路径；
   * `acceptance_commands`：至少一条可由程序判定退出码的验收命令，禁止包含 `--no-verify`、`--passWithNoTests` 或 `git push`。

### 执行准入预检

```bash
node scripts/harness/validate-task-card.mjs .scratch/tasks/<task_id>.json
```

退出码为 `0` 表示任务卡结构、白名单与验收命令均合法；非 `0` 时按错误码补齐后再运行。

### 启动无人值守外置调度器

```bash
node scripts/harness/unattended-runner.mjs \
  --card .scratch/tasks/<task_id>.json \
  --executor-cmd "<你的代理执行命令>"
```

调度器会自动完成以下动作：
* 创建独立分支 `unattended/<task_id>` 与临时工作副本；
* 注入 `PCR_UNATTENDED=1` 与任务上下文变量后拉起执行器；
* 独立执行验收命令并驱动外置熔断器；
* 通过后调用 `merge-queue.mjs` 执行交付校验、风险打分、`verify-red` 先红校验与串行合入决策；
* 将最终结论落盘至 `.agents/harness/runs/<task_id>/handoff.json`。

### 查看交接报告与人工审阅

查看单任务结构化交接报告：

```bash
cat .agents/harness/runs/<task_id>/handoff.json
```

* **`DONE`**：低风险变更已合入本地 `main`，可在确认后按需统一执行人工 `git push`。
* **`READY_FOR_HUMAN_REVIEW`**：检查独立分支代码差异与验证证据，确认无误后手动合入或清理分支：
  ```bash
  git diff main...unattended/<task_id>
  node scripts/harness/score-risk.mjs --base main --head unattended/<task_id>
  ```
* **`NEEDS_HUMAN` / `BLOCKED`**：读取 `handoff.json` 中的 `blocker` 字段，补齐规格或解阻后重新运行。

### 极简 Make 命令、同族 Skills 与 Task CRUD（推荐入口）

日常操作可通过 `unattended` 族技能（`/unattended-spec` 手动起草技术 SPEC 与切片、`/unattended-tasks` 原子拆卡、`/unattended-next` 单卡预检推进与交接、`/unattended-loop` 队列预演与循环排空），或直接在终端运行 `Makefile` / `pnpm task` 封装命令（底层调用 `scripts/unattended.mjs`），默认使用 Antigravity CLI（`AGENT=agy`、`MODEL=gemini-4-neon-high`、`EFFORT=high`、默认开启严格 skill 白名单 `--disable-slash-commands`，可传 `STRICT_SKILLS=0` 关闭）并在宿主机终端 `stderr` 实时输出工具动作与心跳进度（同时写入 `.agents/harness/runs/<task_id>/live.log`，保持 `stdout` 仅输出最终 JSON；可设 `PCR_NO_PROGRESS=1` 关闭），也可通过 `AGENT=claude|codex|gemini`、`MODEL=...`、`EFFORT=...` 按需切换。`pnpm task create` / `pnpm task update` 会随 `--depends-on` 自动维护 `upstream_handoffs` 并自动关联基线 `skills`（支持通过 `--skills` 追加短名或 `<plugin>/<name>`），任务启动前由包装器将上游 `handoff.json` 精简复制到临时隔离 `worktree` 相同相对路径，并将解析后的 `SKILL.md` 路径清单经 `PCR_RESOLVED_SKILLS_PATH` 传给执行器：

```bash
# 查看队列状态与预演校验
make unattended-status
make unattended-dry-run

# 单次执行 1 张就绪卡（支持指定 AGENT / MODEL / EFFORT / CARD）
make unattended-once
make unattended-once AGENT=agy MODEL=<模型名> EFFORT=high
make unattended-once AGENT=claude MODEL=sonnet
make unattended-once CARD=web-antd6-ui-foundation

# 连续批跑队列中全部就绪卡
make unattended-run MAX_TASKS=20 MAX_MIN=180

# Task CRUD 队列管理（统一入口 pnpm task <子命令>，或 make task ARGS="..."）
pnpm task list                                 # 列出全部桶（可传 --bucket pending|review|blocked|done）
pnpm task show web-antd6-ui-foundation         # 查看任务卡详情与最近一次 handoff
pnpm task create --id <id> --goal "..." --paths "dir1/,dir2/" --cmd "..." --priority 50 --depends-on "" --contracts "" --ac "AC-1:描述;AC-2:描述"
pnpm task update <id> --priority 10 --depends-on "upstream-id"
pnpm task delete <id>                          # 删除任务卡（多桶重名时传 --bucket）
pnpm task merged web-antd6-ui-foundation       # 人工审阅合入分支后移至 done/ 解锁下游并自动安全删除已合入临时分支（git branch -d）
pnpm task requeue <id>                         # 将 blocked/ 任务卡移回 pending/
pnpm task validate                             # 校验 pending/ 中全部任务卡（可传 <id> 单卡校验）
```

### 多任务队列批跑（底层命令）

将待执行任务卡放入 `.scratch/tasks/pending/`（按 `priority` 升序、文件名次序调度；可用 `depends_on` 声明前置任务 ID）：

```bash
# 查看当前队列各目录状态、就绪任务与依赖挂起原因
node scripts/harness/unattended-queue.mjs status

# 预演检查（不启动执行器，仅校验准入与依赖图）
node scripts/harness/unattended-queue.mjs run --dry-run

# 启动串行批跑（自动按 pending -> done / review / blocked 归档并输出晨间报告）
node scripts/harness/unattended-queue.mjs run \
  --executor-cmd "<你的代理执行命令>" \
  --max-tasks 20 \
  --max-total-min 180

# 人工审阅并合入 review 中的分支到 main 后，一键标记完成以解锁下游依赖任务
node scripts/harness/unattended-queue.mjs mark-merged <task_id>

# 修复阻塞原因后，将 blocked 中的任务卡重新放回 pending
node scripts/harness/unattended-queue.mjs requeue <task_id>
```

批跑结束后会在 `.agents/harness/runs/` 生成 `queue-<run_id>.json` 与 `queue-<run_id>.md` 汇总报告。当上游任务为 `MEDIUM`/`CRITICAL` 并停留在 `review/` 待审时，声明了 `depends_on` 的下游任务会自动保持在 `pending/` 挂起不空跑；若上游为 `LOW` 风险并在本轮自动合入本地 `main`，同批次会自动解锁并继续执行下游任务。

### 辅助查询与验证命令

```bash
# 查看全仓模块风险映射清单
node scripts/harness/score-risk.mjs --list-modules

# 单独评估某分支的风险等级与自动合入资格
node scripts/harness/score-risk.mjs --base main --head unattended/<task_id>

# 单独对某分支执行先红校验
node scripts/harness/verify-red.mjs --base main --head unattended/<task_id> --verify-green

# 运行夜间隔离全量回归（基于 HEAD 创建临时 worktree，不污染主工作区）
zsh -l scripts/nightly-local.sh
```

---

## 6. 安全边界与受保护区授权机制

以下裁判资产由 `scripts/harness/guard-pre-tool.mjs` 默认写保护，无人值守代理无法通过写工具或 Shell 命令篡改：
* `contracts/`、`scripts/harness/`、`.githooks/`、`.claude/rules/harness/`
* `scripts/lint-redlines.mjs`、`scripts/verify-test-guardrails.mjs`、`scripts/guardrails/baseline.json`、`scripts/run-worktree-fast-gate.mjs`、`scripts/verify-api-route-alignment.mjs`、`scripts/verify-worktree-deliverable.mjs`、`scripts/claude-code-hook.mjs`、`scripts/referee-unlock-token.mjs`
* `.agents/harness/risk-map.json`、`.agents/hooks.json`、`.claude/settings.json`、`AGENTS.md`、`CLAUDE.md`、`biome.json`、`ios/.swiftlint.yml`

仅当**人工明确决定修改上述受保护基础设施**时，在宿主终端签发短时授权令牌，修改完成后立即回收：

```bash
make unlock-referee TTL_MIN=10
# 完成受保护文件修改与验收后立即回收：
make lock-referee
```

---

## 7. 常见中断原因与排查指引

| 错误码 / 状态 | 触发原因 | 建议处理方式 |
| :--- | :--- | :--- |
| `REJECTED_ADMISSION` | 任务卡缺少验收命令、白名单触碰受保护区、或 `locked_feature` 未绑定有效契约 | 按 `handoff.json` 的 `errors` 修正任务卡并重跑 `validate-task-card.mjs` |
| `CIRCUIT_BREAKER_SAME_ERROR` | 同一规范错误签名连续达到重试上限 | 查看 `handoff.json` 的 `blocker.error_tail` 与分支代码，定位根因或补充上下文 |
| `CIRCUIT_BREAKER_OSCILLATION` | 短轮次内工作副本状态哈希回退至先前版本 | 说明修复陷入来回抵消，切入分支人工拆解子问题 |
| `CIRCUIT_BREAKER_BLAST_RADIUS` | 修改的非测试源码文件数超过任务预算上限 | 拆分任务范围，避免单任务跨过多模块 |
| `CIRCUIT_BREAKER_TIMEOUT` | 执行耗时超过 `budgets.max_duration_min` | 检查是否存在阻塞命令或按任务复杂度调大预算 |
| `NEEDS_HUMAN` | 代理识别到需求空白、规格冲突或安全边界未决 | 读取 `blocker` 中的冲突描述与候选方案，决策后更新规格或任务卡 |
| `BLOCKED_VERIFY_RED` | 新增或修改的测试在 `base` 旧代码上也能通过（恒绿无效测试） | 加强测试断言，确保测试在缺陷代码上必失败、在修复代码上必通过 |
| `BLOCKED_MERGE_CONFLICT` | 待合入分支与最新本地 `main` 存在代码冲突 | 基于最新 `main` 解决冲突并重跑验收 |
| `DEFERRED_MAIN_WORKTREE_DIRTY` | 当前检出的本地 `main` 工作区存在未提交改动，队列拒绝自动改写 | 提交或暂存主工作区改动，或将未提交任务卡移入 `.scratch/` 等忽略目录 |

---

## 8. 当前边界与后续可选扩展

* **已具备能力**：单任务准入预检、多任务目录队列循环调度（含 `depends_on` 前置依赖与环检测、独占锁、全局耗时/数量预算及晨间汇总报告）、隔离执行、多类外置硬熔断、基于真实 `diff` 的分级风险打分、自动化先红校验、标准范围低风险串行本地合入、双宿主 Worktree 快检与隔离夜间回归。
* **后续可选扩展**：接入定时拉起（如 launchd/cron）或飞书/Slack 晨间报告推送通知。
