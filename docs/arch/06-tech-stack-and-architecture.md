# Post&Comments Reader 架构设计 · 06 技术选型与整体架构（TypeScript 全栈 + iOS）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v0.6 草案（2026-11-29；v0.2：D-A、D-B 已决定；v0.3：D-C 已决定；v0.4：D-D、D-F、D-G、D-H、D-I 已决定，新增并决定 D-K；v0.5：D-E 已决定；v0.6：D-J 已决定，全部待决策项已决定；v0.7：§5.1 记录 00–05、playbook 与两份时点分析的同步结果及剩余偏差；v0.8：对齐 02 §3.1/§4.2、00 §3.1、03 §6–§7、01 §8.2 与现行代码，登记仍未对齐项；v0.9：早期任务（jobs）模型改写为现行流式会话，登记改写中发现的未实施项；v1.0：D-K 已实施；v1.1：D-G 与 OpenAPI 合规门禁已实施；v1.2：共享示例数据已实施；v1.3：D-J 删除与红线改查迁移已实施；v1.4：D-J 全部实施，阶段 0 完成；v1.5：阶段 2 iOS 首批接入生成客户端） |
| 状态 | **草案；§5 待决策项已全部由负责人决定（2026-11-29）**。“已决定”不等于“已实施”：实施进度见 §7，与 00–05 的同步状态见 §5.1 |
| 读者 | 负责人；参与开发的工程师与 AI 编码代理 |
| 本文范围 | 全栈技术选型现状、契约体系、各端分层、选型冲突与待决策项、演进路线 |
| 不在本文范围 | 业务需求（见 PRD）、单个模块的详细设计（见 [01](01-ios-client.md)–[04](04-testbench.md)）、依赖登记（见 [05](05-toolchain-and-resources.md)） |

## 0. 本文定位与依据

本文把三类信息放在一起，供负责人对照决策：

1. **代码现状**：仓库已实现的技术栈。核对基准为 `main` 分支提交 `d36be16`（2026-11-28），核对方法见 §8。
2. **架构文档设计**：[00](00-overview.md)–[05](05-toolchain-and-resources.md)、[完整技术架构.md](完整技术架构.md)、[技术选型分析报告.md](技术选型分析报告.md)（v1.1，2026-11-26，尚未提交到仓库）。
3. **2026-11-28 至 11-29 评审会话的结论与建议**：其中部分已以规则或门禁形式落地（标为"已落地"），其余为建议（标为"建议"）。

本文**不替代** 00–05，也不改写它们；两者冲突的地方统一列入 §5，由负责人逐项决定。决定后，再同步回对应的文档。

**信息状态标记**：

| 标记 | 含义 |
| --- | --- |
| 现状 | 代码中已实现，经过命令核对 |
| 已落地 | 已经写入规则文件、守卫或门禁，由机器强制执行 |
| 建议 | 评审中提出，尚未实施，也未经负责人确认 |
| 待决策 | 现状与架构文档冲突，或有多种可行方案，需要负责人选择 |

## 1. 整体架构

### 1.1 系统组成（现状）

```
                         packages/contracts（zod 契约，唯一事实源）
                                │  pnpm contracts:gen
          ┌─────────────────────┼───────────────────────────────┐
          ▼                     ▼                               ▼
  generated/converged-v3   TS 直接 import                 ios/SharedKit/Protocols/
  .openapi.json            （服务端、两个 Web 端）           Generated*.swift

  ┌──────────── iOS（CN / Intl 两个安装包，共享源码）───────────┐
  │ SwiftUI + @Observable · AudioEngine · IngestKit · ShareExt │──HTTPS / SSE──▶ bff（每区一套）
  └────────────────────────────────────────────────────────────┘
  admin-web（React SPA）  ───────────────────────────────────────────▶ admin-api（每区一套，零信任网关之后）
  testbench-web（React SPA）──────────────────────────────────────────▶ testbench-runner（仅 local / staging）

  bff / admin-api / testbench-runner 共用 apps/server 代码（@pcr/server），按角色分进程部署
  数据：PostgreSQL（Drizzle）· Redis（ioredis）· S3 兼容对象存储（公私双域，PRIVATE 按用户 DEK 加密）
  外部：LLM / TTS 供应商（自研多供应商网关，带熔断与主备对冲）
```

### 1.2 核心架构原则

| 原则 | 含义 | 状态 |
| --- | --- | --- |
| 契约优先 | 接口的方法、路径、请求和响应格式只在 `packages/contracts` 定义一次，各端从它推导或生成 | 现状（路由）+ 建议（各端全面接入，见 §2） |
| 按角色拆分部署 | 生产环境只有 `bff` 和 `admin-api`；调试和评测能力只存在于 `testbench-runner`，它在 `APP_ENV=production` 下拒绝启动 | 现状 |
| 身份剥离 | 编排、LLM、TTS 基座只接触 `ephemeralTaskId`，不出现 `userId` | 已落地（红线扫描 + 守卫） |
| 公私双域存储 | 缓存域取最严值；PRIVATE 产物按 `accountScopeHash` 隔离，用每用户 DEK 加密 | 现状 |
| 跨端规范算法单一实现 | 文本清洗与单元摘要只用 `canonical-spec` V2，两端共用黄金向量；iOS 生产路径也必须经过黄金向量测试 | 已落地（2026-11-28 修复摘要不一致之后） |
| 少写代码 | 能生成或推导的不手写；只在能删除大量手写代码时引入成熟库 | 建议（本次评审形成的取舍原则） |

## 2. 契约体系

### 2.1 事实源与各端接入方式

