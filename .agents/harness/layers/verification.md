# 验证层

## 目的

证明代码做对了，并防止"做错却声称做对"。

## 应对的失败

F5 做错而不自知；F6 声称做对。

## 资产

### 约束形式选型（新增任何约束前先查）

按顺序选择第一个能表达该约束的形式（[META R3](../../../.claude/rules/harness/META.md)）：

| 顺序 | 问题 | 是 → 写成 |
|---|---|---|
| 1 | 是两个模块或两端共享的数据、接口、枚举吗？ | 契约（`packages/contracts`，再生成代码） |
| 2 | 能表示成"这个输入 → 这个输出"且需复用吗？ | fixture |
| 3 | 是某段代码的行为吗？ | 测试（使用 fixture） |
| 4 | 是对源码或产物的静态检查吗？ | 脚本 |
| 5 | 上述检查需要在特定时机强制、不可跳过吗？ | 接入门禁 |
| 6 | 以上都表达不了，需要判断力？ | 文字规则，写明为何不能下沉 |

### 已登记资产

| id | 说明 | 状态 |
|---|---|---|
| `verification.contracts` | `packages/contracts`、`contracts/`、`pnpm contracts:gen` | active |
| `verification.route-alignment` | `scripts/verify-api-route-alignment.mjs`（`make verify-api-routes`） | active |
| `verification.golden-vectors` | `packages/canonical-spec/vectors/golden-vectors.json` + `tests/vectors.test.ts` | active |
| `verification.contract-fixtures` | `packages/contracts/fixtures/`：服务端生成的示例请求与响应（含滑动窗口 SSE）；`fixtures.test.ts` 校验 schema 与语义，服务端 `contract-fixtures.test.ts` 校验漂移。只覆盖正常与少数错误响应，不替代 `verification.boundary-fixtures` 的边界输入集；iOS 已由 `ConvergedAPIFixtureComponentTests` 接入（CN、Intl 双宿主），Web 尚未接入 | active |
| `verification.test-guardrails` | `scripts/verify-test-guardrails.mjs` G1–G11：测试诚实性、必败用例、禁 skip/focus；基线**只减不增**，`--write-baseline` 仅限人 | active |
| `verification.anti-false-green` | `scripts/harness/verify-anti-false-green.mjs`：服务端覆盖率下限 + 变异与故障注入金丝雀 | active |
| `verification.gate-runner` | `scripts/harness/run-gate.mjs`：`--suite <模块>` 增量、`--suite all` 全量 | active |
| `verification.toolchain-exec` | `scripts/lib/toolchain-exec.mjs`：门禁步骤计时、Git 变更采集与 iOS 构建参数公共底座 | active |
| `verification.precheck` | `scripts/precheck-compile.mjs`（`make precheck`）：静态红线与编译快检 | active |
| `verification.worktree-fast-gate` | `scripts/run-worktree-fast-gate.mjs`：worktree 免模拟器快检 | active |
| `verification.ios-tests` | `ios/Tests/` 单元与组件测试（Swift Testing，CN/Intl 双宿主） | active |
| `verification.ios-ui-tests` | `ios/Tests/UITests/`：XCUITest + `--uitest` 桩服务（见 ADR 0002） | active |
| `verification.server-tests` | `apps/server/tests/{component,int,e2e}` | active |
| `verification.eval` | `eval/`：黑盒评测与必败反例 | active |
| `verification.harness-rules-test` | `scripts/check-harness-rules.test.mjs`：门禁规则自身的测试 | active |
| `verification.verify-red` | `scripts/harness/verify-red.mjs`：隔离临时 worktree 验证新增/修改测试在 base 上必须失败 | active |
| `verification.boundary-fixtures` | TS 与 Swift 共用的边界输入集 | missing |
| `verification.ios-real-backend-smoke` | iOS 不经桩服务连本地真实后端的冒烟测试 | missing |
| `verification.test-plans` | Xcode Test Plan 分层、多语言配置、无障碍审计 | missing |

## 缺口

- "先红"目前靠 `verifier-audit` 中"移除守卫测试必须失败"的人工检查，没有自动化（`B-VER-01`）。
- 边界输入散落在各测试中，代理需临场想到（`B-VER-02`）。
- iOS 到真实后端的链路没有任何自动化测试覆盖（`B-VER-03`）。
- 多数门禁脚本没有登记 `self_test`（`B-VER-05`）。
- 变异金丝雀只覆盖服务端，iOS 高风险模块没有（`B-VER-06`）。

## 归属与变更

- 门禁阈值、覆盖率下限、守卫基线、`eval` 期望值归用户（`owner: human`）。
- 新增测试、fixture、脚本归代理，按 [META R5](../../../.claude/rules/harness/META.md)；删除或放宽任何测试与门禁视为降低强度。
