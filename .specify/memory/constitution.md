
# Post&Comments Reader Constitution

## Core Principles

### I. Contract-First & Single Source of Truth (NON-NEGOTIABLE)

所有跨端 API 路由（前缀 `/v3`）、请求/响应 Schema 与实体枚举必须唯一在 `packages/contracts/src/` 中以单一版本 `zod 4` 定义，并通过 `pnpm contracts:gen` 派生 OpenAPI 3.1（`@asteasolutions/zod-to-openapi`）、JSON Schema、fixtures 与 iOS 生成客户端（`swift-openapi-generator` + 官方 `URLSessionTransport`）；`ios/` 与 `apps/admin-web/src/` 严禁手写路径字面量、新增手写 `*Wire` 类型或自写 `ClientTransport`。`contracts/` 目录仅存放运行与门禁配置。文本清洗与 `uint32_be` 长度前缀摘要唯一归口 `packages/canonical-spec/SPEC.md` 与双端黄金向量；待标定运行期参数与费率唯一归口 `config/`。JSON 与数据库列必须使用 `snake_case`，TS 与 Swift 属性必须使用 `camelCase`；时间、容量、偏移、响度、毫点与货币微单位必须带显式量纲后缀（`_ms`、`_sec`、`_min`、`_hours`、`_bytes`、`_lufs`、`_dbtp`、`_mc`、`_micros` 及对应驼峰）；HTTP 错误必须遵循 RFC 9457 `application/problem+json`。

**Rationale**: 以单一代码契约驱动多端生成与校验，消除文档、服务端与客户端之间的语义漂移和手工适配缺陷。

### II. Verbatim Integrity & Product Redlines (NON-NEGOTIABLE)

原帖与评论正文必须保持原文完整，严禁脱敏替换或摘要删减；同语种路径（`SAME_LANG_VERBATIM`）必须由原文本直连，模型严禁输出或改写正文；端云必须校验 `text_sha256` 与 `audio_sha256`，不符即以 `INTEGRITY_HASH_MISMATCH` 终止。内容采集必须仅走端侧安全链路，严禁引入截图上传、OCR（如 `Vision` / `VNRecognizeTextRequest`）或截图缓存目录。正式客户端与管理端线上契约必须仅开放封闭枚举与布尔开关，严禁自由文本提示词；`client` 配置包必须零提示词，提示词调优仅限 `apps/testbench`（`APP_ENV=local`）并导出至 `config/`。严禁构建热榜，推荐卡片仅呈现内容本身，严禁展示计数、热度或排名；界面与台词严禁出现“点赞数、收藏数、浏览量、一楼、二楼、层主”等虚荣指标。

**Rationale**: 守住版权合规、原文保真与克制的产品边界，防止提示词注入与内容篡改风险进入生产链路。

### III. Privacy, Identity Stripping & Dual-Region Isolation (NON-NEGOTIABLE)

第三方站点凭证（如 Cookie）必须仅存于客户端主程序独占 Keychain 且永不出端，服务端不得具备代抓能力；常规日志与审计必须零正文、零原始外链、零明文密钥与 Cookie。`apps/server/src/modules/{editorial,llm-substrate,tts-substrate}/` 必须仅透传一次性随机 `ephemeralTaskId`，严禁出现 `userId` / `user_id`。中国大陆区（`CN-Region`，`com.pcr.app.cn`，编译期物理剔除境外依赖、出声前强制机审与深度合成水印）与海外区（`Global-Region`，`com.pcr.app`，强制 ZDR 与注销 `DEK` 密码学擦除）必须物理隔离，用户 `home_region` 一次绑定不可变。音频缓存必须按 `PUBLIC` / `PRIVATE`（按 `account_scope_hash` 分桶并以每用户独立 `DEK` 加密）物理隔离。生产环境必须默认闭环（Fail-Closed），缺失密钥或误启调试开关直接拒绝启动；生产 `bff` 必须物理零 `/v2/ops/*` 路由，严禁暴露 `apps/testbench` 与 `workbench-web`。

**Rationale**: 将合规与隐私隔离下沉为物理和编译期不变量，避免因单点配置或代码误用导致跨境泄漏或身份关联。

### IV. Secure Transport, Atomic Metering & Unidirectional DAG

服务端路由必须通过 Hono 4 与 `@hono/zod-openapi` 注册，HMAC v3 验签与防重放 Nonce 必须先于 zod 解析执行；端云流式通道必须唯一采用 SSE + 带游标签名续传，严禁引入 WebSocket。统一整数毫点额度池（`*_mc`）计费必须在单事务内行锁幂等核销，保证容错对冲不加价、余额不为负，耗尽时平滑交接离线播放；流式合成留在请求进程内，异步与定时任务采用幂等 BullMQ 队列。单仓依赖必须严格保持单向无环（DAG）：`packages/*` 严禁依赖 `apps/*`；`apps/*` 间除 `apps/testbench` 库级导入 `apps/server` 的 `./pipeline` 外严禁相互依赖。

**Rationale**: 确保鉴权防线前置、计费账务原子一致以及全栈模块边界清晰可独立验证。

### V. Test-First, Real Evidence & Static Quality (NON-NEGOTIABLE)