| 环节 | 现状 | 建议 |
| --- | --- | --- |
| 事实源 | `packages/contracts/src/*.ts` 的 zod schema 与路由注册表（客户端 25 个、管理端 28 个、测试台架 89 个路由；每个路由声明方法、路径、鉴权、`hmacRequired`、请求和响应 schema） | 保持 |
| OpenAPI 导出 | 自写转换器 `zod-to-openapi.ts`（190 行）生成 OpenAPI 3.1（132 个路径、145 个操作）。**36 个带路径参数的操作没有声明 `parameters`，不符合规范** | **已实施（D-G、D-K，2026-11-29）**：生成器改用 `@asteasolutions/zod-to-openapi`；36 个操作补齐路径参数，文档通过 OpenAPI 3.1 校验（此前 36 个错误）；每个操作带 `x-pcr-hmac-required`。查询参数仍未建模（注册表中没有查询参数定义） |
| 服务端 | 路径取自注册表，但方法、schema 与路由的对应在每个处理函数里手写；请求体手动 `safeParse` | **已决定（D-H）**：使用 `@hono/zod-openapi`（1.x）由契约驱动注册路由并自动校验 |
| Web 端 | admin-web 用注册表路径 + 手动选择 schema（772 行客户端）；**testbench-web 未依赖 `@pcr/contracts`，有 70 处手写路径字面量，响应不做校验** | 通用 `callRoute`：从注册表读方法、路径和 schema，类型自动推导（§4.3） |
| iOS | 只用生成的路由常量和枚举；生成的 11 个 Swift 类型里只用了 1 个；请求和响应依赖 33 个手写 `*Wire` 结构体 | **已决定（D-I）**：OpenAPI → Apple `swift-openapi-generator`，从 3 个接口的首批接入开始 |
| 语义一致 | 格式由 schema 约束；摘要算法、字段之间的关系、事件顺序等语义无法由 schema 表达 | 共享示例数据 `packages/contracts/fixtures/`：由服务端代码生成、经 schema 校验，两端测试共用 |

### 2.2 `contracts/` 目录（单仓收敛之前的多格式契约）

已按 D-J 决定处理方式（实施需要签发授权 `make unlock-referee`，因为 `contracts/` 与 `scripts/lint-redlines.mjs` 都是受保护路径）：

| 文件 | 格式 | 现状 | 决定（D-J） |
| --- | --- | --- | --- |
| `runtime_params.default.json` + `.schema.json` | JSON / JSON Schema | **在用**（服务端、iOS、eval） | 保留（运行配置，不是接口契约） |
| `slo_gates_config.json` | JSON | eval 与守卫在用 | 保留（门禁配置） |
| `domain_enums.schema.json`、`canonical_unit.schema.json`、`golden_eval_suite.schema.json` | JSON Schema / JSON | eval 与守卫在用，部分与 zod 定义重叠 | **改为由 zod 生成**：缺少 zod 定义的先补上，`pnpm contracts:gen` 用 zod 4 的 JSON Schema 导出生成，并纳入 `contracts:check` 漂移检查。**已实施（2026-11-29）**：由 `packages/contracts/src/json-schema.ts` 生成；定义名改为 zod 原名（`DirectorMode`→`PlaybackStyle`，`Tier1/Tier2LanguageCode`→`TargetLanguageCode`，`SubscriptionTier`→`TierCode`；旧文件中 zod 没有的 `LanguageTier`、`ar-SA` 随之去掉，`EarconCue` 补齐为 7 个值）；`eval/run_eval.mjs` 经负责人同意改读新定义名；15 个黄金用例与 49 个单元经 Ajv 2020-12 严格模式校验通过 |
| `bff_streams_v2.openapi.yaml` | OpenAPI YAML | 文件头已标为废弃 | **删除**，同时删除 `lint-redlines` 中只为它存在的检查 |
| `admin/admin_api_v1.openapi.yaml` | OpenAPI YAML | **自称"Authoritative"，但代码使用 `admin.ts` 的 zod 定义**，两份管理端契约并存 | **删除**：`admin.ts` 是唯一来源，生成的 `converged-v3.openapi.json` 已包含 26 个 `/v3/admin` 路径 |
| `internal_orchestrator.proto` | Protobuf | 使用方（Python 编排服务）已删除 | **删除**，同时删除对应的结构检查（身份剥离红线仍由源码扫描与守卫执行） |
| `encrypted_db_schema.sql`、`admin/admin_db_schema.sql` | SQL | 与 `apps/server/drizzle/*.sql` 迁移文件重复维护；**禁止 Cookie 列、禁止截图/OCR 表的 SQL 红线检查的是这两份副本，而不是真正执行的迁移** | **删除**，并把 SQL 红线改为检查 `apps/server/drizzle/*.sql` 与 `schema.ts` |
| `inbox_envelope.schema.json`、`admin/admin_enums.schema.json`、`admin/sanitized_log_export.schema.json` | JSON Schema | 只被结构检查引用 | **改为由 zod 生成**：收件箱信封、日志导出目前没有 zod 定义，需要先补上（信封格式同时约束 iOS 分享扩展与主程序）。**已实施（2026-11-29）**：收件箱信封新增 zod 定义 `src/inbox.ts`（与 `InboxEnvelopeCrypto.swift` 的 `SealedInboxEnvelope` 字段一致）后生成；`admin_enums` 改由 `admin.ts` 的枚举生成（旧文件的角色 `DEVOPS`/`PM` 等已过时）；`sanitized_log_export` 经负责人决定**删除**——没有任何实现，`service_name` 仍列着已移除的双栈服务，待日志导出功能实现时再在 zod 中定义 |

