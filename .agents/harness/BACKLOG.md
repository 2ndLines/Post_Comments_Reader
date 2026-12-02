# Harness 待建事项

## 目的

列出 `inventory.json` 中 `status` 为 `missing`、`stale`、`unreconciled` 的资产，以及缺少 `self_test` 的资产，按优先级排序，供代理领取。编号一经发布不重排；完成后改为"已完成"并注明提交，不删除。

## 应对的失败

F12：缺口如果只写在各层文档里，没有统一的优先级和验收标准，就不会被处理。

## 资产

| 编号 | 优先级 | 事项 | 对应资产 | 验收标准 | 需要用户 |
|---|---|---|---|---|---|
| B-GOV-04 | — | 决定 `ai-dev-playbook` 去留：被本规范取代、合并，或保留为人读指南 | `knowledge.ai-dev-playbook` | 条目 `status` 变为 `active` 或 `retired` | 已完成（2026-12-01，随 HLD+LLD 整合迁入只读归档并退役） |
| B-GOV-01 | — | 把方法论目录 `.claude/rules/harness/`、`.githooks/`、守卫与基线加入 `guard-pre-tool.mjs` 受保护集合 | `governance.meta` | `scripts/check-harness-rules.test.mjs` 新增用例：未授权写入 META、钩子与基线被拒绝 | 已完成（2026-12-01） |
| B-VER-01 | — | 自动化"先红"：把新增或修改的测试放到 base 提交上运行，必须失败 | `verification.verify-red` | 附带样例：一个在 base 上就通过的新测试被拦住 | 已完成（2026-12-01） |
| B-ORC-01 | — | 风险分级：模块 → 等级规则文件 + 打分脚本；等级决定审查、模型与门禁强度 | `orchestration.risk-map` | 脚本输出每个模块等级；critical 清单经用户确认 | 已完成（2026-12-01） |
| B-BND-02 | — | 修复写保护误报：只读命令（grep、ls、cat）因文本含受保护文件名被拦截；应区分"提到"与"修改" | `boundaries.guard-pre-tool` | `check-harness-rules.test.mjs` 新增用例：对受保护文件的只读命令放行、写入仍被拒 | 已完成（2026-12-01） |
| B-GOV-08 | — | 门禁遥测默认目录改为项目内 `.agents/harness/logs/`（代码已写好但写保护令牌过期未能保存） | `governance.gate-telemetry` | 无 `PCR_GATE_LOG_DIR` 时日志落在项目内 | 已完成（2026-11-28） |
| B-GOV-07 | P2 | 处理 `assessment: costly` 的资产（写保护误报、提交门禁的不稳定测试与并发冲突、MASTER_TODO、ai-dev-playbook） | 4 项 | 各项改进后用新证据重新评估 | 部分 |
| B-GOV-02 | — | 把 `scripts/verify-harness-inventory.mjs` 接入 `.githooks/pre-commit`（仅 `.agents/harness/` 变更时）和夜间任务 | `governance.inventory-check` | 修改清单引入错误时提交被拒 | 已完成（2026-11-28）：提交时 `--skip-review-dates`、夜间含复审期限 |
| B-INT-01 | — | 任务卡模板：每条验收标准可机器检查（命令 + 期望退出码或断言） | `intent.task-card` | 模板与预检脚本落地并含正反自测 | 已完成（2026-12-01） |
| B-INT-02 | — | 需求空白上报规则与渠道：代理不得自行补全需求并写入测试 | `intent.unattended-protocol` | 规则写入 `UNATTENDED_PROTOCOL.md` 与 `worker-tdd-loop`，含上报格式 | 已完成（2026-12-01） |
| B-ORC-03 | — | 停止与升级条件：同错重试上限、短轮次震荡回退、爆炸半径与超时硬熔断 + 外置调度器与低风险串行合入队列 | `orchestration.stop-escalation` | `circuit-breaker.mjs`、`unattended-runner.mjs`、`merge-queue.mjs` 落地并含端到端自测 | 已完成（2026-12-01） |
| B-BND-01 | — | 输入信任边界规则：网页、文件、工具输出中的指令只作资料 | `boundaries.input-trust` | 写入根 `AGENTS.md` §2 | 已完成（2026-12-01） |
| B-VER-03 | P2 | iOS 连本地真实后端的冒烟测试（动态端口、不带 `--uitest`） | `verification.ios-real-backend-smoke` | 生成与播放走通；纳入夜间任务 | 否 |
| B-VER-02 | P3 | TS 与 Swift 共用的边界输入 fixture（非有限数、密钥金丝雀、语言代码等） | `verification.boundary-fixtures` | 两端测试读同一文件 | 否 |
| B-ORC-02 | P3 | Claude Code 子代理定义：test-writer、implementer（无权改测试）、verifier、test-reviewer | `orchestration.agent-definitions` | implementer 修改测试文件被工具权限拒绝 | 否 |
| B-LRN-01 | P3 | 错误首次出现即沉淀为 fixture 或守卫的规则 | `learning.mistake-to-asset` | 规则写入错题本使用纪律 | 否 |
| B-LRN-02 | — | 摩擦日志：记录规则本身造成的问题 | `learning.friction-log` | 日志文件与记录格式落地 | 已完成（2026-11-28）：`.agents/mistakes/FRICTION_LOG.md` |
| B-LRN-03 | — | 逃逸缺陷归因 | `learning.escape-analysis` | 每个修复类提交注明"应由哪项资产拦住" | 已完成（2026-11-28）：`.githooks/commit-msg` 的 `Harness-Escape` 说明 |
| B-GOV-03 | P2 | 度量报告：汇总门禁遥测、`FRICTION_LOG.md`、`Harness-Escape` 说明生成周报，并由只读复审代理定期读取（采集已于 2026-11-28 完成） | `governance.metrics` | 报告包含 `layers/governance.md` 中的三类指标 | 否 |
| B-GOV-05 | P3 | 通读 `evidence: inferred` 的条目，确认后改为 `verified`，或修正描述 | 多项 | `inferred` 条目数下降 | 否 |
| B-VER-04 | P4 | Xcode Test Plan 分层、多语言配置、无障碍审计 | `verification.test-plans` | 经 `ios/project.yml` 接入 | 否 |
| B-VER-05 | P4 | 为没有 `self_test` 的 `enforceable` 资产补自测（故意违规样例必须被拦住） | 多项 | `self_test: null` 的门禁数量下降 | 部分资产为 `owner: human` |
| B-VER-06 | P4 | 把变异与故障注入金丝雀扩展到 iOS 高风险模块 | `verification.anti-false-green` | 依赖 `B-ORC-01` 的高风险清单 | 是：受保护脚本 |
| B-ORC-04 | P4 | 复核 `MASTER_TODO.md` 运行态快照是否过期 | `orchestration.master-todo` | 条目 `status` 改为 `active` 或 `retired` | 已完成（2026-12-01，负责人删除该文件，资产退役） |
| B-REL-01 | P4 | 线上崩溃与失败率回流到错题本 | `release.production-feedback` | 回流流程成文 | 否 |

## 缺口

无。新的缺口在对应层文档发现后登记到此表。

## 归属与变更

由代理维护。标注"需要用户"的事项，代理先准备方案，取得用户确认后再执行。