变更必须遵循 TDD 先红后绿纪律与守卫 `G1–G11` 测试分层：内存替身装配测试必须命名 `*ComponentTests`，真实依赖测试仅放 `*.int.ts`；新增或修改含内存替身的端口方法必须同步双后端契约测试；每个 `hmacRequired` 路由必须至少具备一条篡改签名返回 `401` 的必败反例。严禁提交 `.only`、`.skip`、`.todo` 与无理由 `.disabled`，严禁以固定 `sleep` 或整体重试掩盖竞态；评审与交付结论必须严格区分“实测”与“推断”。生产与测试代码统一强制：单函数认知复杂度 `<= 10`（硬上限 `12`）、零 `any`、零非空断言 `!` / 强制解包、零内联抑制注释、零无说明裸空 `catch {}`。

**Rationale**: 防止假绿测试、不可复现竞态与静默类型逃逸绕过自动化防线。

### VI. Scoped Changes & Read-Only Boundaries

所有实现必须严格聚焦当前规格范围，严禁顺手重构无关代码。`docs/archive/` 永久只读且活跃文档严禁链接；`prototype/ios-app/` 仅作客户端界面排版参照，冲突以 PRD 为准。受保护裁判资产（根 `AGENTS.md`、`.githooks/`、`.claude/rules/harness/`、守卫基线等）默认写锁定，严禁绕过；变更风险路径清单中的防线代码提交时必须附带 `Mutation-Proof:`，缺陷修复必须附带 `Harness-Escape:`；严禁使用 `git commit --no-verify`，未经明确指令严禁执行 `git push`。

**Rationale**: 保证变更可审计、裁判机制不可被执行代理自行弱化，防止范围蔓延引入回归。

## Architecture Stack & Authoritative Pointers

已采纳的技术选型决策索引见 `.agents/rules/architecture-decisions.md`（ADR `D-A` 至 `D-K`，正文归口 `docs/adr/`）；任何规划或实现不得偏离已采纳 ADR，确需偏离时必须停止并上报“决策变更请求”：

- **服务端**：Hono 4 + `@hono/zod-openapi` + `zod 4` + Drizzle ORM + PostgreSQL / Redis / S3 对象存储 / BullMQ；严禁引入 Fastify、Express、Koa、Nest 或 WebSocket。
- **两个 Web 后台（`admin-web` / `testbench`）**：React 19 + Ant Design 6（经 `@pcr/ui` 封装）+ Tailwind CSS v4（仅布局与可视化）+ TanStack Query / Router + `callRoute`；严禁引入 Refine、`react-hook-form`，严禁新增 shadcn / Radix 原语。
- **iOS 客户端**：Swift 6 严格并发 + SwiftUI + iOS 18.0+ + XcodeGen + `swift-openapi-generator` + `AVAudioEngine` + `SQLCipher` + StoreKit 2；单元测试必须覆盖 CN 与 Intl 双宿主，`ios/project.yml` 必须排除各目录 `AGENTS.md` 打包。

本宪章仅承载 `spec-kit` 运行时约束摘要，具体细则按触发场景查阅权威事实源：

| 触发场景 | 权威归口 |
| --- | --- |
| 全局代理规约与各子模块 `AGENTS.md` 入口 | `AGENTS.md` |
| 文档 SSOT 总索引、高层与分端详细设计 | `docs/README.md`、`docs/hld.md`、`docs/lld/*.md` |
| 架构选型与禁用依赖依据 | `.agents/rules/architecture-decisions.md`、`docs/adr/` |
| 跨端契约、`antd@6` 前端规范与测试守卫 `G1–G11` | `.agents/rules/zod-openapi.md`、`.agents/rules/typescript-antd6.md`、`.agents/rules/testing-discipline.md` |

## Verification Workflow & Quality Gates

- **规格门禁**：`/speckit-plan` 必须在 Phase 0 前与 Phase 1 后执行 `Constitution Check`，未获审批的违宪项直接阻断；进入编码实现前，`spec.md` 必须清零 `[NEEDS CLARIFICATION]`，且 `/speckit-analyze` 必须零 `CRITICAL` 与零 `HIGH` 冲突。
- **机器门禁（按改动范围执行）**：
  - 变更契约或路由：`pnpm contracts:gen` 与 `make verify-api-routes`
  - 变更文档或索引：`make docs-lint`
  - 单模块增量快检：`node scripts/harness/run-gate.mjs --suite <模块>`
  - 提交前全仓校验与测试守卫：`make precheck` 与 `make guardrails`

## Governance

本宪章在 `spec-kit` 全链路中具有最高约束力；当 `spec.md`、`plan.md` 或 `tasks.md` 与本宪章冲突时，必须修订前者（`/speckit-analyze` 自动判定为 `CRITICAL`），严禁稀释或静默忽略宪章条款。任何原则的新增、移除或放宽必须通过独立的 `/speckit-constitution` 修订并经项目负责人批准，同步按语义化版本递增（`MAJOR`：移除或非兼容重定义原则；`MINOR`：新增原则或实质扩展门禁；`PATCH`：措辞澄清与非语义修正）。日常分模块研发指引以 `AGENTS.md` 及其按需路由表为准，不在本宪章重复展开下位细则。

**Version**: 1.0.0 | **Ratified**: 2026-12-01 | **Last Amended**: 2026-12-01