## 3. 技术选型总表

"现状"列经过命令核对（§8）；"架构文档"列摘自 00–05 与两份选型文档；冲突项见 §5。

### 3.1 服务端（`apps/server`，三种进程角色共用）

| 层 | 现状 | 架构文档设计 | 状态 |
| --- | --- | --- | --- |
| 运行时 | Node.js，`engines >=22`，镜像 `node:22-slim`；以 `--experimental-transform-types` 直接运行 TS | Node.js 26 LTS | **已决定：Node 26 LTS**（D-E），尚未实施 |
| Web 框架 | Hono 4.13（`@hono/node-server`） | Fastify 5 + zod 类型提供器 | **已决定：保持 Hono**（D-A） |
| 校验 | zod 4.6（D-K 已实施），处理函数里手动 `safeParse` | zod（Fastify 类型提供器） | **已决定：升级 zod 4（D-K）+ `@hono/zod-openapi`（D-H）** |
| 客户端流式通道 | SSE（`POST /v3/streams/orchestrate`），按窗口续拉，含 `controllerEpoch` / `demandRevision` | WebSocket 任务通道 | **已决定：保持 SSE**（D-B） |
| 接口前缀 | `/v3` | `/v1` | **已决定：保持 `/v3`**（D-F） |
| ORM / 数据库 | Drizzle + `pg`；PostgreSQL 16 | Drizzle；PostgreSQL 18 | **已决定：PostgreSQL 18（以两区托管服务支持为前提）**（D-E），尚未实施 |
| 缓存与限流 | Redis 7（ioredis）：nonce 防重放、限流、single-flight | Redis 7 协议（Tair / Valkey） | 一致 |
| 对象存储 | S3 兼容（`@aws-sdk/client-s3`）；本地用 MinIO | 国内 OSS / 海外 R2；本地 SeaweedFS | **已决定：本地替身改为 SeaweedFS**（D-E），生产仍为 OSS / R2，尚未实施 |
| 异步任务队列 | 无 | BullMQ | **已决定：引入 BullMQ**（D-D），随第一个异步场景落地 |
| LLM / TTS 接入 | 自研多供应商适配器（anthropic、gemini、openai-compatible）+ 熔断 + TTS 主备对冲；未引入第三方 AI SDK | 自建网关，底层用 Vercel AI SDK provider | 现状可用；是否引入 SDK 不在本文讨论 |
| 签名与鉴权 | 每会话 HMAC v3（方法、路径、区域、时间戳、nonce、原始请求体）；管理端 Passkey 重验 | 一致 | 一致 |

### 3.2 Web 前端（`apps/admin-web`、`apps/testbench/web`）

| 层 | 现状 | 架构文档设计 | 建议 / 状态 |
| --- | --- | --- | --- |
| 框架与构建 | React 19 + Vite 6 | React 19 + Vite | 一致，保持 |
| 组件库 | Tailwind 4 + Radix / shadcn，统一封装在 `@pcr/ui`；表格用 TanStack Table | Refine + Ant Design 5 + ECharts | **已决定：保持 shadcn + `@pcr/ui`**（D-C） |
| 接口调用 | 手写（见 §2.1） | Refine dataProvider | 建议：`callRoute` |
| 服务端数据状态 | 手写 `useEffect` + `useState`；没有任何 `AbortController` | TanStack Query | 建议：TanStack Query（与架构文档一致） |
| 路由 | `useState` + `switch` 切换页面，没有 URL | Refine 路由 | 建议：TanStack Router（查询参数用 zod 校验） |
| 表单 | 手写校验 | Refine + Ant Design Form | 建议：react-hook-form + 契约 schema |
| 测试 | Vitest | Vitest + Playwright | 建议：共享示例数据驱动组件测试；每个后台补一条 Playwright 冒烟路径 |

### 3.3 iOS（`ios/`）

| 层 | 现状 | 状态 |
| --- | --- | --- |
| 语言与基线 | Swift 6（严格并发）、SwiftUI、部署目标 iOS 18；XcodeGen（`project.yml`） | 现状 |
| 安装包 | CN（`com.pcr.app.cn`，MetricKit，不含 Firebase 符号）与 Intl（`com.pcr.app`，Firebase Crashlytics 13.2）；两者共享源码、模块名一致 | 现状 |
| 界面状态 | MVVM：`@MainActor @Observable` 模型；视图用 `@State` / `let` / `@Bindable`；视图之外用 `ObservationLoop` 观察变化 | **已落地**（SwiftLint 规则 `no_legacy_observable_object`，ios/AGENTS.md §2） |
| 组合根 | `AppServiceContainer` 按环境装配（生产、`--uitest` 桩、模拟器 Keychain 降级） | 现状 |
| 网络层 | 手写 `*Wire` + `URLSession` 传输层 + SPKI 证书锁定 + 手写 SSE 帧解析器（约 3700 行） | **已决定（D-I）**：Apple `swift-openapi-generator` |
| 音频 | `AVAudioEngine` 渲染后端、加密音频缓存、本地朗读（`AVSpeechSynthesizer`）与 Apple Translation 离线兜底 | 现状 |
| 内购 | StoreKit 2；购买使用 `purchase(confirmIn:)` | **已落地**（SwiftLint 规则 `no_sceneless_storekit_purchase`） |
| 测试 | Swift Testing；CN 与 Intl 双宿主；XCUITest 使用 `--uitest` 桩服务 | **已落地**（守卫 G5、G6、G9） |

### 3.4 工程与质量工具

| 类别 | 现状 |
| --- | --- |
| Monorepo | pnpm 12 workspaces（`packages/*`、`apps/*`、`apps/testbench/*`） |
| 静态检查 | Biome（TS）、SwiftLint 严格模式 + swift-format（Swift）、`scripts/lint-redlines.mjs`（架构红线） |
| 测试 | Vitest；Testcontainers Postgres（`tests/int/*.int.ts`）；真实进程冒烟（`tests/e2e/`）；Swift Testing / XCUITest；`eval/` 黑盒评测 |
| 守卫与门禁 | `scripts/verify-test-guardrails.mjs`（G1–G11）、pre-commit / commit-msg 钩子、`run-gate.mjs --suite`、本地每晚任务（launchd）、CI |
| 代理运行时约束 | `.claude/settings.json` 通过 `scripts/claude-code-hook.mjs` 接入 `scripts/harness/guard-pre-tool.mjs` |

## 4. 各端架构要点

### 4.1 服务端：一套代码，三种进程角色

| 进程 | 暴露的接口 | 关键约束 |
| --- | --- | --- |
| `bff` | 客户端 `/v3/*` 路由 | 不注册任何 `/v2/ops/*`；生产环境 fail-closed（缺少签名密钥、混入调试开关时拒绝启动）；镜像运行阶段的 `NODE_ENV=production` 由红线检查保证 |
| `admin-api` | 管理端路由 | 列级受限的数据库角色 `admin_limited`；敏感写操作需要 Passkey 重验并填写原因 |
| `testbench-runner` | 测试台架路由（89 个） | 只允许 `local` / `staging`；流量打 `workbench_*` 来源标签，不计入生产熔断；`BudgetGuard` 三级预算；Ed25519 门禁证明 |

数据访问通过 `ServerDatabasePort` 抽象。内存实现和 Postgres 实现由双后端契约测试保证行为一致（50 个方法全部覆盖，已落地：守卫 G1、G10）。

### 4.2 iOS：分层与依赖方向

```
View（SwiftUI）
  │ 只持有 ViewModel
ViewModel（@MainActor @Observable）  ── 依赖 Features 层的小协议（PostPlaybackStarting、QuotaReserving…）
  │
App/AppShell/Services（BFF 适配器）    App/AudioEngine（PlaybackEngine actor、SSE、混音）
  │
SharedKit（领域模型、协议、加密存储、CanonicalSpecV2）    IngestKit / ShareExtensionCore（抓取、清洗、SSRF 防护）
```

若 D-I 选用 Apple 生成器，`AppShell/Services` 中手写的请求和解码部分改为生成代码，并保留以下胶水代码：传输层（证书锁定）、中间件（鉴权与刷新、HMAC v3 签名、区域头）、错误映射、SSE 事件到引擎的映射、生成类型到领域模型的转换与摘要校验。

### 4.3 Web：建议的分层

```
页面组件
  │ 只调用 hooks，不直接 fetch
TanStack Query（routeQuery / routeMutation：缓存、失效、取消、轮询）
  │
callRoute（packages/contracts，约 50 行）：方法、路径、请求和响应 schema 都取自注册表；返回类型由 responseSchema 推导
  │
注册表：CLIENT / ADMIN / TESTBENCH_ROUTE_BY_ID
```

全栈都是 TypeScript，Web 端不需要代码生成，也**不为单个接口手写请求函数**；只在一处配置请求上下文（base URL、鉴权头、区域头、环境标识）和错误映射。

## 5. 待决策项

每一项列出决定、依据，以及实施时必须验证或处理的事项。全部 11 项（D-A 至 D-K）已于 2026-11-29 由负责人决定。

| 编号 | 议题 | 方案 | 取舍要点 | 决定前需要的材料 |
| --- | --- | --- | --- | --- |
| D-A | 后端 Web 框架 | **已决定（2026-11-29，负责人）：保持 Hono** | 依据：迁移需要重写 148 处路由注册、约 20 个源文件（服务端 5 个、runner 15 个）以及 15 个基于 `app.request()` 的测试文件；PRD 的容量目标（100 → 2000 QPS，§10）两种框架都能满足，瓶颈在 LLM / TTS 供应商；没有只有 Fastify 才能满足的需求。Hono 基于 Web 标准的 Request / Response，自带内存测试，可以直接接入 `@hono/zod-openapi`（D-H）。**重新评估的条件**：出现必须依赖 Fastify 插件生态才能解决的需求 | — |
| D-B | 客户端流式通道 | **已决定（2026-11-29，负责人）：保持 SSE** | 依据：PRD 中与流相关的要求（首段延迟、10 秒预加载、中途额度耗尽软着陆、断流可用性 ≥ 99.9%）都是服务端到客户端的方向，没有要求客户端在一次流的过程中上行发消息。客户端的续传、跳转、改偏好都通过新的签名请求完成（`resume_cursor`、`controllerEpoch` / `demandRevision`，过期请求返回 409），复用 HMAC、Bearer 鉴权与 SPKI 锁定；移动网络切换时重连就是重发一个带游标的请求。现有实现有 11 个流窗口测试，iOS 端已接入。**重新评估的条件**：出现需要在流内低延迟上行指令的功能（例如实时语音交互），或需要在一条连接上复用多个任务 | — |
| D-C | 管理后台和测试台架的 UI 体系 | **已决定（2026-11-29，负责人）：保持 Tailwind + shadcn（`@pcr/ui`）** | 依据：管理后台已实现 12 个视图（约 3300 行 TSX，覆盖 `03` 规划路由的大部分），测试台架已实现 24 个页面（约 10900 行 TSX，含波形、配置差异等专用可视化）；`@pcr/ui` 13 个共享组件与“全简体中文、零英文字符”规则（`validateLocaleDictionary`、`scanTsxSourceForAsciiViolations`，5 个测试文件）都基于现有体系。Refine 的 dataProvider 与 `callRoute` + TanStack Query 职责重叠；迁移需要重写 36 个视图和页面并重新验证界面规则。缺口由 TanStack Query、TanStack Router、react-hook-form（契约 schema 驱动）补齐。**重新评估的条件**：后台新增页面以大量标准 CRUD 为主、且现有组件明显拖慢交付 | — |
| D-D | 异步任务队列 | **已决定（2026-11-29，负责人）：引入 BullMQ** | 用于架构文档规划的重生成、删除、审计导出等异步场景；热路径（流式合成）仍在进程内处理。BullMQ 6.x 要求 `ioredis >=5`，项目满足（2026-11-29 核对 npm 元数据）。**实施时须验证**：国内 Tair 与海外 ElastiCache Valkey 对 BullMQ 命令集的兼容性（`ai-dev-playbook.md` P10-SRV-01）；随第一个异步场景引入，不提前空置 | — |
| D-E | 基础版本 | **已决定（2026-11-29，负责人）：Node 26 LTS；PostgreSQL 18（前提是阿里云 RDS 与 AWS RDS 均已提供，否则取两区都支持的最高版本）；本地对象存储改为 SeaweedFS** | Node：nodejs.org 发布索引显示 26.x（Lithium）已是 LTS（2026-11-29 最新 26.13.1），支持期最长。PG：`postgres:18-alpine` 镜像已存在；本地、Testcontainers 与 CI 跟随最终确定的版本。SeaweedFS：服务端只用基础 S3 操作（读写、删除、预签名），只影响本地开发和测试。**实施时须验证**：Node 26 下 `--experimental-transform-types` 与全量门禁；两区 RDS 对 PG 18 的支持；SeaweedFS 跑通对象存储相关测试；“MinIO 社区版停止发布镜像”这一说法本文未独立核实 | — |
| D-F | 客户端接口前缀 | **已决定（2026-11-29，负责人）：保持 `/v3`** | `/v3` 已贯穿契约、iOS 生成代码与测试；架构文档中的 `/v1` 需同步修改（§5.1） | — |
| D-G | zod → OpenAPI 转换 | **已决定（2026-11-29，负责人）：换成成熟库 `@asteasolutions/zod-to-openapi`（9.x）** | 去掉 190 行自研转换器，路径参数缺失这类不合规问题随之消失。9.x 要求 `zod ^4`，因此以 D-K（升级 zod 4）为前提；`@hono/zod-openapi` 1.x 内部也基于它，两者的 schema 元数据写法一致。**实施时须验证**：逐项对比新旧导出结果，尤其是 SSE 事件的可辨识联合。**已实施（2026-11-29）**：逐项结构对比结果为 145 个操作与 `operationId`、127 个组件名、请求与响应引用均不变；预期内差异为 36 个操作新增路径参数、6 个操作 `x-pcr-hmac-required: true`、12 处单值 `const` 改为单值 `enum`、SSE 事件联合新增 `discriminator.mapping`、1 处冗余 `additionalProperties: true` 消失。库把可空引用输出为 `allOf: [$ref, {type: [T, null]}]`（会拒绝 `null`），生成器把这一形态改写为 `anyOf: [$ref, {type: null}]`，遇到其他带 `null` 的 `allOf` 直接报错 | — |
| D-H | 服务端路由注册 | **已决定（2026-11-29，负责人）：`@hono/zod-openapi`（1.x）** | 路由定义（`createRoute`）仍放在 `packages/contracts`，三个进程用 `app.openapi(route, handler)` 注册，自动校验参数与请求体。1.x 要求 `zod ^4`、`hono >=4.10.0`（项目为 4.13.22），以 D-K 为前提。**实施时须处理**：HMAC v3 签名中间件必须在 zod 解析之前读取原始请求体；SSE 接口（`/v3/streams/orchestrate`）的响应需手动处理；142 个路由按进程、按业务域分批迁移 | — |
| D-I | iOS 网络层 | **已决定（2026-11-29，负责人）：Apple `swift-openapi-generator`** | 首批接入 3 个接口（feed、canonical、account/me），质量门槛：Swift 6 严格并发与警告即错误下编译通过、CN 包二进制隔离门禁通过、胶水代码不超过约 200 行；不达标时先修正契约导出或胶水代码，不回退到手写。引入 3 个 SPM 包（generator、runtime、urlsession）**实施前需负责人确认下载** | —。**首批已实施（2026-11-29）**：4 个接口（另加 `account_post_canonical`，避免同一取帖函数一半手写一半生成）；只引入 generator 1.14.4 与 runtime 1.13.4（`exactVersion`），另声明已是传递依赖的 swift-http-types 1.8.0，未引入 urlsession（传输层复用现有 `StreamingHttpTransport`）。质量门槛：Swift 6 严格并发与警告即错误下 CN / Intl 编译通过；CN 二进制隔离通过（`ConvergedAPI.framework` 无 Firebase 符号）；胶水代码 188 行（不含注释与空行）。为生成器所做的契约导出修正：去掉 `additionalProperties: false`（避免新增字段导致旧版 App 解码失败）；可空引用改为非必填的普通引用（生成器会跳过 `{type: null}`，连同整个属性）；4 个旧版服务端可能缺失的字段在 iOS 副本中改为非必填（与迁移前的容错行为一致）。负责人选择构建插件方式，命令行构建须带 `-skipPackagePluginValidation`，Xcode 中需一次性“信任并启用”插件 |
| D-J | `contracts/` 遗留文件 | **已决定（2026-11-29，负责人）** | 废弃的 v2 OpenAPI、proto、自称权威的管理端 YAML、两份 SQL 副本：删除；SQL 红线改为检查真正的 Drizzle 迁移；6 份 JSON Schema 改为由 zod 生成并纳入漂移检查；运行配置保留。逐文件处理见 §2.2。**实施需要签发授权**（`contracts/`、`scripts/lint-redlines.mjs` 为受保护路径） | — |
| D-K | zod 版本 | **已决定（2026-11-29，负责人）：升级到 zod 4** | 由 D-G、D-H 引出：两个库的当前大版本都要求 `zod ^4`（支持 zod 3 的最后版本分别是 `@asteasolutions/zod-to-openapi` 7.3.4、`@hono/zod-openapi` 0.19.10，均已停止演进）。影响范围：全仓库 40 处 `from "zod"`，以及契约包中读取 zod 内部结构的代码（`zod-to-openapi.ts` 11 处，随 D-G 移除；`swift-emitter.ts` 4 处，随 D-I 逐步退役）。放在阶段 0 最先执行。**已实施（2026-11-29）**：4 个包升级到 `zod ^4.6.7`，锁文件只剩一个版本；两个转换器改读 zod 4 的检查定义，生成的 OpenAPI 与 Swift 产物逐字节不变；以枚举为键的两处记录改为 `z.partialRecord`，保持原有的部分键语义 | — |

### 5.1 已决定事项的同步状态

2026-11-29 已把 D-A、D-B、D-C、D-F、D-G、D-H、D-I、D-K 同步到下列文档。替代的写法是：保留原章节编号，把被取代的设计改为一段说明，写明现行机制并链接到真实源码（`packages/contracts/src/routes.ts`、`streams.ts`、`apps/server/src/entry/bff.ts`）；"已决定、未实施"的依赖都如实标注。凡与本文冲突之处，仍以本文 §5 为准。

| 文档 | 版本 | 已同步内容 | 状态 |
| --- | --- | --- | --- |
| [00-overview.md](00-overview.md) | v1.2 | 契约目录中的 `streams.ts` 与 OpenAPI 产物路径；§3.1 原 WebSocket 消息改为 SSE 事件说明；`packages/ui` 基线 | 已同步 |
| [01-ios-client.md](01-ios-client.md) | v1.3 | `Networking` 职责；§8.1 去掉 `wsURL`；§8.3 `JobStreamClient` 改为 SSE | 已同步 |
| [02-backend.md](02-backend.md) | v1.2 | 技术基线；目录结构；§4.1 改为 Hono 中间件说明；§4.3 改为 SSE 通道；依赖表 | 已同步（§4.2 见下表） |
| [03-admin-console.md](03-admin-console.md) | v1.2 | 技术基线；目录；§3 技术栈；§4.1 主题；组件说明；§6 前端装配；§12 要点 | 已同步（§7 见下表） |
| [04-testbench.md](04-testbench.md) | v1.2 | runner 与 web 技术基线；目录注释；UI 规则 | 已同步 |
| [05-toolchain-and-resources.md](05-toolchain-and-resources.md) | v1.1 | 版本表、后端与管理端依赖登记、阶段依赖、Renovate 分组 | 已同步 |
| [ai-dev-playbook.md](ai-dev-playbook.md) | v1.1 | P1-CTR-02、P1-CTR-03、P2-SRV-01、P3-SRV-02 的交付物；§7.8、§8.3 UI 规则（任务编号不变） | 已同步 |
| [完整技术架构.md](完整技术架构.md)、[技术选型分析报告.md](技术选型分析报告.md) | — | 时点分析：文首加同步说明，选型汇总表就地标注；正文不改写 | 按历史记录处理 |

**不属于 D-A 至 D-K 的偏差：已对齐部分**（2026-11-29，内容由源码导出，未凭记忆编写）

| 位置 | 原描述 | 对齐后 | 依据 |
| --- | --- | --- | --- |
| 02 §4.2 | `/jobs*`、`/auth/*`、`/me` 早期接口表 | 现行 `/v3` 客户端 25 条、webhook 1 条、探针 2 条；`streams_orchestrate` 的已核实检查（402 额度预检、摘要不符与合规拦截以 `stream_error` 结束） | `routes.ts`；`bff.ts`、`pipeline.ts` |
| 02 §3.1 | `bff` 8080、`admin-api` 8081 | `bff` 8787（`PCR_BFF_PORT`，容器同）、`admin-api` 8791（`PCR_ADMIN_PORT`）；注明 `orchestrator`、`audio-worker` 是目标拆分，现行只有两个服务端入口 | `Dockerfile`、`admin-api.ts` |
| 00 §3.1 | `api/*.ts` 拆分的契约目录；小写枚举值 | 现行 10 个源文件；17 个基础枚举由 `common.ts` 导出 | `packages/contracts/src` |
| 03 §6.3–§7.2 | `/admin/<resource>` CRUD、`/admin/me/permissions`、`support` / `publisher` 角色 | 28 条 `/v3/admin` 路由及其角色、重新认证、原因、双人复核、仅 cn 约束；角色只有 `viewer`、`ops`、`compliance`、`owner` | `ADMIN_API_ROUTES`、`permissions.ts` |
| 01 §8.2 | 面向 `POST /jobs` 的 Attest、幂等中间件 | 现行手写请求链（Bearer、`X-Region-Code`、HMAC v3 头、404/405 映射）与 D-I 目标中间件 | `RequestHmacSigner.swift`、`ios/AGENTS.md` |
| 00 §1、§4；01 §6、§8.3、§8.4、§13；02 §2、§5–§7、§9.2、§11–§15、§18、§19；03 §4.2、§7.3、§9；04 §3、§12；playbook P3-SRV-01、P4-IOS-04 | 早期"任务（jobs）"模型：`jobs` / `job_units` 表、`POST /jobs`、`job:{id}:events`、`jobs:dispatch`、`JobStreamClient` | 现行流式会话：`POST /v3/streams/orchestrate` → `preflightStreamWindow`（会话 CAS + 额度预检）→ `planForStream`（流水线至 `tts_sanitize`）→ `streamWindow` 逐句合成与核销；`stream_sessions` 以 `ephemeral_task_id` 为键；iOS `SseStreamingOrchestrationClient`；`orchestrator` / `audio-worker`、Redis Streams、BullMQ 收为目标拆分（未实施，依赖 D-D） | `entry/bff.ts`、`ops-ports.ts`、`pipeline.ts`、`stream-coordinator/window-session.ts`、`quota/ledger-service.ts`、`platform/db/schema.ts`、`0002_roles_and_grants.sql`、`testbench/runner/src/modes/e2e-client.ts` |

**改写时发现的未实施或未核实项**（文档已就地标注；这些是需求或设计仍要求、代码中未找到对应实现的部分）：

| 项 | 位置 | 现状 |
| --- | --- | --- |
| 文本生成与翻译阶段的额度核销 | 02 §9.2 | 未接入：`settleCall` 只有语音合成一处调用 |
| 完整性不符的服务端复核与退还 | 02 §18.2 | 未实施：`diagnostics-ingest-service.ts` 只计数 |
| `R_daily` 每日次数上限 | 02 §11.3 | 限流器已实现（`DAILY_FUP_EXCEEDED`），未接入编排路由 |
| OpenTelemetry 指标 | 02 §13.2 | 未接入；指标表为目标清单，`job_*` 名称待改为流式会话命名 |
| 定时任务（保留期清理、对账、账期滚动、告警升级） | 02 §11.4、§18.6、§19.1 | 无调度器；依赖 D-D（BullMQ） |
| 机审命中记录 `moderation_hits` | 02 §5.8 | 现行 schema 无此表 |
| iOS 依赖锁定 | `ios/project.yml` | `.xcodeproj` 与其中的 `Package.resolved` 整体被 `.gitignore` 忽略；直接依赖已用 `exactVersion` 锁定，传递依赖（swift-http-types、swift-collections 等）的版本不在版本库中，Firebase 仍用 `from:` 浮动。需要决定是否单独纳管 `Package.resolved` |
| 双人复核（maker-checker）的数据库约束 | D-J 删除的 `admin_db_schema.sql` | 旧副本中的 DDL 检查随文件删除；现行由应用层 `ADMIN_ROUTE_PERMISSIONS`（`supportsMakerChecker`）实施，迁移中没有对应约束 |
| 字段加密的实现位置 | 02 §10.4 | 现行加密列只有 `users.email_enc`、`sessions.session_key_enc`；`platform/crypto/` 不存在 |
| 灰度配置版本写入会话 | 03 §9 | `stream_sessions` 无此列 |
| 早期流水线步骤要求（快轨、语种判定、超前量等）与现行七个阶段的对应 | 02 §7.2 | 未逐项核对 |
| 档位校验、公共缓存白名单、语种分级 | 02 §4.2 | 落点未逐项核对 |
| OpenAPI 未声明的响应状态 | 生成的 OpenAPI | 每个操作只声明 200、400、401、403；服务端实际还返回 404（`RESOURCE_NOT_FOUND`）、409（`REVISION_CONFLICT`），两者见共享示例数据；以及 402（`QUOTA_EXHAUSTED`，见 `bff.ts` 的额度预检，示例数据尚未覆盖）。需要在路由注册表中按路由声明错误状态后再生成 |

**仍未对齐**：

| 位置 | 内容 | 建议处理 |
| --- | --- | --- |
| 01、02 中的错误码 | `CLIENT_TOO_OLD`、`DAILY_LIMIT`、`TIER_REQUIRED` 等旧名（约 9 处） | 按 `common.ts` 的 `ErrorCodeSchema` 改名，例如 `TIER_UPGRADE_REQUIRED`、`DAILY_FUP_EXCEEDED` |
| 03 §5、§13、§14，00 一处 | `support`、`publisher` 角色（约 22 处）；§13.2、§14.2 已标注为未实现的增补设计 | 实现增补路由时按四个现行角色重新分配 |
| 测试台架路由 | 注册表中同一功能同时存在 `/api/*` 与 `/api/v1/*` 两套路径 | 不属于 D-F（`/v3` 只约束客户端与管理端）；是否合并为一套另行决定 |

## 6. 质量与测试体系（现状摘要）

规则的唯一来源是根目录 [AGENTS.md](../../AGENTS.md) §6，本节只做索引：

- **分层**：单元 / 组件测试（替身隔离，`*ComponentTests`）→ 真实依赖测试（`tests/int/*.int.ts`，Testcontainers）→ 真实进程冒烟（`tests/e2e/`）→ iOS UI 测试（`--uitest` 桩）→ 真机验收（[manual-checklist.md](../testing/manual-checklist.md)）。
- **守卫 G1–G11**：端口契约覆盖、命名如实、路由 HTTP 覆盖、签名路由的 401 反例、iOS 双宿主、警告例外白名单、依赖去重、禁止 `.only` / `.skip`、系统服务测试限时、多唯一键 `ON CONFLICT`、真实依赖测试不得静默跳过。
- **破坏证明**：修改高风险防线时，提交信息必须写 `Mutation-Proof:`（commit-msg 钩子强制）。
- **已知缺口**：iOS 没有连接真实 BFF 的冒烟测试（计划在每晚任务第 6 步补上）；Web 和 iOS 没有快照测试；模拟器里播放进度不推进是既有问题，待排查。

## 7. 演进路线（建议）

| 阶段 | 内容 | 依赖的决策 |
| --- | --- | --- |
| 0 | 契约加固：① 升级 zod 4（D-K，**已完成**）② 换用 `@asteasolutions/zod-to-openapi`，补齐路径参数与 `x-pcr-hmac-required`（D-G，**已完成**）③ OpenAPI 合规门禁（**已完成**：`@readme/openapi-parser` 校验，随契约包测试进入提交门禁） ④ 共享示例数据（**已完成**：`packages/contracts/fixtures/` 9 个场景，由服务端在进程内生成；契约包测试校验 schema、事件顺序、摘要回显与修订号递增，服务端测试校验漂移；iOS 与 Web 在阶段 2、3W、3i 接入） ⑤ `contracts/` 清理（D-J：删除 5 个文件、SQL 红线改查迁移——**已完成**，提交 `b572ec6`；5 份 JSON Schema 改由 zod 生成、日志导出 schema 删除——**已完成**）。基础版本升级（D-E：Node 26、PG 18、SeaweedFS）可与本阶段并行，在独立提交中完成并跑全量门禁 | 第 ⑤ 项需要签发授权；PG 18 依赖两区托管服务确认 |
| 1 | Web 接口层：`callRoute`；admin-web 先行，testbench-web 跟进；把禁止路径字面量的规则扩展到 testbench-web | D-C 不影响此阶段 |
| 2 | iOS 首批接入 Apple 生成器（3 个接口），达到 D-I 的质量门槛（**已完成**：4 个接口，详见 §5 D-I） | 负责人确认 SPM 下载（已确认） |
| 3W | Web：TanStack Query → 路由 → 表单；组件测试改用共享示例数据（基于 `@pcr/ui`，D-C 已定） | — |
| 3i | iOS：按业务域迁移（认证账户 → 内容 → SSE → 其余），逐步删除 `*Wire` | — |
| 3s | 服务端：用 `@hono/zod-openapi` 由契约驱动注册路由（D-H），按进程、按业务域分批；BullMQ 随第一个异步场景引入（D-D） | — |
| 4 | 退役 swift-emitter 结构体生成与旧客户端；每晚任务加入 iOS 连接真实 BFF 的冒烟；快照测试；同步更新规则文件 | — |

阶段 0 完成后，Web（1→3W）与 iOS（2→3i）两条线修改的目录互不重叠，可以并行推进。

## 8. 核对记录

| 事实 | 核对方式（2026-11-29） |
| --- | --- |
| 服务端依赖：hono、@hono/node-server、drizzle-orm、pg、ioredis、@aws-sdk/client-s3、zod；无 AI SDK、无 BullMQ、无 `@hono/zod-openapi` | `apps/server/package.json`；全仓库检索 |
| 实际安装版本 hono 4.13.22、zod 3.25.76 | `pnpm-lock.yaml` |
| Node `engines >=22`；镜像 `node:22-slim`；本地 `postgres:16-alpine`、`redis:7-alpine`、MinIO | 根 `package.json`、`apps/server/Dockerfile`、`docker-compose.yml` |
| 路由数（客户端 25、管理端 28、测试台架 89）；OpenAPI 132 个路径、145 个操作，其中 36 个缺少路径参数声明 | 导入 `routes.ts` 计数；解析 `converged-v3.openapi.json` |
| testbench-web 未依赖 `@pcr/contracts`；手写 `/api/` 字面量 70 处；不做 zod 校验 | `package.json`；源码检索 |
| iOS：Swift 6、iOS 18、XcodeGen、Firebase 13.2；33 个 `*Wire` 结构体；生成的 Swift 类型 11 个，iOS 使用 1 个 | `ios/project.yml`；源码检索 |
| iOS `@Observable` 迁移完成（16 个模型），CN 单元测试 330 个与 UI 测试通过 | 提交 `d36be16` 与其门禁记录 |

| 库的版本要求：`@hono/zod-openapi` 1.6.3（peer `zod ^4`、`hono >=4.10.0`）；`@asteasolutions/zod-to-openapi` 9.1.0（peer `zod ^4`）；支持 zod 3 的最后版本 7.3.4 / 0.19.10；`bullmq` 6.7.10（peer `ioredis >=5`） | `npm view`（只读元数据查询） |
| zod 使用面：40 处 `from "zod"`；`zod-to-openapi.ts` 11 处、`swift-emitter.ts` 4 处读取 zod 内部结构 | 源码检索 |

| Node 发布线：22.x（Jod）、24.x（Krypton）、26.x（Lithium）均为 LTS，26 最新 26.13.1；`postgres:18-alpine` 镜像存在 | nodejs.org `dist/index.json`；`docker manifest inspect` |

**未核对**：两区托管数据库对 PostgreSQL 18 的支持（D-E 的前提）；MinIO 社区版镜像的发布状态；Apple 生成器对本项目 OpenAPI 的实际生成结果（D-I 首批接入时验证）；Tair / Valkey 对 BullMQ 的兼容性（D-D 实施时验证）。
