# Post&Comments Reader 详细设计（LLD）· 统一后端服务

> **管辖边界声明**
> - **主管收录范围（In-Scope）**：`apps/server` 统一 TypeScript 后端工程目录、进程启动与 Hono 中间件链、路由与数据模型映射、L1–L4 核心架构不变量与 `caller_source` 治理、版本化滑动窗口（`controller_epoch` / `demand_revision`）与公私域语义缓存键、多语种有界重排公式 $S_i$、在线流式安全门禁、冲突图着色声线分配、`PRIVATE` 每用户 `DEK` 密码学擦除、TTS 对冲与在线单遍 `-1 dBTP` 限幅水印 `AAC (.m4a)` 编码管线、整数毫点核销公式与跨账号 `PUBLIC` 缓存计费（`charge_shared_cache_hit`）及核心 SLO 监控矩阵。
> - **绝对排他范围（Out-of-Scope）**：全局系统上下文、双区合规总表与技术选型总览归口 [docs/hld.md](../hld.md)；管理后台内部权限与配置发布流程归口 [docs/lld/admin-console.md](admin-console.md)；测试台架运行器细节归口 [docs/lld/testbench.md](testbench.md)；容器部署拓扑归口 [docs/lld/deployment.md](deployment.md)；接口字段 Schema 归口 `packages/contracts/`；待标定参数数值归口 `config/`。
> - **自定义符号归口**：本文引用的全栈符号（$H_{\text{unit}}$、$H_{\text{acct}}$、$S_i$、$U_i,D_i,V_i,T_i$、$K_{\text{voice}}$、$W_{\text{ahead\_sec}}$、$N_{\text{ahead\_max}}$、$T_{\text{hedge\_ms}}$、$G_{\text{voice\_db}}$、$Q_{\text{pool\_mc}}$、$R_{\text{daily}}$、$r_{\text{fx}}$、$\alpha_*$ 等）均遵循 [docs/hld.md §7](../hld.md#7-全局自定义符号与外部参数总表) 与对应 `config/` 配置归口，严禁在源码中早熟硬编码。

---

| 项        | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档版本  | v1.2（2026-11-29）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| v1.2 变更 | 按 06 已决定事项同步（D-A、D-B、D-F、D-H）：HTTP 框架为 Hono（§4.1）；流式通道为 SSE（§4.3）；前缀 `/v3`。§4.2 接口表改为由契约注册表导出的现行 `/v3` 路由；§3.1 端口与进程现状对齐代码。早期「任务（jobs）」模型改写为现行流式会话（§2、§4.2、§5、§6、§7、§9.2、§10.4、§11–§15、§18、§19）：机制以源码为准并给出文件位置，仍有效的要求保留并标注「实现未核实」，横向拆分（`orchestrator` / `audio-worker`、Redis Streams、BullMQ）收为「目标拆分（未实施，依赖 D-D）」 |
| v1.1 变更 | 基线 Node 26 / PostgreSQL 18；新增 §18–§21（业务闭环、后台闭环、iOS 闭环、未决默认的配置落点）；`R_daily` 超限改用 `DAILY_LIMIT`；登录携带 `storefront` 判定区域不匹配；保留期任务与订阅规则改以主 PRD 9.5、11.4 为准；依据改为主 PRD v2.7 草案；计费改为统一额度池：毫点整数账本、按「类别 × 模型档次」的费率表 `credit-rates.yaml`、文本生成与翻译按厂商返回用量扣点（§9、§6.2、§6.3）；计费改为两层：原始用量与分渠道成本（`vendor_usage`、`vendor_usage_items`）+ 按渠道 × 计价单位的费率系数实时折算、原子核销（`settleCall`，§9）；两区音频均嵌入隐式标识与水印 |
| 依据      | 主 PRD v2.7 草案（重点：4、5、6、9、10、11、12、13）；《管理后台 PRD》v1.3、《测试台架 PRD》v1.3、《iOS 客户端 PRD》v1.3；`../hld.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 技术基线  | Node.js 26 LTS（D9）、TypeScript（strict）、Hono 4（D-A）、zod 4（D-K，已实施）、Drizzle ORM、PostgreSQL 18（D10）、Redis 7.0 命令集、BullMQ；依赖登记见 `../governance/toolchain-and-resources.md`                                                                                                                                                                                                                                                                                                                                                                                           |
| 部署      | 每区一套：国内阿里云（SAE、RDS、Tair、OSS、SLS、KMS），海外 AWS（ECS Fargate、RDS、ElastiCache Valkey、R2/S3、CloudWatch、KMS）                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

---

## 1. 设计目标与硬约束

| 约束                   | 数值 / 要求                                                                                                                                                                          | 来源          | 架构对策                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------ |
| 首段音频（服务端部分） | 同语种冷启动端到端 P95 ≤ 1.5 s；跨语种 ≤ 2.8 s                                                                                                                                     | PRD 10.1      | 主帖快轨不等 LLM；分支 A/B 并行；流式 TTS；按句切片                                        |
| 主 TTS 首包超时        | `T_tts_timeout` 默认 1,000 ms，50 ms 内切备用                                                                                                                                      | PRD 10.2      | `TtsRouter` 首包计时器 + 预热的备用连接                                                  |
| 容量                   | 初始 100 QPS，可扩到 2,000 QPS                                                                                                                                                       | PRD 10.2      | 无状态进程 + Redis Streams；按积压伸缩                                                     |
| 可用性                 | 音频不断流 ≥ 99.9%                                                                                                                                                                  | PRD 10.2      | 多实例跨可用区；Stream 消息可被其他实例接管；厂商熔断                                      |
| 原文零篡改             | 摘要一致 100%                                                                                                                                                                        | PRD 6.1、12.1 | 分支 A 的 LLM 不输出正文；TTS 读取客户端 `clean_text`；对实际送入 TTS 的文本重算摘要下发 |
| 隐私                   | 厂商只见任务 ID；ZDR；日志无正文                                                                                                                                                     | PRD 9.1       | `llm-gateway` 统一出口；pino redact；应用层字段加密                                      |
| 合规                   | 国内出声前机审、审计日志 ≥ 6 个月；海外 24 h 擦除                                                                                                                                   | PRD 9.3       | `moderation` 模块（仅 cn）；SLS 独立 Project；`deletion` 队列 + 每用户 DEK             |
| 计费                   | 统一额度池：文本生成、翻译、语音合成、神经语音合成等每次模型调用底层按厂商计价口径记原始用量与渠道成本，用户侧按「原始用量 × 费率系数」实时折算、原子核销；复听免费；中途耗尽软着陆 | PRD 11.2      | 只追加账本 + 幂等键；滚动合成窗口                                                          |

---

## 2. 目录结构

```text
apps/server/
├─ package.json                    # exports: "./pipeline" 供 testbench runner 引入
├─ tsconfig.json
├─ Dockerfile
├─ drizzle.config.ts
├─ drizzle/                        # 迁移 SQL（只增不改，CI 校验哈希）
├─ src/
│  ├─ entry/
│  │  ├─ bff.ts                    # 客户端网关：路由注册、HMAC 校验、SSE 流式编排
│  │  ├─ admin-api.ts              # 管理端
│  │  └─ admin-ops-routes.ts
│  ├─ pipeline.ts                  # 编排流水线 ConvergedPipelineEngine（供 bff 与 testbench runner 调用）
│  ├─ ops-ports.ts                 # ProductionOrchestrationPort：planForStream
│  ├─ platform/                    # 与业务无关的基础设施（现行）
│  │  ├─ db/                       # schema.ts、uow.ts（ServerDatabasePort）、postgres-db.ts、in-memory-db.ts
│  │  ├─ redis/                    # rate-limit.ts、nonce-store.ts、single-flight.ts
│  │  ├─ storage/                  # dual-domain-object-store.ts（PUBLIC / PRIVATE 双域缓存）
│  │  ├─ kms/                      # envelope-kms.ts
│  │  └─ config/                   # config-loader.ts
│  ├─ modules/
│  │  ├─ client-gateway/           # 认证、账户、订阅同步、配置包、诊断、本地开发装配
│  │  ├─ stream-coordinator/       # 滑动窗口流式会话（window-session.ts）
│  │  ├─ editorial/                # 重排、语种路由、导播、安全边界（无 userId）
│  │  ├─ llm-substrate/            # 模型网关、熔断（无 userId）
│  │  ├─ tts-substrate/            # 对冲合成、音频后处理、水印（无 userId）
│  │  ├─ quota/                    # 统一额度池账本、账期
│  │  ├─ erasure/                  # 注销擦除、数据导出
│  │  ├─ ops-closure/              # 投诉、反馈、事件、公共缓存下架、推荐流
│  │  ├─ config-release/、runtime-flags/
│  │  └─ admin/                    # 权限表、Passkey、审计、admin_limited 数据访问
└─ AGENTS.md
```

早期设计的模块内部结构（建议，现行模块未统一采用）：

```text
modules/<name>/
├─ index.ts        # 唯一对外出口（其他模块只能 import 这里）
├─ routes.ts       # Hono 路由（如有）：解析、校验、调用 service
├─ service.ts      # 用例编排、事务边界
├─ domain/         # 纯函数与领域类型（无 IO）
├─ repo.ts         # Drizzle 查询，只访问本模块拥有的表
├─ adapters/       # 外部服务适配（如有）
├─ schema.ts       # 本模块的 Drizzle 表定义
└─ *.test.ts
```

---

## 3. 进程与启动

### 3.1 角色

| 角色             | 挂载内容                                                                                                               | 对外端口                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `bff`          | 客户端路由（§4.2：认证、账户、订阅同步、推荐流与帖子、样帖、配置包、诊断、SSE 流式编排与音频分片）、App Store webhook | 8787（`PCR_BFF_PORT`，容器同；经 ALB）   |
| `orchestrator` | 目标拆分（未实施，依赖 D-D）：编排与 BullMQ worker | 9464（仅指标） |
| `audio-worker` | 目标拆分（未实施）：语音合成与额度核销 | 9464（仅指标） |
| `admin-api`    | `admin` 路由（`ADMIN_API_ROUTES`）                                                                                 | 8791（`PCR_ADMIN_PORT`；仅经零信任网关） |

> 现行代码只有 `bff`、`admin-api` 两个服务端入口（`apps/server/src/entry/`），以及仅限 `local` / `staging` 的 `testbench-runner`（`apps/testbench/runner`）；表中 `orchestrator`、`audio-worker` 为目标拆分，当前编排与合成在 `bff` 进程内完成，BullMQ（D-D）尚未引入。

`ROLES=bff,orchestrator,audio-worker` 可在一个进程里挂载多个角色（本地开发与 MVP 早期），生产按角色拆分部署。

### 3.2 启动顺序

1. `env.ts` 用 zod 校验环境变量，失败即退出。
2. 初始化 OpenTelemetry（必须先于其他 import 以启用自动埋点）。
3. 连接 PostgreSQL、Redis；拉取并验签当前生效配置包，失败即退出（不允许无配置运行）。
4. 挂载角色。
5. `/readyz` 返回 200；收到 SIGTERM 时 `/readyz` 立即返回 503，进入优雅停机（§14.3）。

### 3.3 环境变量（`platform/env.ts`）

| 变量                                                                                                                     | 说明                                                         |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `ROLES`                                                                                                                | 逗号分隔的角色                                               |
| `REGION`                                                                                                               | `cn` / `intl`                                            |
| `DATABASE_URL`、`DATABASE_ROLE`                                                                                      | 连接串；角色名 `app_rw` / `admin_limited` / `migrator` |
| `REDIS_URL`                                                                                                            |                                                              |
| `S3_ENDPOINT`、`S3_REGION`、`BUCKET_AUDIO_PUBLIC`、`BUCKET_AUDIO_PRIVATE`、`BUCKET_SAMPLES`、`BUCKET_CONFIG` | 对象存储                                                     |
| `KMS_KEY_ID`                                                                                                           | 用户 DEK 的主密钥                                            |
| `JWT_SIGNING_KEY_REF`                                                                                                  | 凭据服务中的 ES256 私钥引用                                  |
| `CONFIG_BUNDLE_PUBKEYS`                                                                                                | Ed25519 公钥（可多个，支持轮换）                             |
| `APPLE_TEAM_ID`、`APPLE_BUNDLE_ID`、`APPLE_SIWA_KEY_REF`、`APPSTORE_API_KEY_REF`                                 | Apple 相关                                                   |
| `VENDOR_*_KEY_REF`                                                                                                     | 各厂商密钥引用（实际值从凭据服务读取）                       |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                                                                          | 区内采集端点                                                 |
| `SENTRY_DSN`                                                                                                           | 区内 Sentry                                                  |
| `LOG_LEVEL`                                                                                                            | 默认 `info`                                                |

密钥类变量只存「引用」，进程启动时从区域凭据服务读取，不进入镜像与 CI 日志。

---

## 4. HTTP 层

### 4.1 Hono 中间件顺序（`bff`，D-A）

原 Fastify 插件与钩子顺序已由 [06 §5](../hld.md#6-各层技术选型总览对齐-adr-d-a-至-d-k) D-A 取代。现行实现为 `apps/server/src/entry/bff.ts` 的 `createConvergedBffApp()`：路由路径一律取自 `packages/contracts/src/routes.ts` 的注册表；`hmacRequired` 路由先读取原始请求体做 HMAC v3 校验，再做 zod 解析。

D-H 已决定改用 `@hono/zod-openapi` 1.x 注册路由（未实施）：路由定义仍留在 `packages/contracts`；HMAC 校验必须在 zod 解析之前读取原始请求体；SSE 路由手工处理；142 个路由分批迁移。

### 4.2 接口明细（公共 API，前缀 `/v3`，D-F）

权威定义是 `packages/contracts/src/routes.ts` 的 `CLIENT_API_ROUTES`、`WEBHOOK_API_ROUTES`、`PROBE_ROUTES`（请求与响应 schema 同在该文件）；下表由注册表导出（2026-11-29，客户端 25 条、webhook 1 条、探针 2 条），新增或修改路由先改注册表并运行 `pnpm contracts:gen`，再同步本表。错误码见 `common.ts` 的 `ErrorCodeSchema`。

**客户端路由（`CLIENT_API_ROUTES`）**

| 路由 ID                          | 方法与路径                                          | 鉴权   | HMAC v3 | 说明（取自注册表 `summary`）                                                                       |
| -------------------------------- | --------------------------------------------------- | ------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `auth_email_code_send`         | `POST /v3/auth/email-code/send`                   | 无     | —      | Request email verification login code                                                                |
| `auth_email_code_verify`       | `POST /v3/auth/email-code/verify`                 | 无     | —      | Verify email login code and issue regional session                                                   |
| `auth_apple`                   | `POST /v3/auth/apple`                             | 无     | —      | Authenticate with Sign in with Apple identity                                                        |
| `auth_login`                   | `POST /v3/auth/login`                             | 无     | —      | Local debug password login for development seed accounts（仅调试环境）                               |
| `auth_logout`                  | `POST /v3/auth/logout`                            | Bearer | —      | Revoke current regional client session                                                               |
| `auth_refresh`                 | `POST /v3/auth/refresh`                           | Bearer | —      | Silently renew active regional client session credentials                                            |
| `account_me`                   | `GET /v3/account/me`                              | Bearer | —      | Get authenticated client account summary and synced preferences                                      |
| `account_subscription_sync`    | `POST /v3/account/subscription/sync`              | Bearer | 必需    | Synchronize StoreKit 2 signed subscription transaction for immediate tier update                     |
| `account_feedback_submit`      | `POST /v3/account/feedback`                       | Bearer | 必需    | Submit in-app user feedback directly to regional backend for admin review                            |
| `compliance_complaint_submit`  | `POST /v3/compliance/complaints`                  | Bearer | 必需    | Submit CN-Region compliance complaint                                                                |
| `compliance_complaints_list`   | `GET /v3/compliance/complaints`                   | Bearer | —      | List authenticated user CN-Region compliance complaints                                              |
| `account_data_export_create`   | `POST /v3/account/data-exports`                   | Bearer | 必需    | Request personal data export package (single in-flight per account)                                  |
| `account_data_export_latest`   | `GET /v3/account/data-exports/latest`             | Bearer | —      | Query latest personal data export status for authenticated account                                   |
| `account_data_export_download` | `GET /v3/account/data-exports/:exportId/download` | Bearer | —      | Download personal data export archive owned by authenticated account（`application/octet-stream`） |
| `client_config_bundle`         | `GET /v3/client/config-bundle`                    | 无     | —      | Fetch signed client config bundle, upgrade gate policy, and runtime flags                            |
| `client_diagnostics_batch`     | `POST /v3/diagnostics/events`                     | Bearer | —      | Submit content-free whitelisted diagnostic and integrity events in batch                             |
| `account_preferences`          | `PATCH /v3/account/preferences`                   | Bearer | —      | Update account language and director preferences                                                     |
| `account_erasure`              | `DELETE /v3/account/erasure`                      | Bearer | 必需    | Cryptographically erase account DEK, private objects, preferences, and sessions                      |
| `account_posts`                | `GET /v3/account/posts`                           | Bearer | —      | List account library posts                                                                           |
| `account_post_canonical`       | `GET /v3/account/posts/:postId/canonical`         | Bearer | —      | Fetch canonical post payload for an account library post                                             |
| `feed_recommended`             | `GET /v3/feed/recommended`                        | Bearer | —      | List regional recommended feed posts without counts or rankings                                      |
| `feed_post_canonical`          | `GET /v3/feed/posts/:postId/canonical`            | Bearer | —      | Fetch canonical post payload for a recommended feed post                                             |
| `onboarding_samples`           | `GET /v3/onboarding/samples`                      | Bearer | —      | Fetch static public onboarding sample posts                                                          |
| `streams_orchestrate`          | `POST /v3/streams/orchestrate`                    | Bearer | 必需    | Initiate or resume versioned sliding-window SSE audio orchestration（`text/event-stream`）         |
| `stream_audio_fetch`           | `GET /v3/streams/audio/:cacheKey`                 | Bearer | —      | Fetch region-bound verified audio slice bytes for active playback（`application/octet-stream`）    |

**Webhook 与探针**

| 路由 ID               | 方法与路径                      | 鉴权      | HMAC v3 | 说明（取自注册表 `summary`）                                         |
| --------------------- | ------------------------------- | --------- | ------- | ---------------------------------------------------------------------- |
| `apple_iap_webhook` | `POST /v3/webhooks/apple-iap` | Apple JWS | —      | Verify Apple IAP server notification and grant idempotent millicredits |
| `healthz`           | `GET /healthz`                | 无        | —      | Service liveness probe                                                 |
| `readyz`            | `GET /readyz`                 | 无        | —      | Service readiness probe                                                |

`HMAC v3 = 必需` 的路由，服务端先读取原始请求体校验签名，再做 zod 解析；每条这样的路由至少有一个篡改签名返回 401 的反例测试（根 `AGENTS.md` §6 G4）。

**`POST /v3/streams/orchestrate` 的服务端检查（现行实现，`apps/server/src/entry/bff.ts`、`apps/server/src/pipeline.ts`）**

1. 打开流之前做额度预检，额度耗尽返回 HTTP 402 `QUOTA_EXHAUSTED`。
2. 按 `canonical-spec` 逐单元重算摘要；有单元摘要不符时，流以 `session_opened` 开始、随后发送 `stream_error`（`INTEGRITY_HASH_MISMATCH`）并结束。
3. 合规审核拦截主帖或全部单元时，同样以 `stream_error` 结束（原因如 `COMPLIANCE_BLOCKED`）。

请求体上限由 `OrchestrateStreamRequestSchema`（`streams.ts`）的 zod 定义约束：`units` 1–200 条，单元 `clean_text` ≤ 32,768 字符（早期设计为 80 条评论、单元 8,000 字符）。早期设计中的档位校验、公共缓存白名单、语种分级在现行实现中的落点未逐项核实。

### 4.3 SSE 流式通道（`bff`，D-B）

原 WebSocket 网关已由 [06 §5](../hld.md#6-各层技术选型总览对齐-adr-d-a-至-d-k) D-B 取代。现行机制：

- `POST /v3/streams/orchestrate` 返回 `text/event-stream`；事件定义见 `packages/contracts/src/streams.ts` 的 `StreamEventUnionSchema`，帧由 `bff.ts` 的 `formatSseFrame` 写出。
- 续拉、跳转与偏好变更是带签名的 HTTP 请求，携带 `resume_cursor` 与 `controller_epoch` / `demand_revision`；过期请求返回 409。
- 流内没有客户端上行消息；若将来需要流内低延迟上行或多路复用，再按 D-B 的重新评估条件处理。

---

## 5. 模块设计

### 5.1 `auth`

| 项       | 内容                                                                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 表       | `users`、`auth_identities`、`sessions`、`devices`、`user_keys`                                                                                                                                                       |
| 公开接口 | `authenticate(token)`、`verifySignature(req)`、`verifyAssertion(deviceId, assertion, clientData)`、`issueSession(userId, deviceId)`、`revokeSession(sid)`、`revokeAppleTokens(userId)`                             |
| 外部     | Apple JWKS、Apple 令牌接口；邮件服务（国内邮件推送 / 海外 SES 或 Resend）                                                                                                                                                      |
| 关键实现 | Apple identity token 用 `jose.createRemoteJWKSet` 校验；authorization code 换取的 Apple refresh token 用用户 DEK 加密存入 `auth_identities.provider_refresh_enc`；OTP 以 `HMAC(serverSecret, email + code)` 形式存 Redis |

### 5.2 `billing`

| 项       | 内容                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 表       | `subscriptions`、`store_events`                                                                                                 |
| 公开接口 | `syncTransaction(userId, jws)`、`handleNotification(signedPayload)`、`currentTier(userId)`                                    |
| 依赖     | Apple 官方 App Store Server Library（Node）：验证 JWS、调用 App Store Server API                                                    |
| 关键实现 | `appAccountToken` = 用户 UUID；`store_events.notification_uuid` 去重；收到通知后重算 `tier` 并调用 `quota.applyEntitlement` |

### 5.3 `quota`

| 项       | 内容                                                                                                                                                                                                                                                                                                                                |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 表       | `quota_balances`（`granted_mc`、`used_mc`、`rate_version`、`tier_model`）、`quota_ledger`（`delta_mc`、`category`、`units`、`unit`、`rate_version`、`stage`、`seq`）                                                                                                                                      |
| 公开接口（现行，`modules/quota/ledger-service.ts`） | `precheck(userId, billingPeriodKey)`、`settleCall(SettleCallInput)`（原始用量 + 成本 + 折算 + 核销，一个事务，§9.2）、`refund(...)`；账期由 `period-scheduler.ts` 的 `ensureCurrentBillingPeriod`、`rolloverSubscriptionPeriod` 处理 |
| 关键实现 | 见 §9                                                                                                                                                                                                                                                                                                                              |

### 5.4 `stream-coordinator`（取代早期 `jobs` 模块）

| 项 | 内容 |
| --- | --- |
| 表 | `stream_sessions`（主键 `ephemeral_task_id`；`account_scope_hash`、`post_id`、`effective_cache_domain`、`controller_epoch`、`demand_revision`、`cloud_synthesis_terminal`、`handover_payload_json`、`last_emitted_seq`、`expires_at`） |
| 公开接口 | `SlidingWindowStreamCoordinator.preflightStreamWindow(req)`（会话 CAS 校验 + 额度预检）、`streamWindow(req)`（异步生成器，逐句产出 SSE 事件） |
| 并发控制 | 过期的 `controller_epoch` / `demand_revision` 被 CAS 拒绝，抛 `RevisionConflictError`，HTTP 409 `REVISION_CONFLICT`；同一 `ephemeral_task_id` 的新请求会中止旧窗口（`SUPERSEDED_BY_NEWER_EPOCH`） |
| 状态 | 没有早期设计中的多状态机；会话只记录进度（`last_emitted_seq`）与云端合成是否终止（`cloud_synthesis_terminal`），终止后的请求走 `TERMINAL_REPLAY` 重放 |

### 5.5 `pipeline`

编排逻辑，详见 §7。无表。实现为 `src/pipeline.ts` 的 `ConvergedPipelineEngine`，以 `@pcr/server/pipeline` 子路径导出，供测试台架 runner 以库方式调用并通过 `PipelineHooks` 在每步挂检查点。生产路径经 `ops-ports.ts` 的 `planForStream` 运行到 `tts_sanitize` 为止，逐句合成由 `stream-coordinator` 完成。

### 5.6 `llm-gateway`

详见 §8.1。表 `vendor_usage`（与 `tts` 共用）。

### 5.7 `tts`

详见 §8.2。现行实现在 `modules/tts-substrate/`；缓存索引表为 `cache_index`（`artifact_kind` ∈ `TEXT_TRANSLATION`、`DIRECTOR_SCRIPT`、`AUDIO_SLICE`），对象经 `platform/storage/dual-domain-object-store.ts` 写入。

### 5.8 `moderation`

| 项       | 内容                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| 生效区域 | `cn` 强制；`intl` 只做法定违禁与极端危害分类                                                              |
| 公开接口 | `screen(texts: { ref, text }[]) → { ref, verdict: 'pass' \| 'block', category? }[]`                         |
| 适配器   | 阿里云内容安全 / 火山引擎内容安全（cn）；OpenAI Moderation 或 LLM 分类器（intl）                              |
| 记录 | 设计：`moderation_hits`（cn）只存 `ephemeral_task_id`、`unit_ref`、`category`（未实施：现行 schema 无此表）；国内生成安全审计事件写 SLS 审计 Project |

### 5.9 `samples`、`config`、`deletion`、`audit`、`admin`

| 模块         | 职责                                                                            | 表                    |
| ------------ | ------------------------------------------------------------------------------- | --------------------- |
| `samples`  | 预置样帖列表与静态音频签名 URL；不扣配额                                        | `samples`           |
| `config`   | 拉取与验签配置包、内存热更新、向客户端下发 `client` 包、记录发布              | `config_releases`   |
| `deletion` | 注销工单编排（§6.6）                                                           | `deletion_requests` |
| `audit`    | 后台操作审计；国内生成安全审计写 SLS                                            | `admin_audit_log`   |
| `admin`    | `admin-api` 路由；只调用其他模块的公开接口；使用 `admin_limited` 数据库角色 | `admin_users`       |

---

## 6. 关键时序

### 6.1 Sign in with Apple

```mermaid
sequenceDiagram
  participant App
  participant BFF as bff/auth
  participant Apple
  participant DB as PostgreSQL
  App->>BFF: POST /auth/apple {identityToken, authorizationCode, nonce, deviceId}
  BFF->>Apple: 取 JWKS（缓存 24h）并验签 identityToken
  BFF->>Apple: 用 authorizationCode 换 refresh token
  BFF->>DB: upsert users / auth_identities（新用户：生成 DEK、写 user_keys、home_region=REGION）
  BFF->>DB: insert sessions（refresh_hash, family_id）
  BFF-->>App: accessToken(15min) + refreshToken + sessionKey
  App->>BFF: POST /attest/challenge → POST /attest/verify（首次设备）
```

### 6.2 发起流式编排与首段音频（现行）

依据 `entry/bff.ts`（路由处理与 SSE 输出）、`ops-ports.ts`（`planForStream`）、`modules/stream-coordinator/window-session.ts`。

```mermaid
sequenceDiagram
  participant App
  participant BFF as bff
  participant DB as PostgreSQL
  participant PL as pipeline（至 tts_sanitize）
  participant TTS
  participant OS as 对象存储
  App->>BFF: POST /v3/streams/orchestrate（Bearer + HMAC v3）
  BFF->>BFF: 读取原始请求体验签 → zod 解析；ephemeral_task_id 取自 resume_cursor，否则新建 tsk_*
  BFF->>DB: preflightStreamWindow：stream_sessions CAS + quota.precheck
  alt 过期请求
    BFF-->>App: 409 REVISION_CONFLICT
  else 额度不足
    BFF-->>App: 402 QUOTA_EXHAUSTED
  end
  BFF->>PL: planForStream：canonicalize → rerank → moderation → director → tts_sanitize
  alt 计划未就绪（摘要不符、合规拦截）
    BFF-->>App: SSE session_opened → stream_error
  end
  BFF->>DB: streamWindow：锁定会话，更新 controller_epoch / demand_revision
  BFF-->>App: SSE session_opened / session_meta / chapter_open
  loop 窗口内逐句
    BFF->>OS: 查 cache_index，命中则读取切片
    BFF->>TTS: 未命中则对冲合成并后处理、写入缓存
    BFF->>DB: quota.settleCall（幂等键 ephemeral_task_id:tts:utterance_seq）
    BFF-->>App: utterance_ready + metering_checkpoint
  end
  BFF-->>App: window_paused / quota_exhausted_handover / stream_complete
```

客户端低水位时携带 `resume_cursor` 与递增的 `demand_revision` 再次请求，续拉下一窗口。

### 6.3 切片合成与额度核销

现行实现中，合成与核销在 `bff` 进程内按句完成（见 §6.2 的循环）：先查 `cache_index`，未命中再经 `tts-substrate` 的对冲网关合成；每句合成后调用 `quota.settleCall`，幂等键为 `${ephemeralTaskId}:tts:${utteranceSeq}`，重复请求只核销一次。

早期设计把这一步放在独立的 `audio-worker` 进程、经 Redis Stream `tts:requests` 调度。这是目标拆分（未实施，依赖 D-D）。

### 6.4 App Store 服务器通知

1. `POST /webhooks/app-store`：用官方库验证 `signedPayload`。
2. `INSERT store_events ... ON CONFLICT (notification_uuid) DO NOTHING`；重复即直接 200。
3. 由 `appAccountToken` 找到用户（D1 默认双 Bundle ID 方案下，通知只会到达对应区域）。
4. 重算 `subscriptions` 与 `tier`；调用 `quota.applyEntitlement`。
5. 返回 200；任何失败返回 5xx 让 Apple 重试，并由每日 `store-reconcile` 任务兜底对账。

### 6.5 配额耗尽（中途）

`settleCall` 返回 `quotaExhausted = true` 时，`stream-coordinator` 发出 `quota_exhausted_handover`（附 `handover_units`，即尚未合成的单元），并把会话标记为云端合成终止（`cloud_synthesis_terminal`）。客户端播完已就绪的句子后，改用本机语音读完剩余原文（PRD 11.2）。下一次请求在 `preflightStreamWindow` 的额度预检阶段直接返回 402 `QUOTA_EXHAUSTED`（PRD 11.3）；同账户重放与官方样帖不做预检。

### 6.6 注销与数据擦除

```mermaid
flowchart LR
  A[DELETE /account] --> B[写 deletion_requests<br/>deadline = now + 24h]
  B --> C[BullMQ deletion]
  C --> D[吊销 Apple 令牌]
  D --> E[吊销全部会话]
  E --> F[删除 user_keys<br/>（密码擦除）]
  F --> G[DELETE users 级联删除各表]
  G --> H["删除对象存储 private/{userId}/"]
  H --> I[删除 Redis 中该用户的键]
  I --> J[deletion_requests.status=done<br/>只保留 user_ref 哈希]
```

每一步幂等、可重试；距离期限不足 4 h 仍未完成触发告警。删除 `user_keys` 后，即使备份中仍有该用户的密文字段，也已无法解密。

---

## 7. 编排流水线（`pipeline`）

### 7.1 结构（现行，`src/pipeline.ts`）

`ConvergedPipelineEngine` 按固定顺序执行 `PIPELINE_STAGES`：

| 顺序 | 阶段 | 实现所在模块 |
| --- | --- | --- |
| 1 | `canonicalize` | 按 `canonical-spec` 重算单元摘要，不符的单元被丢弃并计入 `droppedHashMismatchCount`，有丢弃即以 `INTEGRITY_HASH_MISMATCH` 阻断 |
| 2 | `rerank` | `editorial/reranker.ts` |
| 3 | `moderation` | 区域合规审核端口（`ModerationPort`）；主帖或全部单元被拦截即阻断 |
| 4 | `director` | `editorial/director-engine.ts` |
| 5 | `tts_sanitize` | `tts-substrate` 的合成输入规范化 |
| 6 | `tts_synthesize` | `tts-substrate/hedged-gateway.ts` |
| 7 | `audio_postproc` | `tts-substrate/audio-postproc.ts` |

- 输入 `ConvergedPipelineInput` 以 `ephemeralTaskId` 标识，不含 `userId`（根 `AGENTS.md` §2）；私有域只带 `accountScopeHash`。
- 依赖经 `ConvergedPipelineDeps` 注入（LLM 基座、导播引擎、审核端口、翻译与语义校验端口、对冲 TTS 网关、双域缓存、音频后处理等）。
- `PipelineHooks`（`onStageStart`、`onStageComplete`、`stopAt`、`promptOverride`）供测试台架逐步执行与快照对比；生产路径 `stopAt: "tts_sanitize"`。

### 7.2 步骤要求（早期设计；要求仍有效，与 §7.1 阶段的对应关系及实现情况未逐项核实）

| 步骤                   | 输入 → 输出                                 | 要点                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startFastTrack`     | 主帖 → 开场 + 主帖前 2 句的 TTS 请求        | 开场使用 `transitions/<lang>.yaml` 中的固定句式（按音色预生成并进入公共缓存）；国内先机审再送 TTS                                                                                             |
| `detectLanguage`     | 全部单元 → 主语种 + 每单元语种              | 站点 `langHint` + 本地语种识别库；置信度低于阈值才调 LLM `langdetect`                                                                                                                       |
| `chooseBranch`       | 语种、`targetLang`、`passthroughLangs`   | Tier 3 源语种强制 `translate`                                                                                                                                                                 |
| `scriptSameLanguage` | 单元 → `{ order, emotions, transitions }` | LLM 任务 `select@x`；结构化输出；校验见 7.3                                                                                                                                                   |
| `scriptTranslate`    | 单元 → 同上 + `translations`              | 先在源语种 `select`；入选单元并发（4）`translate`；再 `verify`；失败重译一次，仍失败丢弃并标记 `degraded`                                                                               |
| `applySafetyLayer`   | 脚本 → 安全脚本                             | 串场槽位只能引用 `entities`（从原文抽取的实体 ID）；国内对原文、译文、串场全部 `moderation.screen`；TTS 输入：转义 `< > &`、折叠超过 3 个的重复字符与标点、单句 ≤ 200 字符、移除零宽字符 |
| `assignVoices`       | 脚本 → 每单元 `voiceSlot`                 | 见 7.4                                                                                                                                                                                          |
| `emitScript` | → `utterance_ready` 事件（现行由 `stream-coordinator` 发出） | `textSha256` 为实际送入 TTS 的文本的 SHA-256（分支 A 对原文单元等于客户端 `H_i` 的计算结果） |
| `rollingSynthesis` | → 滑动窗口逐句合成（`stream-coordinator`） | 现行：每窗口合成若干句后发 `window_paused`，客户端低水位时带 `resume_cursor` 续拉；早期的「`playedSeq` 时长 + 30 s 超前量」要求是否满足未核实 |

### 7.3 `select` 结构化输出 schema

```ts
export const SelectOutput = z.object({
  order: z.array(z.string()).min(1),                 // unitId，不含主帖
  emotions: z.record(z.string(), Emotion),
  topics: z.array(z.object({ title: z.string().max(0), unitIds: z.array(z.string()) })).max(6),
  transitions: z.array(z.object({
    afterUnitId: z.string().nullable(),               // null = 开场之后
    templateId: z.string(),                           // 来自 transitions/<lang>.yaml
    slots: z.record(z.string(), z.string()),          // 槽位值必须是 entityId
  })),
});
```

`topics.title` 强制为空串：议题名称不允许模型自由生成，分组只用于插入议题切换停顿与模板化过渡。

**校验规则**：`order` 中的 ID 全部存在且不重复；条数落在 `density` 对应区间（`brief ≤ N_brief`、`standard ∈ [N_min, N_max]`、`deep ≤ N_deep`）；`emotions` 覆盖全部入选单元；`templateId` 存在于配置；`slots` 的值都在本帖抽取的实体表里。失败重试 1 次，仍失败则降级为「按点赞数排序 + 无串场」并标记 `degraded`。

### 7.4 音色分配

```ts
export function assignVoices(units: ScriptUnit[], palette: number[]): Map<string, number> {
  // palette: 当前档位与语种可用的槽位，hostSlot = palette[0]，opSlot = palette[1]
  // 1. 主持人 → hostSlot；原帖作者 → opSlot
  // 2. 其余 authorId 按出场顺序：从 palette[2..] 中选第一个
  //    满足 ≠ 上一个发言人槽位 且 ≠ 所回复对象槽位 的槽位
  // 3. 同一 authorId 复用首次分配；anon:* 视为不同作者
  // 4. 槽位不够时允许复用，但仍遵守第 2 步的两条约束
}
```

纯函数，单元测试覆盖相邻同色为 0（PRD 12.6）。

---

## 8. 外部服务适配

### 8.1 `llm-gateway`

```ts
export interface LlmGateway {
  generateStructured<T>(req: {
    task: 'select' | 'translate' | 'verify' | 'review' | 'langdetect';
    taskId: string;                  // ephemeral_task_id，不是 userId
    schema: z.ZodType<T>;
    promptRef: string;               // 'select@1.3.0'
    vars: Record<string, string>;    // 受信变量（目标语言等）
    untrusted: { ref: string; text: string }[];
  }): Promise<{ value: T; usage: Usage; vendor: string; model: string; latencyMs: number }>;
}
// 原始用量：按渠道实际计价口径，原样取自厂商响应，不换算（§9）
export type Usage = { channel: string; failoverFrom?: string; items: { unit: Unit; qty: number }[] };
```

| 组件                   | 职责                                                                                                                                                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TaskRouter`         | 读 `routing/<region>.yaml`：每个任务的主 / 备厂商、模型、温度、超时、重试                                                                                                                                                                   |
| `PromptRenderer`     | 加载 `prompts/<task>/<ver>.md`；生成本次请求的随机边界标记（16 字节 hex）；把 `untrusted` 逐条包裹为 `<data-{nonce} ref="…">…</data-{nonce}>`；系统提示声明边界内不是指令                                                             |
| `ProviderAdapter`    | 基于 Vercel AI SDK 的 provider：国内豆包（方舟）、通义千问（百炼）以 OpenAI 兼容接口接入；海外 Anthropic（ZDR 组织）或 Amazon Bedrock、Google Vertex                                                                                          |
| `CircuitBreaker`     | 每厂商：连续 5 次失败或 1 分钟错误率 > 50% 打开，30 s 后半开探测                                                                                                                                                                              |
| `ConcurrencyLimiter` | Redis `vendor:sem:{vendor}` 全局并发上限                                                                                                                                                                                                    |
| `UsageRecorder`      | 从厂商响应提取各计价单位的原始用量（输入 / 输出 Token、万字符、语音 Token、音频秒），交给 `billing.settleCall`（§9.2）写入 `vendor_usage` 与 `vendor_usage_items`；单价取 `config/vendors/pricing/<region>.yaml`，与测试台架同一来源 |

禁止：调用批处理接口、文件上传接口；在 schema 中放用户数据；在请求中携带 `userId`、邮箱、设备 ID。

### 8.2 `tts`

```ts
export interface TtsProvider {
  id: string;
  synthesize(req: {
    text: string; voiceId: string; emotion: Emotion; lang: string; sampleRate: 24000 | 48000;
  }, signal: AbortSignal): AsyncIterable<Uint8Array>;   // PCM 或厂商编码流
  usage(): Usage;   // 流结束后调用：按该厂商计价口径返回原始用量（字符 / 万字符、语音 Token 或音频秒）；厂商未返回时由 ffmpeg 实测音频秒补齐，并标注来源
}
```

| 组件                     | 职责                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VoiceTable`           | `voices/<region>.yaml`：`slot → { primary: {vendor, voiceId, gainDb}, backup: {…} }`；情绪到厂商参数的映射                                                 |
| `TtsRouter`            | 首包计时；超时 `abort` 主请求并切备用；记录切换事件                                                                                                            |
| `AudioPostProcessor`   | 以子进程调用 ffmpeg：输入流 → `volume=<gainDb>dB` → 真峰值限幅（≤ -1 dBTP）→ 嵌入隐式标识与水印（两区相同，主 PRD 9.3）→ AAC 单声道 → 输出 `.m4a` 缓冲 |
| `SegmentStore`         | 计算 `audioSha256`；按 `scope` 写入对应 bucket；生成签名 URL（public 10 min；private ≤ `T_priv_ttl`）                                                     |
| `UsageRecorder`（TTS） | 合并 `TtsProvider.usage()` 与 ffmpeg 实测时长，调用 `billing.settleCall`；容错切换时带 `failoverFrom = 主渠道`                                             |
| `SharedCache`          | `cacheKey = sha256(textSha256 \| voiceId \| emotion \| lang \| ttsModelVersion \| postprocVersion)`；只对 `PUBLIC` 查询与写入 `audio_cache_index`               |

厂商适配器：国内豆包语音合成（WebSocket 流式）、阿里云 CosyVoice；海外 ElevenLabs（流式，ZRM 需企业资格）、Google Cloud TTS 或 Azure Speech。适配器只负责协议，不做业务判断。

### 8.3 其他外部

| 外部     | 模块                  | 说明                                                                            |
| -------- | --------------------- | ------------------------------------------------------------------------------- |
| 内容审核 | `moderation`        | 见 §5.8                                                                        |
| 邮件     | `auth`              | 验证码邮件；模板不含追踪像素                                                    |
| Apple    | `auth`、`billing` | JWKS、令牌接口、App Store Server API                                            |
| 对象存储 | `platform/storage`  | 统一走 S3 兼容 API（AWS SDK v3 `@aws-sdk/client-s3`），OSS 使用其 S3 兼容端点 |
| KMS      | `platform/kms`      | 阿里云 KMS / AWS KMS；DEK 解包结果在进程内 LRU 缓存 5 分钟                      |

---

## 9. 配额与计费实现（统一额度池，两层计量，主 PRD 11.2）

### 9.1 两层模型

| 层                       | 记录什么                                                                                                                                                                                                                                    | 来源                                                                                             | 表                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 底层：原始用量与渠道成本 | 每次厂商调用的渠道（区域 × 厂商 × 模型 × 线路）、各计价单位的原始用量（`in_tokens`、`out_tokens`、`cached_in_tokens`、`chars_10k`、`speech_tokens`、`audio_s` 等，一次调用可有多项）、渠道单价版本、成本（本区币种，微单位） | 厂商响应中的 usage 字段；音频时长取 ffmpeg 实测；单价取 `config/vendors/pricing/<region>.yaml` | `vendor_usage`（调用级）、`vendor_usage_items`（计价单位级） |
| 用户侧：折算与核销       | 每个计价单位的折算点数、费率系数版本、余额变更                                                                                                                                                                                              | 系数取 `config/credit-rates/<region>.yaml`（账期开始时固定到 `quota_balances.rate_version`） | `quota_ledger`、`quota_balances`                             |

两层以 `usage_id` 一对一关联：每条用户扣减都能追溯到一次厂商调用的原始用量与成本；不计入额度的调用（机审、安全检查、台架）只写底层、不写 `quota_ledger`。点数以「毫点」整数存储（1 点 = 1000 毫点，`*_mc`），成本以微单位整数存储。

### 9.2 原子核销（现行，`modules/quota/ledger-service.ts`）

`QuotaService.settleCall(input: SettleCallInput)` 在一个事务内完成：按 `idempotencyKey` 查重 → 写原始用量与成本（`vendor_usage`）→ 按本期系数折算 → 写流水（`quota_ledger`）并更新余额（`quota_balances`）。返回 `duplicated`、`remainingMc`、`quotaExhausted`、`deltaMc`、`costMicros` 等。

`SettleCallInput` 主要字段：`idempotencyKey`、`ephemeralTaskId`、`userId`（不计入额度的调用为空）、`billingPeriodKey`、`callerSource`、`regionCode`、`stage`、`seq`、`channel`、`cacheDomain`、`isSameAccountReplay`、`isOfficialSample`、`providerId`、`modelId`、`failoverFrom`、`metrics`（原始用量）。

- **调用点（现行）**：只有 `stream-coordinator` 在每句合成后调用，幂等键 `${ephemeralTaskId}:tts:${utteranceSeq}`。文本生成、翻译阶段的核销**尚未接入**（早期设计要求每次调用返回后结算，流式文本生成在流结束时按最终 usage 结算一次）。
- **实时**：结算结果经 `metering_checkpoint`（`remaining_mc`、`delta_mc`）推送；余额耗尽发 `quota_exhausted_handover` 并停止后续合成（软着陆，主 PRD 11.2）。
- **容错不加价**：通过 `failoverFrom` 按主渠道等价折算取较低值（要求来自主 PRD U19，台架 G13 校验；具体计算未逐项核实）。
- **一致性**：同一账户的核销在事务内锁定余额行串行执行；幂等键唯一防重复。每日对账任务 `billing-reconcile` 为设计（未实施）。

### 9.3 规则

| 规则           | 实现                                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 计量口径       | 以厂商账单口径为准，不做单位换算；厂商新增计价单位时先加 `Unit` 枚举与价格配置，再加系数                                                                                       |
| 倍速           | 语音合成的音频时长按 1.0× 生成结果计；客户端倍速不影响                                                                                                                          |
| 不计入         | 机审、安全检查、提示音、样帖、服务端确认故障后的本机朗读：`billable = false`，只写底层                                                                                         |
| 复听免费       | 客户端本地命中不发请求；云端 `PRIVATE` 切片在 `T_priv_ttl` 内重下载不重新合成、不扣减                                                                                        |
| 公共缓存命中   | 无厂商调用、无成本；按 D2 默认取该切片首次合成时的原始用量，以本账户档位的语音合成系数折算，`stage = cache_hit`；`flags.yaml` 中 `quota.chargeSharedCacheHit` 可关闭       |
| 退还           | 服务端确认的完整性失败单元：该单元翻译与语音合成的 `quota_ledger` 写反向 `refund`（文本生成不退）；服务端确认的任务失败：该任务全部扣减写反向 `refund`；底层用量与成本不改 |
| 软着陆与负余额 | 发起前只检查余额 > 0；结算后余额可为负；本期保留负值、下期不追扣（主 PRD U18）                                                                                                   |
| 系数版本       | 账期开始时固定 `rate_version`；系数变更从下一账期生效；用户可感知的上调提前 30 天通知（主 PRD U20）                                                                            |
| 账期           | `quota-period` 每小时检查到期账期并发放下一期，同时固定新一期的 `rate_version`；`T_quota_reset` 口径由 `quotas.yaml` 配置（D5）                                          |
| 毛利           | 后台按 `usage_id` 关联两层，计算各渠道、各类别的「成本 ÷ 折算点数」                                                                                                           |

---

## 10. 认证与安全实现

### 10.1 令牌

| 令牌          | 形式                                                                         | 有效期              | 存储                                                 |
| ------------- | ---------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------- |
| access token  | ES256 JWT：`sub`、`sid`、`region`、`tier`、`iat`、`exp`、`kid` | 15 min              | 客户端 Keychain                                      |
| refresh token | 32 字节随机，base64url                                                       | 30 天，每次刷新轮换 | 服务端只存 SHA-256；客户端 Keychain                  |
| `k_sess`    | 32 字节随机                                                                  | 与会话同生命周期    | 服务端用用户 DEK 加密存 `sessions.session_key_enc` |

旧 refresh token 被重用 → 吊销整个 `family_id`。

### 10.2 App Attest

- `attest/verify`：验证证书链到 Apple App Attest 根证书、`rpIdHash = SHA256(teamId.bundleId)`、`counter = 0`、`challenge` 匹配；保存公钥与 `keyId`。
- assertion：验证签名与 `counter` 单调递增；`clientDataHash = SHA256(method | path | bodySha256 | ts)`。
- 开发环境可用开关放行模拟器；生产失败的设备记 `devices.risk_flag` 并在后台风控页可见。

### 10.3 请求签名

```text
string_to_sign = METHOD \n PATH \n CANONICAL_QUERY \n X-Ts \n X-Nonce \n hex(SHA256(rawBody))
X-Sig          = base64url(HMAC-SHA256(k_sess, string_to_sign))
```

时间窗 ±300 s；`SET nonce:{sid}:{nonce} 1 EX 600 NX`；`crypto.timingSafeEqual` 比较。

### 10.4 字段加密

`platform/crypto/field.ts`：AES-256-GCM，`iv` 12 字节随机，存储格式 `v1 | iv | ciphertext | tag`；DEK 由 `platform/kms` 按用户解包并缓存。加密字段（现行 schema）：`users.email_enc`、`sessions.session_key_enc`。早期设计中的 `auth_identities.provider_refresh_enc` 与单元明文、译文加密列在现行 schema 中不存在；`platform/crypto/` 目录也不存在，字段加密的现行实现位置未核实。

---

## 11. 数据与缓存

### 11.1 表（现行，`src/platform/db/schema.ts`）

`users`、`user_keys`、`sessions`、`quota_balances`、`vendor_usage`、`quota_ledger`、`stream_sessions`、`cache_index`、`erasure_receipts`、`audit_subjects`、`admin_audit_log`、`user_preferences`；迁移在 `apps/server/drizzle/`。早期设计的 `jobs`、`job_units`、`job_segments` 不存在：会话进度在 `stream_sessions`（§5.4），脚本与切片以内容寻址存于 `cache_index` 与对象存储，服务端不落单元明文表。数据访问统一经 `ServerDatabasePort`（`platform/db/uow.ts`），内存与 Postgres 两种实现由双后端契约测试保证一致。

### 11.2 Redis Streams（目标拆分，未实施，依赖 D-D）

早期设计用 Redis Streams 在 `bff`、`orchestrator`、`audio-worker` 之间分发任务与事件（含快轨 Stream）。现行实现为单进程内同步流水线，不使用 Streams；Redis 现用于限流、防重放 nonce（`nonce:{scope}:{nonce}`）与合成单飞锁（`sf:{cacheKey}`）。横向拆分时再按本节重新设计，消息中不放正文的要求保持不变。

### 11.3 限流

| 规则        | 键                                                       | 实现                                                                                                                                |
| ----------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `R_daily` | `rl:daily:{accountScopeHash}:{yyyymmdd}`（`platform/redis/rate-limit.ts`） | 超限错误码 `DAILY_FUP_EXCEEDED`；计数对象应为流式编排的新会话受理与重生成，`resetAt` = 归属区次日 0 点（主 PRD 11.2）。限流器已实现，尚未接入 `bff` 的编排路由（实现未核实） |
| 用户令牌桶  | `rl:tb:{namespace}:{subjectKey}`                       | Lua 令牌桶：容量与速率来自 `quotas.yaml`                                                                                          |
| IP 令牌桶   | `rl:tb:ip:{ip}`                                        | 同上（认证接口）                                                                                                                    |
| 验证码冷却  | `otp:cd:{emailHash}`                                   | `SET NX EX 120`                                                                                                                   |

### 11.4 BullMQ 队列（目标，未实施，依赖 D-D）

现行代码没有 BullMQ 与定时任务。下表为目标设计，D-D 落地时按此建队列；`job-text-purge` 已删除（没有 `job_units` 明文表需要清理）。

| 队列 | 调度 | 用途 |
| --- | --- | --- |
| `deletion` | 事件触发 | 注销工单 |
| `private-sweeper` / `cache-gc` | 每 1 min / 每日 | 私有缓存与过期缓存清理（现有 `DualDomainCacheRepository.evictExpired()`，调用方未核实） |
| `quota-period` | 每 1 h | 账期滚动（现有 `period-scheduler.ts`，目前按请求调用） |
| `store-reconcile` | 每日 | App Store 对账 |
| `partition-maint` | 每月 | 分区维护 |

---

## 12. 错误处理

```ts
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,          // packages/contracts
    readonly status: number,
    readonly detail?: string,
    readonly retryable = false,
  ) { super(code); }
}
```

| 场景                | 处理                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| 校验失败            | `AppError('VALIDATION_FAILED', 400)`；`detail` 只写字段路径，不回显内容                                    |
| 厂商超时 / 5xx      | `llm-substrate` 熔断、`tts-substrate` 对冲与切备用；全部失败 → 以 `stream_error` 结束流（错误码见 `ErrorCodeSchema`，具体映射未逐项核实） |
| 机审拦截            | 被拦截的单元从计划中移除；主帖或全部单元被拦截 → `stream_error`（`COMPLIANCE_BLOCKED` 等，§7.1）      |
| Stream 消息处理异常 | 目标拆分后适用（§11.2）：不 ACK 等待重投，超过 3 次写死信并告警                       |
| 未知错误            | `INTERNAL`，上报 Sentry（已脱敏），返回 `traceId`                                                          |

---

## 13. 可观测性

### 13.1 日志

pino JSON；`redact.paths` 固定包含：`req.body`、`req.headers.authorization`、`req.headers.cookie`、`*.cleanText`、`*.text`、`*.translatedText`、`*.url`、`*.email`、`*.identityToken`、`*.refreshToken`。每条日志带 `traceId`、`taskId`、`region`、`role`。

### 13.2 指标（OpenTelemetry Metrics；目标，未实施）

现行服务端未接入 OpenTelemetry 指标。下表为目标清单，指标名沿用早期设计，实现时按流式会话命名（例如以 `stream_` 替代 `job_` 前缀）并同步本表。

| 指标名                                            | 类型      | 维度                    |
| ------------------------------------------------- | --------- | ----------------------- |
| `http_server_duration_ms`                       | Histogram | route、status           |
| `job_ttfa_ms`                                   | Histogram | branch、cacheHit        |
| `job_state_total`                               | Counter   | state                   |
| `job_degraded_total`                            | Counter   | reason                  |
| `stream_lag`                                    | Gauge     | stream                  |
| `vendor_latency_ms`                             | Histogram | vendor、task、firstByte |
| `vendor_errors_total`                           | Counter   | vendor、task、kind      |
| `tts_fallback_total`                            | Counter   | from、to                |
| `translate_verify_fail_total`                   | Counter   | field                   |
| `shared_cache_hit_ratio`                        | Gauge     | — （`η_pub`）       |
| `quota_debit_mc_total`                          | Counter   | tier、category          |
| `vendor_cost_micros_total`                      | Counter   | region、channel         |
| `billing_reconcile_mismatch_total`              | Counter   | kind（balance / cost）  |
| `cost_micros_total`                             | Counter   | vendor、task            |
| `deletion_pending` · `deletion_oldest_age_s` | Gauge     | —                      |
| `private_segment_max_age_s`                     | Gauge     | —                      |
| `ws_connections`                                | Gauge     | —                      |

### 13.3 追踪

目标：横向拆分后 `traceparent` 随跨进程消息续接（§11.2）；外部调用 span 只带厂商、模型、字节数、耗时属性。

---

## 14. 构建与部署

### 14.1 镜像

同一 Dockerfile 产出 `server`（bff / orchestrator / admin-api）与 `server-audio`（带 ffmpeg），见《技术选型分析》的「完整技术架构」标签页13.1。非 root、只读根文件系统、`tini` 作为 PID 1。

### 14.2 健康检查

| 端点             | 语义                                           |
| ---------------- | ---------------------------------------------- |
| `GET /healthz` | 进程存活（不查依赖）                           |
| `GET /readyz`  | 数据库、Redis 可达，配置包已加载，未处于停机中 |

非 HTTP 角色在 9464 端口提供 `/metrics` 与同样的两个端点。

### 14.3 优雅停机

1. `/readyz` → 503，负载均衡摘流。
2. `bff`：向全部 WS 发 `reconnect`，等待 5 s 后关闭。
3. `orchestrator` / `audio-worker`：停止读取新消息，完成手上的步骤或切片（上限 30 s），未完成的消息不 ACK，由其他实例接管。
4. 关闭数据库与 Redis 连接，退出。

### 14.4 伸缩

| 角色             | 最小 / 最大实例（生产初始） | 指标                                       |
| ---------------- | --------------------------- | ------------------------------------------ |
| `bff`          | 2 / 20                      | CPU 60%、SSE 并发连接数                  |
| `orchestrator` | 2 / 20（目标拆分）          | 队列积压（D-D）                            |
| `audio-worker` | 2 / 40（目标拆分）          | 队列积压（D-D）、CPU                       |
| `admin-api`    | 1 / 2                       | 固定                                       |

---

## 15. 测试

| 层            | 工具                               | 重点                                                                                                                    |
| ------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 单元          | Vitest                             | `assignVoices`、`select` 输出校验、TTS 输入规范化、签名、令牌桶、`version` 与 `cacheKey` 计算、配额规则         |
| 黄金向量      | Vitest                             | 服务端摘要重算与 `canonical-spec` 一致                                                                                |
| 集成          | Vitest + Testcontainers（`tests/int/*.int.ts`） | `ServerDatabasePort` 双后端契约、账本幂等（同一 `ephemeral_task_id:tts:utterance_seq` 只核销一次）、会话 CAS、注销全流程、App Store 通知去重 |
| 厂商 Mock     | `src/test/vendors/`              | 录制 / 回放模式；可注入延迟、错误、挂起，用于熔断与切备用测试                                                           |
| 契约          | 脚本                               | `contracts:check`：`generated/converged-v3.openapi.json` 与 zod 一致；SSE 事件新旧版本兼容                         |
| 端到端 / 门禁 | 测试台架（见 `testbench.md`） | PRD 12                                                                                                                  |
| 压测          | k6                                 | REST + SSE，厂商为 Mock                                                                                                 |

---

## 16. 依赖库

| 用途         | 库                                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP / SSE   | `hono`、`@hono/node-server`；`@hono/zod-openapi`（D-H，未引入）                                                                   |
| 校验         | `zod`（来自 `packages/contracts`）                                                                                                  |
| 数据库       | `drizzle-orm`、`drizzle-kit`、`postgres`                                                                                          |
| Redis / 队列 | `ioredis`、`bullmq`                                                                                                                 |
| 对象存储     | `@aws-sdk/client-s3`、`@aws-sdk/s3-request-presigner`                                                                               |
| KMS          | `@alicloud/kms20160120`（cn）、`@aws-sdk/client-kms`（intl），由 `platform/kms` 屏蔽差异                                          |
| JWT / JWS    | `jose`                                                                                                                                |
| Apple        | App Store Server Library（Node 官方）；App Attest 验证使用 CBOR 解码库 + `node:crypto`                                                |
| AI           | `ai` 及 provider 包（`@ai-sdk/anthropic`、`@ai-sdk/amazon-bedrock`、`@ai-sdk/google-vertex`、`@ai-sdk/openai-compatible` 等） |
| HTTP 客户端  | `undici`                                                                                                                              |
| 并发         | `p-limit`                                                                                                                             |
| 日志 / 追踪  | `pino`、`@opentelemetry/sdk-node`、`@opentelemetry/auto-instrumentations-node`                                                    |
| 错误上报     | `@sentry/node`                                                                                                                        |
| ID           | `uuid`（v7）                                                                                                                          |
| 测试         | `vitest`、`testcontainers`                                                                                                          |

---

## 17. `apps/server/AGENTS.md` 要点

1. 契约先行：改 `packages/contracts` → `pnpm contracts:gen` → 路由测试 → 实现。
2. 模块边界：只能 import 其他模块的 `index.ts`；只写本模块拥有的表。
3. 集成测试使用 Testcontainers 的真实 PostgreSQL / Redis，不 mock 数据库。
4. 涉及 Stream、队列、账本的改动必须附带「重复投递」与「处理中崩溃」测试。
5. 迁移只用 `drizzle-kit generate` 生成；已发布迁移不得修改；遵守先扩后缩。
6. 红线：不记录正文、URL、Cookie、邮箱；不把 `userId` 传给外部厂商；不调用厂商批处理或文件接口；不在结构化输出 schema 中放用户数据；不新增客户端可调用的免扣接口。
7. 修改 `config/prompts` 必须跑完整 promptfoo 套件；不得为单条用例调整提示词。
8. 需人工审阅的路径：`modules/auth`、`modules/quota`、`modules/billing`、`modules/deletion`、`platform/crypto`、`platform/kms`、`drizzle/`。

---

## 18. 业务闭环增补（PRD 闭环评审，2026-11-26）

本节落实《业务闭环评审》对后端的要求，对应《管理后台 PRD》v1.1 与《测试台架 PRD》v1.1。标注「待 Dxx」的规则在决策前按默认实现。

### 18.1 运行时开关覆盖层（评审 F08）

| 项       | 设计                                                                                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 白名单   | `config/flags.yaml` 中标注 `runtime: true` 的开关及其允许取值；增减白名单走正常配置发布                                                                              |
| 存储     | 表 `runtime_flag_overrides(key, value, expires_at, set_by_subject, reason, created_at, cleared_at)`，只追加；当前值 = 最新一条未过期且未清除的记录                     |
| 读取顺序 | 未过期覆盖值 > 配置包默认值；`platform/config` 统一提供 `flag(key)`                                                                                                  |
| 生效     | `admin-api` 写入后发布 Redis Pub/Sub `flags:changed`；各实例 5 s 内重新加载，写入 `flags:ack:{instance}`（TTL 10 min），后台据此显示生效确认；兜底每 30 s 轮询一次 |
| 到期     | 每分钟任务 `flag-expiry` 发现到期记录后广播 `flags:changed`                                                                                                          |
| 客户端   | 「停用站点规则」「暂停受理」经 `GET /me` 的 `flags` 下发，客户端启动与回到前台时读取                                                                                 |
| 新错误码 | `SERVICE_PAUSED`（503，暂停受理）、`BRANCH_DISABLED`（跨语种分支关闭）、`SITE_RULE_DISABLED`                                                                       |

### 18.2 无内容诊断事件与完整性退还（评审 F03、F04）

- `POST /v3/diagnostics/events`（`client_diagnostics_batch`）：Bearer，批量 1–100 条；`ClientDiagnosticEventItemSchema` 为严格对象，未知字段拒绝。`kind` ∈ `CAPTURE_RESULT`、`INTEGRITY_RESULT`、`PLAYBACK_PROGRESS`、`FALLBACK`；公共字段 `event_id`、`occurred_at_epoch_ms`、`result_code`，可选 `site_rule_id`、`duration_ms`、`foreground`、`ephemeral_task_id`、`unit_seq`、`progress_bucket_pct`（25 / 50 / 75 / 100）、`playback_source`（`CLOUD_TTS` / `LOCAL_TTS`）。
- 收到完整性不符（`INTEGRITY_RESULT`）后的要求（主 PRD 11.2.2）：用 `cache_index.server_text_sha256` 与切片元数据复核；服务端侧也不一致 → 为该单元的翻译与语音合成扣减各写一条反向退还（文本生成不退），原因 `integrity_server_confirmed`，幂等键 `refund:{ephemeral_task_id}:{stage}:{seq}`，并告警；仅客户端侧不一致 → 计入指标并告警，不自动退还。**未实施**：现行 `diagnostics-ingest-service.ts` 只做计数，未见复核与退还逻辑。
- 诊断事件只进指标与聚合表，不落原始事件日志；`ephemeral_task_id` 关联保留期同流式会话。

### 18.3 支持码（评审 F01）

`support_code = base32(HMAC-SHA256(k_support, userId))` 取前 10 位，存 `users.support_code`（唯一索引，冲突时追加 2 位）；`GET /me` 返回。`k_support` 存 KMS，不可由支持码反推用户 ID。

### 18.4 投诉举报与数据导出（评审 F16、F19）

| 路由 | 说明 |
| --- | --- |
| `compliance_complaint_submit`（`POST /v3/compliance/complaints`，HMAC v3，仅 cn） | `{ category, task_id?, description? }`（`description` ≤ 500 字符）；返回编号 |
| `compliance_complaints_list`（`GET /v3/compliance/complaints`） | 本人投诉列表与处理状态 |
| `account_data_export_create`（`POST /v3/account/data-exports`，HMAC v3） | 同一账户同时只能有一个进行中的请求 |
| `account_data_export_latest`（`GET /v3/account/data-exports/latest`） | 最近一次导出的状态 |
| `account_data_export_download`（`GET /v3/account/data-exports/:exportId/download`） | 下载本人导出包（`application/octet-stream`） |

导出文件写入私有 bucket `exports/{userId}/{id}.json`，生命周期规则 7 天删除；内容为账户信息、订阅状态、配额流水、保留期内流式会话元数据、设备列表（与 `erasure/data-export-service.ts` 的对应关系未逐项核实）。

> **工程落地状态登记（2026-11-27，归口《04 测试台架架构设计》§15）**：
>
> - **已落地**：支持码生成与后台查账（§18.3）、管理端国内投诉受理队列与公共缓存下架联动（`apps/server/src/modules/ops-closure/complaints-service.ts`）。
> - **已挂载（2026-11-29 核对）**：客户端投诉提交与查询、个人数据导出的创建、查询与下载均已在 `packages/contracts/src/routes.ts` 声明并由客户端网关挂载（路由见上表）。测试台架门禁 G14、G5 对应子项的状态需按此更新。

### 18.5 订阅事件处理规则（评审 F06，D11）

`modules/billing/rules.ts` 实现主 PRD 11.4 表（来源为《业务闭环评审》§4.2 R4，两者内容相同，以主 PRD 为准）；每条事件处理记录写入 `subscription_events.rule_version`、`tier_before`、`tier_after`、`quota_before_mc`、`quota_after_mc`、`effective_at`，供后台 ADM-SUB-04 展示。处理失败的事件进入 `billing-reprocess` 队列，后台可手动重试。

### 18.6 保留期任务（评审 F20，D12）

BullMQ 每日任务 `retention-sweep` 按主 PRD 9.5 表删除到期数据（任务本身未实施，依赖 D-D）：过期流式会话与私有缓存（`stream_sessions.expires_at`、`cache_index.expires_at`；早期设计的单元加密文本表不存在）、会话元数据（90 天，删除前先聚合）、配额账本与订阅事件（账期结束后 13 个月）、投诉记录与事件记录（365 天，§21）、数据导出文件（7 天，由对象存储生命周期规则执行，§18.4）。私有音频切片由对象存储生命周期与播完删除执行（$T_{\text{priv\_ttl}}$），应用日志由日志服务按 30 天过期，国内生成安全审计日志在独立存储中按法定期限过期，均不经此任务。保留期取值来自配置 `retention.*`（§21），不写死在代码中。

### 18.7 注销步骤补全与审计假名化（评审 F18）

- 后台审计从一开始就不写用户 ID，而写 `subject_ref = HMAC(k_audit, userId)`；映射表 `audit_subjects(subject_ref, user_id)` 单独存放。注销时删除映射行，审计记录无需更新即与用户脱钩，审计表保持只追加。
- 注销流程新增步骤：`anonymize_ledger`（配额账本与订阅事件删除或把用户列置空）、删除流式会话（现行 `account-erasure-service.ts` 调用 `deleteStreamSessionsByAccountScopeHash`）、`unlink_audit_subject`。
- 国内区：生成安全审计日志按法定期限留存至到期，不在注销流程中删除；工单记录该说明。

---

## 19. 后台内部闭环增补（《管理后台 PRD》v1.2）

### 19.1 告警与事件

| 项         | 设计                                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 告警来源   | 各模块调用 `alerts.raise({ type, severity, objectRef, dedupKey })`；`dedupKey` 相同且未关闭时只累加计数                                                                                                                  |
| 存储       | `admin_alerts(id, type, severity, object_ref, dedup_key, count, routed_role, status, ack_by, ack_at, closed_by, closed_at, conclusion, note, incident_id)`                                                                 |
| 路由与推送 | `routed_role` 按类型表决定；BullMQ `alert-notify` 推送到 `system_settings.notify_channels`（邮件或 Webhook），内容只含类型、对象 ID、后台链接                                                                          |
| 升级       | 每分钟任务 `alert-escalate`：超过 `T_ack` 未确认的改派 `owner` 并再次推送                                                                                                                                              |
| 事件       | `incidents(id, level, started_at, ended_at, summary, impact_tasks, impact_users, compensation_note, postmortem_url, status)`；`incident_links(incident_id, kind, ref)`，`kind` ∈ 告警 / 开关 / 回滚 / 批量补偿 / 审计 |
| 自动关联   | 存在进行中的事件时，运行时开关、配置回滚、批量补偿写入 `incident_links`；多个进行中事件时由操作页选择                                                                                                                      |
| 影响估算   | 按事件时间窗与降级原因、厂商，在 `stream_sessions` 与 `vendor_usage` 中聚合会话数与去重账户数，供关闭时人工确认（未实施）                                                                                                   |

### 19.2 批量补偿

`POST /admin/incidents/:id/batch-compensations/preview` 返回圈定条件下的用户数、人均与总点数；`owner` 确认后入队 `batch-compensate`，逐用户写 `quota_ledger`（类型 `compensation`，幂等键 `bc:{batchId}:{userId}`），结果汇总回写事件。

### 19.3 公共缓存治理

- 禁止名单 `shared_cache_denylist(content_key, reason, source, external_ref, created_by_subject, created_at, removed_at)`；`content_key` 即公共缓存键中的文本摘要部分，不含文本。
- 下架：按任务查出其全部公共缓存切片键 → 删除对象存储中的切片 → 删除 Redis 中的缓存索引 → 写入名单；`audio-worker` 写入公共缓存前、`bff` 命中公共缓存前都检查名单（名单在 Redis 中有一份集合副本）。
- `T_purge` 内全部不可命中：删除索引是同步的，CDN 不缓存私有与公共切片的签名 URL，因此无需 CDN 刷新。

### 19.4 门禁证明验签

配置包与样帖包上传、配置发布时，`admin-api` 用随配置分发的台架公钥验证门禁证明：签名、`subject`（版本）、`regions`、`issuedAt`；证明中的 `waivers` 原样展示。验签失败拒绝发布。

### 19.5 后台账号

- 恢复码：初始化时生成 10 个一次性恢复码，只存 `argon2id` 哈希；恢复码登录得到的会话只允许调用 Passkey 注册接口，注册成功后作废全部旧恢复码并生成新码，触发全员告警。
- 引导重置：`pnpm admin:bootstrap-owner --region <r>` 只能在基础设施内网以云账号最高权限运行，写审计。
- 季度复核与休眠停用：每日任务 `admin-dormant`。

### 19.6 经营指标

每小时任务 `biz-metrics-rollup` 把档位分布、订阅流转、拦截层转化、配额使用分位、每活跃账户成本聚合到 `biz_metrics_hourly`；后台只读聚合表，不读明细。

---

## 20. iOS 客户端闭环增补（《iOS 客户端 PRD》v1.1）

| 项               | 设计                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 版本门控         | `clientVersionGuard`（§4.1 钩子第 3 步）读取 `X-Client-Version`：低于 `config/clients.yaml` 中 `minSupportedVersion` 的请求返回 426 `CLIENT_TOO_OLD`（只有 `GET /me` 例外，用于下发版本要求；强制升级时客户端弹窗常驻，不再调用其他接口）；`GET /me` 同时返回 `minSupportedVersion` 与 `recommendedVersion` |
| `GET /me` 扩充 | `supportCode`、`quota{remainingMc, grantedMc, resetAt, rateVersion}`（统一额度池，毫点）、`dailyLimit{remaining, resetAt}`、`flags`（仅客户端相关的运行时开关）、`minSupportedVersion`、`recommendedVersion`                                                                                                       |
| 样帖接口         | `GET /samples?lang=`：返回本区已上线样帖（来自管理后台上传的台架签名样帖包），含脚本、单元摘要、音频签名 URL 与音频摘要；无匹配语种回退到本区默认语种                                                                                                                                                                        |
| 审核演示账号     | `config/review-accounts.yaml` 列出演示邮箱的哈希与密钥管理中固定验证码的引用；`modules/auth` 只在生产区对这些邮箱接受固定验证码；每次使用写审计并限频（每小时 ≤ 10 次）；演示账号的档位与额度在配置中设定                                                                                                                 |
| 会话吊销         | 刷新令牌被吊销时返回 `AUTH_REVOKED`，客户端据此执行退出登录清理                                                                                                                                                                                                                                                              |

## 21. 待确认项默认值的配置落点（架构 00 D16）

各 PRD 待确认事项未决时取「未决前的默认」。服务端涉及的默认值全部写入配置（文件清单见 00 §5），不在代码中写死；确认结论只改下表配置，并在 ADR 中记录。

| 位置                                                         | 键                                                                            | 默认值                                                                                             | 来源                      |
| :----------------------------------------------------------- | :---------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- | :------------------------ |
| `config/credit-rates/<region>.yaml`                        | 费率系数（渠道 × 计价单位）                                                  | 锚定标准语音合成主渠道 60 s ≈ 1000 mc，其余待精算（主 PRD U15）；同类同档渠道差异 ≤ 10%（U19）   | 主 PRD 11.2、U15、U19     |
| `config/vendors/pricing/<region>.yaml`                     | 渠道单价（渠道 × 计价单位，本区币种）                                        | 按厂商合同                                                                                         | 评审 F25                  |
| `config/quotas.yaml`                                       | `reset`                                                                     | `calendar_month`（归属区时区每月 1 日 0 点）                                                     | 主 PRD U2；后台 Q3；00 D5 |
| 同上                                                         | `sharedCacheCharge`                                                         | `by_duration`                                                                                    | 主 PRD U3；00 D2          |
| 同上                                                         | `lowQuotaWarning`                                                           | `false`                                                                                          | 主 PRD U13                |
| 同上                                                         | `negativeBalance`                                                           | `keep_in_period_no_carryover`                                                                    | 主 PRD U18                |
| 同上                                                         | `chargeModeration`                                                          | `false`                                                                                          | 主 PRD U17                |
| 同上                                                         | `compensation.maxPerGrantPoints` · `maxDailyPoints` · `batchTotalCap` | `60` 点 · `600` 点（每个后台账号每日）· `null`（不设）                                     | 后台 Q1、Q17              |
| `config/compliance/cn.yaml`                                | `explicitMark`                                                              | `audio_intro`                                                                                    | 主 PRD U4；台架 Q8        |
| 同上                                                         | `complaint.slaDays` · `complaint.categories`                             | `15` · `illegal, infringement, synthetic_mark, other`                                         | 主 PRD U5、9.6；后台 Q10  |
| 同上                                                         | `realName`                                                                  | `false`                                                                                          | 主 PRD U7                 |
| `config/privacy.yaml`                                      | `deletion.slaHours` · `dsr.slaDays`                                      | `24` · `30`（两区）                                                                           | 主 PRD U8、U9；后台 Q11   |
| 同上                                                         | `diagnostics.default`                                                       | `on`（可关闭）                                                                                   | 主 PRD U10；iOS Q9        |
| 同上                                                         | `retention.*`                                                               | 主 PRD 9.5 表；投诉与事件记录 `365d`                                                             | 主 PRD U12；后台 Q13、Q18 |
| `config/regions.yaml`                                      | `<region>.storefronts`                                                      | `cn: [CHN]`；`intl`：除 `CHN` 以外的全部店面；登录时缺少 `storefront` 不拦截               | 主 PRD U14；iOS Q10       |
| `config/ops.yaml`                                          | `rollout.autoRollback`                                                      | `minJobs: 200`；`ttfaP95Delta: +15%`；`degradeRateDelta: +2pp`；`integrityFailDelta: +2pp` | 后台 Q4                   |
| 同上                                                         | `risk.usageAnomalyMultiplier`                                               | `5`                                                                                              | 后台 Q5                   |
| `config/clients.yaml`                                      | `dailyLimitDisplay`                                                         | `on_limit_only`                                                                                  | iOS Q5                    |
| `config/review-accounts.yaml`                              | 演示账号与固定验证码引用                                                      | 启用                                                                                               | iOS Q4                    |
| 后台「系统设置」初始值（ADM-SYS-01，存数据库，不在配置包中） | 告警确认时限 · 值班渠道                                                      | 紧急 15 / 一般 240 分钟 · 邮件，接收人为 `owner`                                                | 后台 Q14、Q15             |

---

## 附录 A：L1–L4 架构不变量、版本化滑动窗口、双域 DEK 擦除与毫点计量规格（收敛自原 Backend SDD）

## 2. 核心架构原则与总览

### 2.1 架构不变量

后端系统演进必须持续满足以下核心不变量：

* **底层管线唯一原则**：文本模型调用基座、语音模型调用基座与双域数据缓存层在系统内各自仅存在唯一权威实现。管理后台、研发测试台架、推荐流预热与正式客户端接口均必须通过统一业务编排管线接入底层能力，严禁任何外围入口绕过统一管线直连外部模型厂商或自行维护旁路缓存键。
* **职责严格正交原则**：规则型数据预处理（网页文本清洗、语音前防注入过滤）不属于大模型调用基座本体；缓存的物理隔离、加密落盘与擦除归属数据层，公私域裁决与回源调度归属编排层；模型基座仅聚焦协议适配、容灾熔断与原始用量采集。
* **对象标签强治理原则**：所有进入业务编排管线与模型基座的调用，必须携带由服务端应用接口层硬编码注入的封闭枚举来源标识（`caller_source`），严禁信任外部请求头或请求体自报来源；系统据此实现分渠道成本统计、监控分桶、熔断保护隔离与配额策略分流。
* **按角色进程隔离与生产默认闭环（Fail-Closed）**：正式客户端网关（`bff`）、管理端服务（`admin-api`）与测试运行器（`testbench-runner`）作为独立入口进程分离运行；正式 `bff` 在任何环境下均物理移除全部 `/v2/ops/*` 路由注册，仅持有受限类型接口 `ProductionOrchestrationPort`；生产环境启动时强制开启身份提供商验签与密钥完整度校验，缺失关键安全配置时直接拒绝启动。
* **双区域物理无共享原则**：`CN-Region`（中国大陆合规区，仅接境内合规备案模型与存储）与 `Global-Region`（海外合规区，强制企业级零数据留存 ZDR 协议）复用同构代码与镜像，但在数据库、Redis、对象存储、KMS 与观测后端上彻底物理隔离。

### 2.2 后端总体分层架构图

```mermaid
flowchart TD
  subgraph L1["L1 角色进程入口层 (按启动角色物理分离 · 服务端硬编码注入 caller_source)"]
    C_API["纯净客户端网关进程 (bff)<br/>仅 /v3/streams/* /v3/auth/* /v3/account/* /v3/feed/* /v3/onboarding/* /v3/billing/*<br/>物理零 /v2/ops/* 路由"]
    A_API["管理端角色进程 (admin-api · 零信任网关后)<br/>PostgreSQL admin_limited 角色<br/>配置灰度 / 推荐流预热 / 运维闭环"]
    T_API["独立测试台架运行器 (testbench-runner)<br/>仅限 APP_ENV=local 或 staging<br/>库级 PipelineHooks / 门禁与 JWS 证明"]
  end

  subgraph L2["L2 业务编排与预处理层 (唯一统一管线 · apps/server 导出 ./pipeline)"]
    PRE["采编规则预处理<br/>确定性清洗 / uint32_be 指纹 / 评论血缘"]
    FLOW["统一流程与版本化滑动窗口调度<br/>主帖优先并发 / controller_epoch / demand_revision"]
    CACHE_COORD["公私域裁决与回源编排<br/>语义缓存键 / Redis SingleFlight / Cache-Aside"]
    METER["统一毫点计量与额度池治理<br/>厂商原口径记账 / 毫点原子核销 / 跨账号公共缓存策略"]
  end

  subgraph L3["L3 纯模型调用基座 (TypeScript 双基座独立 · 静态红线禁 user_id)"]
    LLM_CORE["文本模型基座 (LLM Substrate)<br/>协议适配 / 顺序切备 / 熔断隔离 / 服务端规则兜底"]
    TTS_CORE["语音模型基座 (TTS Substrate)<br/>入口清洗重算 server_text_sha256 / 对冲竞速<br/>离线音色增益 + 单遍 -1 dBTP 限幅 + 双区水印 + AAC (.m4a)"]
  end

  subgraph L4["L4 云原生数据与双域加密缓存层 (PostgreSQL + Redis + 区域对象存储 + KMS)"]
    PUB_CACHE["PUBLIC 公共共享缓存域<br/>明文对象存储 / 公共译文与 AAC 切片 / denylist 下架"]
    PRIV_CACHE["PRIVATE 私有账号独享域<br/>绑定 account_scope_hash / 每用户 DEK AES-256-GCM / 注销销毁 DEK"]
    CORE_DB["账本与治理持久化 (PostgreSQL + Redis)<br/>账户与毫点账本 / user_keys / 分标签 vendor_usage / 签名配置"]
  end

  C_API -->|"受限生产能力接口 (ProductionOrchestrationPort)"| FLOW
  A_API -->|"运营受控接口 (admin_feed_*)"| FLOW
  T_API -->|"库级导入 ./pipeline + PipelineHooks"| FLOW
  T_API --> PRE
  PRE --> FLOW
  FLOW --> CACHE_COORD
  FLOW --> METER
  CACHE_COORD -->|"缓存未命中回源(仅传 ephemeral_task_id)"| LLM_CORE
  CACHE_COORD -->|"缓存未命中回源"| TTS_CORE
  LLM_CORE -->|"input_tokens / output_tokens"| METER
  TTS_CORE -->|"billed_chars / billed_tokens / audio_duration_ms"| METER
  CACHE_COORD --> PUB_CACHE
  CACHE_COORD --> PRIV_CACHE
  METER --> CORE_DB
  C_API -->|"DELETE /v3/account/erasure (销毁 DEK)"| PRIV_CACHE
  C_API -->|"DELETE /v3/account/erasure"| CORE_DB
```

---

## 3. 应用接口层、独立测试运行器与对象标签治理（L1）

### 3.1 角色进程分离与纯净生产网关（物理移除 `/v2/ops/*`）

应用接口层承担鉴权、区域路由校验、请求防篡改验签（HMAC 与防重放 Nonce）、参数 Schema 校验及对象标签注入，不直接承载核心合成或模型路由逻辑。为从编译期与部署期彻底杜绝研发调试参数误入生产客户端链路，系统取消在正式网关进程中通过环境变量动态开关 `/v2/ops/*` 的过渡做法，改为按启动角色物理分离进程入口：

* **纯净客户端网关进程（`bff`，`apps/server/src/entry/bff.ts`）**：
  * **物理移除全部 `/v2/ops/*` 路由注册**：无论 `NODE_ENV` 或其他环境变量如何配置，访问任意 `/v2/ops/*` 路径恒返回 `404`。
  * 仅持有受限类型接口 **`ProductionOrchestrationPort`**，类型定义中不存在自定义系统提示词、指定厂商 ID、强制音色覆盖、草稿凭证或跳过配额字段。
  * （过渡期兼容说明：在当前仓库完成 Phase 3 切流前，`apps/server/Dockerfile` 暂保留既有 `PCR_ENABLE_OPS_ROUTES=0` 静态门禁锚点。）
* **同仓管理端角色进程（`admin-api`，`apps/server/src/entry/admin-api.ts`）**：
  * 独立于 `bff` 部署在企业零信任网关后，仅使用受限数据库账号 `admin_limited`，承接配置包灰度发布、运行时应急开关、推荐流策展预热与客服运维闭环（详细契约归口 `docs/lld/admin-console.md`）。

### 3.2 对象标签（`caller_source`）规范

`caller_source` 必须为服务端封闭枚举，由各角色进程入口在构造内部调用上下文时**硬编码注入**，严禁从 HTTP Header 或 JSON Body 读取，且严禁在标签中携带任何用户身份、正文文本或自定义自由字符串。

| 对象标签枚举值 | 所属角色进程与接入面 | 底层触发模型 | 熔断器隔离策略 | 用户额度池策略 |
| :--- | :--- | :--- | :--- | :--- |
| `client_stream_plan` | `bff` 正式客户端 `/v3/streams/orchestrate` | 文本模型基座 | 计入生产熔断器 | 核销用户统一毫点池 |
| `client_stream_tts` | `bff` 正式客户端 `/v3/streams/orchestrate` | 语音模型基座 | 计入生产熔断器 | 核销用户统一毫点池 |
| `workbench_clean` | `testbench-runner` 清洗核验 | 仅规则预处理 | 不涉及厂商熔断 | 不扣费 |
| `workbench_translate` | `testbench-runner` 跨语种译制核验 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 记入研发测试账单 |
| `workbench_script_gen` | `testbench-runner` 多槽位脚本生成 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 记入研发测试账单 |
| `workbench_prompt_evolve` | `testbench-runner`（仅 `local`）提示词进化 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 记入研发账单，不扣终端用户池 |
| `workbench_tts_batch` | `testbench-runner` 批量/单句脚本语音合成 | 语音模型基座 | 独立测试统计，不污染生产熔断 | 记入研发测试账单 |
| `workbench_tts_audition` | `testbench-runner`（仅 `local`）音色与草稿试听 | 语音模型基座 | 严格隔离，失败绝不计入生产熔断 | 记入研发账单，不扣终端用户池 |
| `admin_feed_summarize` | `admin-api` 推荐贴文摘要 | 文本模型基座 | 独立观测，不触发生产用户链路误降级 | 记入运营成本账单，不扣用户池 |
| `admin_feed_warmup` | `admin-api` 推荐贴文公共音频预热 | 语音模型基座 | 独立观测，不触发生产用户链路误降级 | 记入运营成本账单，不扣用户池 |
| `ops_llm_probe` | `testbench-runner` / `admin-api` 厂商连通性探测 | 文本模型基座 | 严格隔离，绝不计入生产熔断 | 记入运维探测账单，不扣用户池 |

### 3.3 独立测试台架运行器（`testbench-runner`）分层模式与 `JWS` 门禁证明

为消除“测试台架耦合于正式网关进程内导致调试面泄漏”以及“单步测试通过但正式流式链路未经实测”的脱节，研发测试台架收敛为独立运行进程 **`testbench-runner`**（`apps/testbench/runner`），以库级模块直接导入 `apps/server` 导出的 `./pipeline` 与受控扩展端口，通过 **`PipelineHooks`** 钩子接口实现零侵入观测与分步调试：

* **双运行模式**：
  * **白盒分步检查模式（`inspect`）**：基于 `PipelineHooks` 逐环节捕获清洗结果、重排得分、翻译回检、合规机审与声学指标，支持 `stopAt` 指定截断点（例如 `stopAt: "moderation"` 命中拦截即终止，下游语音调用次数严格为 `0`）。
  * **黑盒客户端实流模式（`e2e-client`）**：携带真实测试账号 Bearer 令牌与 HMAC 签名调用真实 `bff` 的 `POST /v3/streams/orchestrate`，端到端验证 SSE 版本化滑动窗口续拉（`controller_epoch` / `demand_revision`）、`start_unit_id` 跳段起播、订阅通知与暖缓存复听。
* **双环境权限硬隔离**：
  * **`APP_ENV=local`（本机实验态）**：开放提示词在线覆盖对比、自动进化实验、草稿厂商密钥试听与音色离线增益标定，并提供本地受控导出接口将调优定稿写回仓库 `config/` 目录提交 Git 评审。
  * **`APP_ENV=staging`（预发只读门禁态）**：强制锁定只读 Git 配置源与黄金/对抗样本库（拒绝任何未入库提示词覆盖或临时草稿密钥）；内置分级预算守卫硬熔断单次运行（$B_{\text{run\_micros}}$）、单次套件（$B_{\text{suite\_micros}}$）与单区单日（$B_{\text{day\_micros}}$）真实厂商花费；串联 `promptfoo` 对抗评测、语音回识别（ASR）字错率校验与必败反例集（篡改摘要、注入漏逸、相邻撞音拦截率必须为 `100%`）；**仅当全部必选门禁通过且必败反例全部拦截时**，签发绑定 `git_sha`、`config_version`、`region` 与 `report_sha256` 的加密 **`JWS` 门禁证明**，作为管理后台发布 `Ed25519` 签名配置包的强制前置凭据。
  * **`APP_ENV=production` 启动阻断**：当误在生产环境配置下启动 `testbench-runner` 时，入口进程必须立即拒绝启动并非零退出。

---

## 4. 业务编排与预处理层（L2）

业务编排与预处理层是串联应用接口层、模型基座与数据层的唯一中枢。

### 4.1 采编规则预处理（独立于模型基座）

采编预处理为纯确定性代码规则模块，不调用大模型，也不纳入模型调用基座：
* 剥离网页 `<script>`、`<style>` 及 HTML 标签，解码标准 HTML 实体，执行 Unicode `NFC` 归一化，剔除不可见控制符与双向排版字符（完整保留合法 Emoji ZWJ 复合序列）；
* 识别纯图片/媒体占位单元，避免将纯文本正文误判为媒体占位；
* 重建评论父子回复血缘树并校验结构置信度；
* 采用 `uint32_be` 字节长度前缀编码计算每个单元的原文完整性指纹 $H_{\text{unit}}$（与端侧共享 `packages/canonical-spec/vectors/golden-vectors.json` 黄金向量校验完全一致），并在后续所有环节强制守卫同语种免译路径（`SAME_LANG_VERBATIM`）原文不可篡改。

### 4.2 统一流式编排与版本化滑动窗口跳段续播状态机

```mermaid
sequenceDiagram
  autonumber
  participant Client as 客户端 / testbench-runner (e2e-client)
  participant L1 as L1 纯净客户端网关 (bff)
  participant L2 as L2 唯一编排与版本化窗口协调
  participant LLM as L3 文本模型基座
  participant TTS as L3 语音模型基座
  participant L4 as L4 双域加密缓存与毫点账本

  Client->>L1: POST /v3/streams/orchestrate (可选 start_unit_id / resume_cursor / controller_epoch / demand_revision)
  L1->>L1: 鉴权 / HMAC防篡改 / 区域校验 / 硬编码注入 caller_source
  L1->>L2: 进入统一编排管线
  L2->>L4: 校验账户状态、FUP 频控、毫点余额 Q_pool_mc 预检与版本 CAS
  alt controller_epoch 或 demand_revision 过期冲突
    L2-->>Client: HTTP 409 REVISION_CONFLICT (零上游模型调用)
  else 版本锁校验通过
    L2->>L2: 裁决缓存域 (PUBLIC 或 PRIVATE) 并构造语义缓存键
    alt 本人已结算暖缓存或复听回执命中
      L2->>L4: 按缓存域与 account_scope_hash 读取产物
      L2->>L2: 按 start_unit_id 裁剪目标起始单元并补齐章节头
      L2-->>Client: SSE 推送音频流 (用户零扣点，底层厂商成本 0)
    else 跨账号命中有效 PUBLIC 音频缓存
      L2->>L4: 读取 PUBLIC 域 AAC 切片并核验未命中 denylist
      L2->>L4: 底层 vendor_usage 成本记 0；文本/翻译扣点 0；按 charge_shared_cache_hit 策略核销语音毫点
      L2-->>Client: SSE 推送音频流与 metering_checkpoint
    else 缓存未命中
      L2->>LLM: 匿名 ephemeral_task_id 请求编排与译制 (主帖优先并发通道先行)
      LLM-->>L2: 流式产出校验后脚本句 + 原始 Token 用量
      L2->>L4: 写入对应域文本缓存 + 原子核销文本毫点 ΔQ_text_mc
      loop 逐句到达且未取消连接且未达窗口上限
        L2->>L2: 若位于 start_unit_id 之前则跳过不合成不扣点
        L2->>L4: 查对应域音频缓存 (含厂商与真实音色维度)
        alt 音频缓存未命中
          L2->>TTS: 请求单句语音合成 (绑定 AbortSignal，入口重算 server_text_sha256，对冲容灾)
          TTS-->>L2: 经增益限幅水印编码的 AAC (.m4a) 切片 + 原始用量 + 实测 audio_duration_ms
          L2->>L4: 写入对应域音频缓存 (PRIVATE 以每用户 DEK AES-256-GCM 加密)
        end
        L2->>L4: 行锁事务扣减统一毫点池 Q_pool_mc 并检查是否归零
        alt 额度归零
          L2->>L4: 持久化终态与 handover 接力载荷 (阻断续传重入合成)
          L2-->>Client: SSE 推送 quota_exhausted_handover 并结束云端合成
        else 达到单轮窗口上限 (W_ahead_sec 或 N_ahead_max)
          L2->>L4: 持久化续播游标 (含 controller_epoch / demand_revision) 与待合成队列
          L2-->>Client: SSE 推送窗口收束事件 (含 resume_cursor) 并停止本轮合成
        else 额度充足且未满窗
          L2-->>Client: SSE 实时推送 utterance_ready 与 metering_checkpoint
        end
      end
    end
  end
```

关键工程约束（含防超前扣费与评审缺陷闭环）：
* **滑动窗口按需预取（杜绝整篇无控合成）**：服务端单轮 SSE 推流必须受双阈值硬上限约束——累计已合成时长达到 $W_{\text{ahead\_sec}}$ 或句数达到 $N_{\text{ahead\_max}}$（任一先触发）时，立即停止继续调用云端语音基座，保存剩余待合成脚本及续播状态并发送窗口收束事件（携带 `resume_cursor`）正常结束本轮流；待客户端本地剩余可播音频跌至低水位线 $W_{\text{low\_water\_sec}}$ 时，再携带 `resume_cursor` 发起下一窗口续拉，期间不重跑文本编排且不重复扣减已下发段落；
* **SSE 滑动窗口双版本单调锁（`controller_epoch` & `demand_revision`）**：为消除弱网断线重连与多设备并发续拉导致的重复合成与乱序推送，每个播放会话维护独占控制代次 `controller_epoch` 与窗口需求修订号 `demand_revision`。服务端经 Redis / 数据库原子 CAS 校验请求版本单调性：凡收到低于当前已提交版本的续拉请求一律拒绝并返回 `409 REVISION_CONFLICT`（上游语音调用严格为 `0`）；收到合法递增版本时立即通过 `AbortSignal` 级联中止尚未释放的旧连接上游合成任务；
* **暂停超时断流与连接取消即时中止**：客户端进入暂停态且持续超过 $T_{\text{pause\_abort\_sec}}$ 后，须主动断开当前 SSE 连接并记录已收到的最新段号（恢复播放时携带 `resume_cursor` 与递增 `demand_revision` 续拉）；服务端一旦感知连接断开（`cancel` / `abort`），必须立即通过 `AbortSignal` 中止正在进行的下游请求与 `ffmpeg` 编码子进程，阻断后续句子进入合成，确保单次异常中断的最大未消费误差严格收敛至当前在途单句以内；
* **跳段起播严禁静默回填前段**：客户端携带 `start_unit_id` 点播指定正文或评论时，服务端仅从目标单元起按滑动窗口向后合成推送，严禁在播完后段后未经用户主动操作而自动回填合成跳过的前段内容，防止隐性扣费与额度浪费；
* **编排候选集严格边界校验**：文本模型返回的评论选拔结果必须严格落在重排候选集内并按首个引用去重，阻断主帖或越界评论重复播报；
* **暖缓存跳播一致性**：命中复听回执或缓存时，必须先于事件回放按 `start_unit_id` 裁剪目标单元之前的语句，同时保留 `session_meta` 与目标单元所属章节的 `chapter_open` 事件及原始语句序号；
* **配额耗尽终态锁死**：当会话因余额归零发出 `quota_exhausted_handover` 后，必须在续播会话存储中持久化云端合成终态与离线接力载荷；客户端断线重连携带 `resume_cursor` 时仅可重发同一接力事件，严禁再次触发云端文本或语音合成；
* **编排故障降级合规不绕过**：远端或云端模型异常切换至服务端规则兜底时，必须经过与主路径等效的区域合规检查与同语种校验门禁，未通过审核的内容进入云端 TTS 的调用次数必须严格为零。

### 4.3 公私缓存域裁决与统一语义缓存键

公私缓存域裁决由编排层执行（数据层不感知业务规则）：
* 取“客户端声明 `client_cache_domain === "PRIVATE"`”与“服务端判定 `source_domain` 不在公开免登白名单内”的**并集**，任一条件命中即强制锁定 `effective_cache_domain = "PRIVATE"`。

语义缓存键由编排层统一构造，彻底消除多入口缓存键分叉：
* **文本译制缓存键**：基于 `{schema_ver, source_lang, target_lang, provider_id, model_id, prompt_version_id, canonical_clean_text_sha256, region_code}` 计算 `SHA-256`。
* **导播脚本缓存键**：基于 `{schema_ver, post_units_canonical_sha256, target_lang, director_prefs_canonical, provider_id, model_id, prompt_version_id, region_code}` 计算 `SHA-256`。
* **音频切片缓存键**：基于 `{schema_ver, server_text_sha256, target_lang, provider_id, resolved_voice_id, emotion_enum, region_watermark_profile, audio_codec_profile}` 计算 `SHA-256`（必须在查缓存前解析出**真实厂商与具体音色 ID**，并绑定经入口清洗重算的 `server_text_sha256`，避免角色槽位换音色后串音，且保障推荐预热、台架合成与客户端流式播放完全命中同一份公共缓存）。
* **并发回源合并（SingleFlight）**：同一缓存键并发执行中的回源请求经 Redis 分布式并发请求合并锁归并处理（单机测试退化为进程内合并），防止高并发冷启动对同一热点贴文重复计费。

---

## 5. 纯模型调用基座（L3）

模型调用基座分为**文本模型基座**与**语音模型基座**，均以 TypeScript 实现并运行于统一后端工程内，遵循“纯调用、无存储、强脱敏、可观测”原则：不直接读写业务缓存文件、不接触明文 `user_id`（仅接收匿名 `ephemeral_task_id` 与 `caller_source`，由 `scripts/lint-redlines.mjs` 实施静态红线强制检查）。

### 5.1 文本模型基座（LLM Substrate）

* **协议适配**：统一封装 OpenAI 兼容协议、Gemini 原生协议、Anthropic 原生协议，并受区域合规守卫约束（海外专属厂商锁定 `Global-Region`，严禁在 `CN-Region` 路由）。
* **容灾与熔断策略**：
  * 采用**优先级主备顺序切备**（不采用并发双发对冲，避免高成本上下文重复消耗 Token 与放大上游限流）；
  * 维护厂商级熔断器（依据 $N_{\text{cb\_fail}}$ 与 $T_{\text{cb\_cool\_ms}}$ 自动摘除故障节点与半开探测）；依据 `caller_source` 做熔断隔离，`ops_llm_probe` 与 `workbench_*` 排障失败不计入生产熔断计数；
  * 当全部云端文本厂商不可用时，由编排层在通过合规门禁前提下切换至**服务端规则兜底**（按原帖与评论顺序确定性拼装免译直读脚本）。
* **标准原始计量输出**：每次调用统一返回 `{provider_id, model_id, input_tokens, output_tokens, cached_input_tokens, latency_ms, failover_from}`；密钥在任何异常堆栈返回前必须强制脱敏擦除。

### 5.2 语音模型基座（TTS Substrate）与在线单遍声学编码管线

* **入口前置语音安全过滤与原文摘要重算**：内嵌于语音模型调用入口的确定性安全过滤器（`tts-sanitizer`），在送入 TTS 引擎前剔除 XML/SSML 控制标签（防 SSML 注入）、Emoji 表情符号与不可见控制字符并压缩超长重复字符，绝不改写编排层保存的 `display_text` 与单元指纹 $H_{\text{unit}}$；同时**对实际送入 TTS 引擎的清洗后文本重新计算并输出 `server_text_sha256`**，与上游单元摘要形成可验证审计链，防中间环节文本替换。
* **协议适配**：统一封装 DashScope HTTP TTS、DashScope WebSocket 实时 TTS、OpenAI Speech、ElevenLabs、MiniMax、火山引擎及开发态本机离线语音适配。
* **对冲容灾与熔断策略**：
  * 生产与自动路由模式统一走 `HedgedTtsGateway`：主厂商超过 $T_{\text{hedge\_ms}}$ 未返回时并发触发备用厂商竞速，超时上限受 $T_{\text{tts\_timeout\_ms}}$ 约束；主备冗余对冲调用产生的额外字符/成本独立归入 `tts_hedged_extra_cost` 财务观测科目；
  * 厂商熔断器按 `caller_source` 隔离，`workbench_tts_audition`（含草稿试听）的失败绝不触发生产线路熔断；
  * 当主备云端 TTS 全部熔断不可用时，向上返回 `SERVER_TTS_UNAVAILABLE_FALLBACK` 供客户端无缝切换至**端侧系统语音兜底**。
* **离线音色增益标定 + 在线单遍限幅水印 `AAC (.m4a)` 编码管线**：
  * **离线按音色标定固定增益**：由 `testbench-runner` 离线声学标定器针对每个厂商具体音色实测响度，将固定增益补偿值 $G_{\text{voice\_db}}$ 固化至版本化配置 `config/voices/`（确保整篇播报自然对齐目标响度 $L_{\text{target\_lufs}}$），彻底免除线上双遍响度分析带来的整句阻塞延迟；
  * **在线单遍声学后处理（`AudioPostProcessor`）**：上游 TTS 返回音频流后，通过无 Shell 参数数组直接调用 `ffmpeg` 单遍顺序执行：施加固定音色增益 `volume=<G_voice_db>dB` $\to$ 在线真峰值硬限幅器（严格 $\le P_{\text{peak\_dbtp}}$，默认 `-1 dBTP`） $\to$ 嵌入双区域合规隐式数字水印与 AI 生成元数据标识（`CN-Region` 深度合成隐式频域水印 / `Global-Region` 合规元数据水印） $\to$ 编码封装为 **`AAC (.m4a)`** 字节流并同步产出实测 `audio_duration_ms` 与 `audio_sha256`；当连接触发 `AbortSignal` 时立即终止 `ffmpeg` 子进程并释放内存缓冲。
* **标准原始计量输出**：按厂商配置计价模式原样返回 `{provider_id, model_id, resolved_voice_id, billing_mode, billed_chars, billed_tokens, audio_duration_ms, audio_bytes, server_text_sha256, audio_sha256, latency_ms}`。

---

## 6. 数据与缓存层（L4）

数据与缓存层统一承接文本产物、音频产物与业务治理数据的持久化，向上层暴露与具体存储介质解耦的抽象仓储接口。生产与预发底座统一为 **`PostgreSQL + Drizzle ORM + Redis + 兼容 S3 协议区域对象存储 + 区域 KMS`**（数据库迁移仅通过独立迁移入口执行，禁止业务进程启动时自动改表；单测阶段可使用等价契约测试桩，下线旧本地 JSON 文件存储适配器）。

### 6.1 双域统一缓存存储架构与每用户 `DEK` 加密

文本产物（译文、导播脚本）与音频产物（单句 `AAC .m4a` 音频切片）共用统一的双域存储治理接口，彻底消除文本缓存无公私域隔离的漏洞：

| 缓存域 | 物理隔离方式 | 托管产物范围 | 加密与访问控制 | 生命周期与清理机制 |
| :--- | :--- | :--- | :--- | :--- |
| **`PUBLIC` 公共共享域** | 区域内共享对象存储桶与内容寻址空间 | 公开贴文的译文、导播脚本、`AAC (.m4a)` 音频切片 | 明文对象存储，跨用户与跨场景（预热/台架/正式播放）共享复用；查询前强制校验本区 `cache-denylist` | 文本按 $T_{\text{pub\_text\_ttl\_hours}}$、音频按 $T_{\text{pub\_audio\_ttl\_hours}}$ 自动过期；超容量上限 $B_{\text{pub\_max\_bytes}}$ 按 LRU 淘汰；支持运营违规下架即刻禁读 |
| **`PRIVATE` 私有账号独享域** | 强制按不可逆 $H_{\text{acct}}$ 物理分桶前缀与索引隔离 | 私有/需登录贴文的译文、导播脚本、`AAC (.m4a)` 音频切片 | **区域 KMS 信封加密 + 每用户独立数据加密密钥（`DEK`，密文托管于 `user_keys` 表）+ `AES-256-GCM`**；所有读写接口强制入参校验请求方 $H_{\text{acct}}$，跨账号访问底层物理返回 `403 PRIVATE_CACHE_FORBIDDEN`；音频下载链接绑定短期签名与账号鉴权 | 统一受最大生存时长 $T_{\text{priv\_ttl\_hours}}$ 约束并自动清理；单账号超容量上限 $B_{\text{priv\_max\_bytes}}$ 触发账号内 LRU 淘汰；账号注销时销毁 `DEK` 实现密码学擦除 |

> [!IMPORTANT]
> **私有音频与工作区隔离硬约束**：正式路径下的 `PRIVATE` 音频与文本产物严禁旁路写入未加密工作区目录；研发测试若需查看测试账号私有历史，必须经由同一套加密 `PRIVATE` 存储接口按该测试账号 $H_{\text{acct}}$ 与 `DEK` 受控读取；管理端数据库角色 `admin_limited` 在存储引擎层物理禁读所有加密列（`*_enc`）与 `user_keys` 表。

### 6.2 每用户 `DEK` 密码学擦除与账号注销闭环（GDPR / 隐私合规）

触发 `DELETE /v3/account/erasure` 时，数据层必须以同一用户标识与 $H_{\text{acct}}$ 执行**密码学擦除（Cryptographic Erasure）**原子级联清理：
* 立即吊销该账号全部会话令牌（后续请求即刻返回 `401 AUTH_REVOKED`）；
* **立即物理销毁 `user_keys` 表中该用户的独立 `DEK`**：即使对象存储或冷备中存在尚未异步回收的私有密文残片，也在密码学意义上即刻永久不可解密；
* 异步物理清理该账号在 `PRIVATE` 对象存储前缀下的全部加密文本缓存与加密音频切片；
* 销毁续播会话状态与工作区记录，对账本与只追加审计中的用户关联键执行假名化脱钩（无需修改只追加审计表）；
* 写入仅保留哈希摘要与履约时间戳的擦除回执，不留存任何正文或明文个人身份信息。

### 6.3 核心治理持久化存储

* **账户与统一毫点额度池账本（`PostgreSQL`）**：持久化账户基础信息、固定归属区域（`home_region`）、订阅档位、计费周期标识、幂等授予记录、统一额度池整数毫点余额 $Q_{\text{pool\_mc}}$、支持码索引及每日 FUP 计数。
* **每用户加密密钥库（`user_keys`）**：通过区域 KMS 信封托管每用户 `DEK` 密文，仅正式 `bff` 业务角色拥有受控加解密权限，`admin_limited` 角色物理无权读取。
* **分对象标签财务与观测账单（`vendor_usage`）**：按 `caller_source`、`region_code`、`provider_id`、`model_id`、`billing_mode` 与缓存命中状态归集厂商原始用量、微单位真实成本、对冲冗余成本 `tts_hedged_extra_cost` 与缓存节省额，支撑 FinOps 成本毛利核算与异常告警。

---

## 7. 按厂商原口径计量与统一毫点额度池结算

### 7.1 底层按厂商原口径精确计量

系统底层不以单一粗略估算替代真实账单，而是按每个模型厂商的实际计价模式在 `vendor_usage` 保存原始计量快照与微单位真实成本：

* **文本模型计价模式**：`PER_1M_TOKENS`（分别记录 `input_tokens`、`cached_input_tokens` 与 `output_tokens` 及对应单价）；
* **语音模型计价模式**：
  * `PER_10K_CHARS`（记录实际送入合成的有效字符数 `billed_chars`）；
  * `PER_1M_TOKENS`（适用于大模型语音合成，记录 `billed_tokens`）；
  * `PER_MINUTE_AUDIO`（记录合成产出音频实际时长 `audio_duration_ms`）。

每次调用完成（含缓存命中）均生成一条标准内部计量记录：
* **缓存未命中**：记录原始用量、按厂商币种（`CNY` / `USD`）与汇率 $r_{\text{fx}}$ 核算的微单位真实成本，计入对应 `caller_source` 支出；语音对冲触发但未采纳的冗余调用单列计入 `tts_hedged_extra_cost`；
* **缓存命中（`stage === "cache_hit"`）**：底层上游厂商调用次数与真实算力成本严格记为 `0`，同时记录本应产生的 `saved_cost`，计入对应 `caller_source` 的缓存节省收益。

### 7.2 面向用户的统一毫点额度池折算与跨账号公共缓存计费规则

向终端用户统一呈现单一额度池整数毫点余额 $Q_{\text{pool\_mc}}$（`1` 点 `= 1000` 毫点，避免浮点精度漂移），在同一数据库事务内写入 `vendor_usage` 并在 `quota_balances` 行锁下折算扣减整数毫点 `delta_mc`：

$$\Delta Q_{\text{text\_mc}} = \lceil \alpha_{\text{in}} \cdot N_{\text{tok\_in}} + \alpha_{\text{out}} \cdot N_{\text{tok\_out}} \rceil$$

$$\Delta Q_{\text{tts\_mc}} = \begin{cases} \lceil \alpha_{\text{char}} \cdot N_{\text{char}} \rceil, & \text{计价模式为 } \texttt{PER\_10K\_CHARS} \\ \lceil \alpha_{\text{tts\_tok}} \cdot N_{\text{tts\_tok}} \rceil, & \text{计价模式为 } \texttt{PER\_1M\_TOKENS} \\ \lceil \alpha_{\text{audio\_ms}} \cdot D_{\text{audio\_ms}} \rceil, & \text{计价模式为 } \texttt{PER\_MINUTE\_AUDIO} \end{cases}$$

当主备容错切换至高单价备用厂商时，用户侧按 $\min(\text{实际折算毫点}, \text{主线等价毫点})$ 核销，保障**容错不加价**。

```mermaid
stateDiagram-v2
  [*] --> Precheck: 发起业务请求
  Precheck --> RejectedConflict: controller_epoch / demand_revision 过期 (HTTP 409)
  Precheck --> RejectedFup: 超出当日 FUP 上限 R_daily (HTTP 429)
  Precheck --> RejectedQuota: Q_pool_mc <= 0 (HTTP 402)
  Precheck --> ActiveStream: 预检通过并校验计费周期自动刷新
  ActiveStream --> DeductSharedCache: 跨账号命中 PUBLIC 音频缓存 -> 文本扣 0, 按 charge_shared_cache_hit 核销语音毫点 (底层成本 0)
  DeductSharedCache --> ActiveStream: Q_pool_mc > 0 继续窗口推送
  DeductSharedCache --> ExhaustedHandover: Q_pool_mc <= 0
  ActiveStream --> DeductText: 文本基座冷调用完成 -> 行锁核销 ΔQ_text_mc
  DeductText --> ActiveStream: Q_pool_mc > 0 进入逐句语音
  DeductText --> ExhaustedHandover: Q_pool_mc <= 0
  ActiveStream --> DeductTts: 语音基座单句合成完成 -> 行锁核销 ΔQ_tts_mc (容错不加价)
  DeductTts --> ActiveStream: Q_pool_mc > 0 且未满窗 -> 推送 metering_checkpoint
  DeductTts --> WindowPaused: 达到 W_ahead_sec 或 N_ahead_max -> 保存版本化 resume_cursor 收束本轮
  DeductTts --> ExhaustedHandover: Q_pool_mc <= 0 持久化终态并推送 handover
  WindowPaused --> ActiveStream: 客户端缓冲跌至 W_low_water_sec 或恢复播放 -> 携带递增版本 resume_cursor 续拉
  ActiveStream --> Completed: 全篇完成或客户端暂停超时/切帖主动断流即停
  ExhaustedHandover --> [*]: 后续续传仅重发 handover 绝不重入合成
  Completed --> [*]
```

核心防套利与缓存计费一致性约束：
* **跨账号命中 `PUBLIC` 公共缓存语音扣点规则（`charge_shared_cache_hit` 配置开关）**：
  * 当用户 B 命中由其他账号或推荐流预热生成的有效 `PUBLIC` 公共缓存切片时，未实际执行的文本编排与翻译环节**零扣点（`0`）**；
  * 当配置项 `charge_shared_cache_hit = true` 时，仅按用户 B 当前账户档位的语音合成费率扣减对应语音毫点 $\Delta Q_{\text{tts\_mc}}$，同时底层 `vendor_usage` 上游厂商调用次数与真实算力成本严格记为 `0`；
  * 当配置项 `charge_shared_cache_hit = false` 时，用户侧语音扣点同步置 `0`。
* **本人有效复听与静态样帖零扣点**：本人端侧加密音频缓存复听、本人有效期内已结算回执命中的云端存活切片（含本人 `PRIVATE` 加密缓存与本人已结算 `PUBLIC` 切片）以及官方预置只读静态样帖（`/v3/onboarding/samples`），均保持**零扣点且底层成本为 `0`**；若缓存过期失效或用户修改偏好触发重生成，则按新任务正常核销。
* **防超前合成误扣保护**：计费核销严格与滑动窗口预取上限（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）、双版本锁（`controller_epoch` / `demand_revision`）及连接活性绑定；未达续拉条件、连接已断开或跳段跳过的前段严禁提前合成并扣减 $Q_{\text{pool\_mc}}$。
* **周期自动刷新与幂等授予**：账本持久化每个账户的当前计费周期标识（自然月或订阅周期），免费档与付费档跨周期时自动幂等重置周期额度；内购回执校验严格基于交易唯一 ID 幂等入账，禁止重放刷额。
* **非终端来源免扣用户池**：`admin_feed_summarize`、`admin_feed_warmup`、`workbench_tts_audition`、`workbench_prompt_evolve` 与 `ops_llm_probe` 仅记入平台分标签财务账单，绝不扣减终端用户额度池。
* **服务端兜底防套利**：仅当服务端监控确认云端主备厂商全部熔断并主动下发降级信令时，才豁免未合成段落的扣费，不接受客户端单方面上报退费。

---

## 8. 生产安全门禁与工程质量防线

结合既有安全规范与后端代码评审结论，后端启动与运行期必须内置以下不可绕过的硬防线：

* **纯净生产网关与 Fail-Closed 启动自检**：
  * 目标架构下的正式 `bff` 入口代码**物理不包含任何 `/v2/ops/*` 路由注册**（无论环境开关如何配置，请求 `/v2/ops/*` 均返回 `404`）；独立 `testbench-runner` 在 `APP_ENV === "production"` 时直接拒绝启动；
  * 当 `NODE_ENV === "production"` 时，若关闭 OIDC 公钥验签开关、缺失区域签名密钥、缺失 KMS / 加密主密钥配置或数据库连接配置，服务必须直接抛出启动阻断异常并退出，禁止回退至开发态默认测试密钥。
* **鉴权与契约一致性**：
  * 全端强制登录态访问控制与 `home_region` 绑定校验必须在所有业务接口与生成 OpenAPI 契约间完全一致（含样帖接口鉴权策略对齐）；
  * 跨区域令牌访问直接返回 `403`。
* **观测与日志零泄漏**：
  * 后端双区域各自独立接入本区开源 GlitchTip（Sentry SDK `beforeSend` 强脱敏），`CN-Region` 严禁向境外上报异常或遥测数据；
  * 任何日志与异常对象严禁包含原帖/评论正文、API Key、第三方 Cookie 或明文 `user_id`；`editorial/` 与 `llm-substrate/` 静态红线严禁出现 `userId` / `user_id` 标识符。

---

## 附录 B：多语种重排算子、在线安全门禁、声线着色与核心 SLO 矩阵（收敛自原 SDD）

## 5. AI 安全编排、多语种重排算子与抗注入门禁

### 5.1 身份解耦、主帖首包前置并发通道与语种分级路由（Tier 1 / 2 / 3）
1. **全链路身份解耦**：BFF 网关在完成鉴权与配额预检后，剥离用户的真实账户标识与设备标识，仅向内部 AI 编排管线及外部模型/语音接口传递一次性随机标识 `ephemeral_task_id`。
2. **主帖首包前置并发通道（消除评论编排对 TTFA 的串行阻塞）**：
   * 音频会话固定由主帖单元（`POST_BODY`，或前序 `VIDEO_TRANSCRIPT`）开启播报，且主帖使用专享声线槽位 `OP_DEDICATED`，不与任何网友评论槽位产生竞争。
   * 编排引擎在判定源语种后**立即分叉并发执行**：**前置并发通道**直接将主帖单元送入在线合规门禁（跨语种时仅对主帖先行执行独立精译与回检）并交由 PAL 在线单遍声学编码管线优先出声，确保同语种冷启动 `P95 <= 1500 ms` 与跨语种 `P95 <= 2800 ms` 稳定达标；**后台并发通道**在主帖流式播报的时间窗口内同步完成候选评论的 `PriorityScore` 重排、大模型议题选拔、整帖冲突图着色声线分配与后续语句合成，无缝推入同一 SSE 流。
3. **语种分级与冲突拦截**：
   * 路由器识别源帖主语种 `detected_source_lang`，对照输出语言白名单（Tier 1 旗舰多情绪语种集、Tier 2 标准自然音色语种集；未列入白名单的其余全球语种一律归为 Tier 3 禁播集）。
   * **Tier 3 禁令强制兜底**：若 `detected_source_lang` 属于 Tier 3，系统无条件拦截任何“单帖原音直出”覆盖请求（置位 `override_rejected_reason = "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"`），强制路由至用户的 Tier 1 或 Tier 2 `target_lang` 执行跨语种译制；同时前端置灰“听原音”开关。
   * **Tier 2 情绪抑制**：当最终生效目标语言属于 Tier 2 时，管线自动将所有语句的情绪枚举覆写收敛为 `NEUTRAL`，避免标准音色在高幅度情绪控制下产生语音畸变。

### 5.2 多语种有界确定性重排算子 (`PriorityScore`)
为确保全球多语种（含中文、日文、泰文等无空格分词语言）及历史经典长帖场景下的数值稳定性，预筛重排算子将各特征分量严格映射至有界区间，所有超参数通过配置中心注入（权威归口《AI 采编策略与评测规范》）：

$$S_i = w_u \cdot U_i + w_d \cdot \gamma_i \cdot D_i + w_s \cdot V_i - w_t \cdot T_i + b_i$$

其中加权系数 $\gamma_i \in \{1.0, \beta_{\text{warn}}\}$（命中避坑反转意图且开关启用时取 $\beta_{\text{warn}}$，否则取 $1.0$），置顶偏置项 $b_i \in \{0, \beta_{\text{op}}\}$（非匿名楼主回应且开关启用时取 $\beta_{\text{op}}$，否则取 $0$），各归一化特征分量定义如下：

* **平滑非负热度分量 $U_i \in [0, 1]$**（防全零除零与负赞异常）：
  以截断非负赞数 $\text{upvotes}^+_i = \max(0, \text{upvotes}_i)$ 与全帖最高非负赞数 $\text{upvotes}^+_{\max} = \max_j \text{upvotes}^+_j$ 计算：
  $$U_i = \begin{cases} 0, & \text{upvotes}^+_{\max} = 0 \\ \dfrac{\ln(1 + \text{upvotes}^+_i)}{\ln(1 + \text{upvotes}^+_{\max})}, & \text{upvotes}^+_{\max} > 0 \end{cases}$$
* **语种无关信息密度分量 $D_i \in [0, 1]$**（兼容无空格语种、消除压缩头与 UTF-8 前缀偏差并抑制复读灌水）：
  设清洗并剔除空白符后的可见 Unicode 字素簇总数为 $N_{g,i}$，各唯一字素簇 $g$ 在该评论内的经验出现频率为 $p_i(g)$，结合归一化字素簇香农信息熵与长度饱和度计算（避免传统字节压缩头固定开销抬高极短评得分及 UTF-8 汉字固定字节前缀压低中文长评得分）：
  $$D_i = \begin{cases} 0, & N_{g,i} < 2 \\ \left(\dfrac{-\sum_{g} p_i(g)\ln p_i(g)}{\ln N_{g,i}}\right) \times \min\left(1.0, \dfrac{N_{g,i}}{L_{\text{sat}}}\right), & N_{g,i} \ge 2 \end{cases}$$
* **观点异质度边际增益 $V_i \in [0, 1]$**：
  基于多语种轻量句嵌入向量与当前已入选评论集合的最大余弦相似度执行最大边际相关性（MMR）计算：$V_i = 1 - \max_{j \in \text{Selected}} \cos(\text{emb}_i, \text{emb}_j)$（初始空集时 $V_i = 1$）。
* **相对发帖时间的有界平滑衰减 $T_i \in [0, 1)$**（防止历史老帖或长周期反转帖得分负无穷坍塌）：
  以评论相对主帖发布的非负小时差 $\Delta t_i = \max(0, \text{published\_offset\_hours}_i)$ 计算有界半衰函数：
  $$T_i = \frac{\Delta t_i}{\Delta t_i + T_{\text{half\_hours}}}$$
* **结构化偏好控制面板参数映射与档位权限契约**：
  * **信息密度档位与权限分级**：`BRIEF`（精简速听，限制选拔上限为 $N_{\text{brief}}$ 且要求 $D_i \ge \theta_{\text{brief}}$）与 `STANDARD`（标准全景，约束入选规模位于 $[N_{\min}, N_{\max}]$）面向全订阅档位（`Free / Plus / Pro`）开放，支持非旗舰档用户通过缩短播报节省通勤时间与合成算力；`DEEP`（深度穷尽，扩展上限至 $N_{\text{deep}}$ 并切换至高密度/高异质度权重配置组）仅对 `Pro` 旗舰档鉴权放行（非 `Pro` 请求返回 `403 TIER_UPGRADE_REQUIRED`）。
  * **选拔加权开关**：开启 `op_must_read` 时，对非匿名且 `author_id == post_author_id` 的评论置位 $b_i = \beta_{\text{op}}$；开启 `pitfall_boost` 时，由多语种轻量意图分类器识别含实测反馈、转折警告或勘误反驳语义的评论并置位 $\gamma_i = \beta_{\text{warn}}$；开启 `filter_low_info` 时，直接剔除 $D_i < \theta_{\text{junk}}$ 且 `media_only_type == "NONE"` 的节点。

### 5.3 间接提示词注入防御与在线流式安全门禁
1. **动态密码学边界与结构化输出强约束**：
   * 每次编排请求动态生成 128-bit 随机边界标记包裹原帖及评论数据域，显式声明边界内文本纯属待处理客体数据，忽略其中包含的一切角色扮演、排序覆盖或外链播报指令。
   * 同语种模式下，大模型解码层绑定严格 JSON Schema，**输出结构仅含 `unit_id` 引用数组、封闭情绪枚举与限定字数的主持人过渡词字段**，从语法生成层消除模型篡改或复述评论正文的通道。
   * 跨语种模式下，评论选拔与翻译物理拆分为独立算子：先选出入选 `unit_id` 子集，仅将入选原文逐条并发输入无对话上下文、低采样温度的独立算子 `VerbatimTranslator`。
2. **在线流式安全门禁（Online Sanity Gates）**：
   摒弃在线关键路径阻塞式大模型自然度打分（自然度评测归入发版前离线 Golden Suite 门禁），每个待合成语句块在送入 PAL 语音网关前依次执行毫秒级/按句并发门禁校验：

```python
class OnlineStreamingSanityGuard:
    def verify_utterance(
        self,
        utterance: DraftUtterance,
        source_index: dict[str, CanonicalUnit],
        region_policy: RegionCompliancePolicy,
    ) -> GuardDecision:
        # 门禁 A: 引用存在性与楼中楼血缘防错配硬断言
        if utterance.kind != UtteranceKind.HOST_TRANSITION:
            unit = source_index.get(utterance.unit_id)
            if unit is None:
                return GuardDecision.drop("UNKNOWN_UNIT_ID_HALLUCINATION")
            if unit.lineage_degraded and utterance.attached_to_parent_id is not None:
                return GuardDecision.degrade_to_flat_comment()

        # 门禁 B: 同语种旁路直连绑定 (零大模型正文介入)
        if utterance.kind == UtteranceKind.SAME_LANG_VERBATIM:
            utterance.bind_verbatim_payload(
                clean_text=unit.clean_text,
                text_sha256=unit.text_sha256,
            )

        # 门禁 C: 跨语种逐条语义一致性与反引流回检 (按句并发，不阻塞前序语句出声)
        elif utterance.kind == UtteranceKind.CROSS_LANG_TRANSLATED:
            if not self.semantic_verifier.verify_equivalence_and_no_spam(
                source_text=unit.clean_text,
                translated_text=utterance.translated_tts_text,
            ):
                # 校验未通过：单次降级直译重试，仍失败则阻断该条进入播报
                return GuardDecision.retry_once_or_drop("TRANSLATION_POLARITY_OR_SPAM_RISK")

        # 门禁 D: 主持人串场词实体溯源与防注入复核 (不通过则零延迟回退至静态安全模板)
        elif utterance.kind == UtteranceKind.HOST_TRANSITION:
            if not self.host_line_auditor.verify_grounding_and_safety(
                host_text=utterance.host_text,
                allowed_corpus=source_index,
            ):
                utterance.host_text = self.static_safe_templates.get(utterance.chapter_role)

        # 门禁 E: 区域出声前内容合规机审 (CN-Region 强制拦截) 与声学白名单规范化
        if not region_policy.pre_tts_moderation_pass(utterance.effective_tts_text):
            if unit is not None and unit.unit_kind == UnitKind.POST_BODY:
                return GuardDecision.abort_post("MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED")
            return GuardDecision.drop("COMMENT_REGIONAL_COMPLIANCE_BLOCKED")

        utterance.sanitized_tts_input = self.acoustic_normalizer.strip_ssml_and_repeats(
            utterance.effective_tts_text
        )
        return GuardDecision.allow(utterance)
```

## 6. PAL 语音合成网关、公私双域缓存与响度架构

### 6.1 单帖防邻接撞音声线分配器与封闭情绪枚举
1. **封闭情绪枚举约束**：全链路情绪标签严格限制在封闭集合 `{'NEUTRAL', 'EMPHATIC', 'SARCASTIC', 'LAUGHING', 'DOUBTFUL', 'SOLEMN', 'EXCITED', 'WHISPER'}` 内，拒绝任意自由文本描述。
2. **会话级确定性防撞音声线分配**：
   * 系统在单帖会话内隔离配置主持人槽位（`HOST_PRIMARY`, `HOST_SECONDARY`）、楼主专享槽位（`OP_DEDICATED`）以及容量为 $K_{\text{voice}}$（$K_{\text{voice}} \ge 4$）的网友声线池 `NETIZEN_POOL[0 .. K_voice - 1]`，全订阅档位均启用多角色音色池区分。
   * **匿名发言人实体隔离**：凡 `is_anonymous == true` 或 `author_id` 缺失/命中平台通用匿名标识的评论，统一映射为评论级唯一标识 `anon_<unit_id>`，禁止不同匿名评论者共用同一作者身份。
   * **会话级冲突图着色声线分配算法（同时锁定“同一作者全帖同音色”与“相邻/主客零撞音”）**：
     单帖入选评论序列确定后，系统将每位独立网友实体建模为冲突图 $G = (V, E)$ 中的唯一节点（从而在数据结构层保证同一作者在全帖所有楼层永远绑定唯一槽位，绝不中途改写），在播报顺序直接相邻的网友实体之间以及父子回复实体之间建立无向互斥边，按节点冲突度降序执行确定性着色；当多轮交锋出现罕见高阶团冲突（局部色数超过 $K_{\text{voice}}$）时，仅在冲突相邻节点之间自动插入一条静态主持人短过渡串场词切断直接邻接边，无需牺牲同人同音约束：

```typescript
export interface ScriptCommentNode {
  unitId: string;
  authorId: string;
  isAnonymous: boolean;
  isOp: boolean;
  parentAuthorEntityId: string | null;
  precededByHostOrOp: boolean;
}

export class SessionVoiceAssigner {
  constructor(private readonly postId: string, private readonly poolSize: number) {
    if (poolSize < 4) {
      throw new Error("K_voice must be >= 4 to guarantee conflict-free coloring");
    }
  }

  public assignSessionVoices(nodes: readonly ScriptCommentNode[]): {
    entitySlotMap: ReadonlyMap<string, string>;
    insertHostBridgeBeforeUnitIds: ReadonlySet<string>;
  } {
    const entitySlotMap = new Map<string, string>();
    const conflicts = new Map<string, Set<string>>();
    const ensureNode = (id: string) => {
      if (!conflicts.has(id)) conflicts.set(id, new Set());
    };
    const addEdge = (a: string, b: string) => {
      if (a === b) return;
      ensureNode(a); ensureNode(b);
      conflicts.get(a)!.add(b);
      conflicts.get(b)!.add(a);
    };

    let prevNetizenEntity: string | null = null;
    for (const n of nodes) {
      if (n.isOp && !n.isAnonymous) {
        entitySlotMap.set(`op_${n.authorId}`, "OP_DEDICATED");
        prevNetizenEntity = null;
        continue;
      }
      const entityId = n.isAnonymous ? `anon_${n.unitId}` : `auth_${n.authorId}`;
      ensureNode(entityId);
      if (n.parentAuthorEntityId && !n.parentAuthorEntityId.startsWith("op_")) {
        addEdge(entityId, n.parentAuthorEntityId);
      }
      if (!n.precededByHostOrOp && prevNetizenEntity && prevNetizenEntity !== entityId) {
        addEdge(entityId, prevNetizenEntity);
      }
      prevNetizenEntity = entityId;
    }

    // 按冲突度降序 + 确定性哈希平局决胜进行一次性图着色（每个作者实体仅赋值一次）
    const entities = [...conflicts.keys()].sort((a, b) => {
      const degDiff = conflicts.get(b)!.size - conflicts.get(a)!.size;
      return degDiff !== 0 ? degDiff : this.deterministicHash(a) - this.deterministicHash(b);
    });

    const colorIdx = new Map<string, number>();
    for (const entityId of entities) {
      const usedByNeighbors = new Set<number>();
      for (const nb of conflicts.get(entityId)!) {
        const c = colorIdx.get(nb);
        if (c !== undefined) usedByNeighbors.add(c);
      }
      const seed = this.deterministicHash(`${this.postId}|${entityId}`) % this.poolSize;
      let chosen = seed;
      for (let offset = 0; offset < this.poolSize; offset++) {
        const cand = (seed + offset) % this.poolSize;
        if (!usedByNeighbors.has(cand)) { chosen = cand; break; }
      }
      colorIdx.set(entityId, chosen);
      entitySlotMap.set(entityId, `NETIZEN_SLOT_${chosen}`);
    }

    // 兜底检查：若高阶团导致相邻网友仍同槽位，标记插入主持人短过渡词隔离相邻边
    const insertHostBridgeBeforeUnitIds = new Set<string>();
    let lastSlot: string | null = null;
    for (const n of nodes) {
      const slot = (n.isOp && !n.isAnonymous)
        ? "OP_DEDICATED"
        : entitySlotMap.get(n.isAnonymous ? `anon_${n.unitId}` : `auth_${n.authorId}`)!;
      if (!n.precededByHostOrOp && lastSlot === slot && slot !== "OP_DEDICATED") {
        insertHostBridgeBeforeUnitIds.add(n.unitId);
      }
      lastSlot = slot;
    }
    return { entitySlotMap, insertHostBridgeBeforeUnitIds };
  }

  private deterministicHash(input: string): number { /* SHA-256 首 32 位无符号整数 */ return 0; }
}
```

### 6.2 公私双域缓存物理隔离与每用户 DEK 密码学擦除架构
为杜绝私有/付费内容跨账号泄漏与缓存命中时序侧信道探测，PAL 网关与存储层按会话 `effective_cache_domain` 执行严格的物理分流：
1. **公开免登缓存域（`PUBLIC`）**：
   * 仅限白名单内明确公开免登帖生成的文本译文、导播脚本与音频切片读写此域，音频缓存命中率纳入 $\eta_{\text{pub}}$ 统计。
   * 音频内容寻址键计算：`pub_aud_v24_` + `SHA-256(schema_ver | server_text_sha256 | target_lang | provider_id | resolved_voice_id | emotion_enum | region_watermark_profile | audio_codec_profile)`（必须在查缓存前解析出真实厂商与目标音色 ID，并绑定经 TTS 入口清洗重算的 `server_text_sha256` 与编码配置 `audio_codec_profile`，与 `docs/lld/backend.md` 音频切片语义缓存键完全一致）。命中缓存时跳过云端 TTS 合成，直接签发边缘加速流，P95 首包响应 $\le 300\text{ ms}$。
   * 受公共缓存生存时长 $T_{\text{pub\_ttl\_hours}}$ 约束，并支持管理后台在违规/侵权场景下写入本区 `cache-denylist` 实现快速全区禁读下架。
2. **私有账号独享加密缓存域（`PRIVATE`）**：
   * 凡涉及本地登录态抓取或非公开白名单域名的会话，**严禁查询或写入 `PUBLIC` 域索引**。
   * 允许文本产物与音频切片在区域对象存储中以**账号独享、静态加密**形态落盘缓存：强制按单向不可逆账号作用域哈希 $H_{\text{acct}}$ 物理分桶隔离，并使用由区域 KMS 信封托管的**每用户独立数据加密密钥（`DEK`，持久化于 `user_keys` 表）**执行 `AES-256-GCM` 加密；所有读取接口强制核验请求方 $H_{\text{acct}}$，跨账号访问底层物理返回 `403 PRIVATE_CACHE_FORBIDDEN`。
   * **生存上限与密码学擦除**：私有对象统一受最长存活时长 $T_{\text{priv\_ttl\_hours}}$ 生命周期规则约束；用户触发 `DELETE /v3/account/erasure` 时，服务端立即物理销毁 `user_keys` 中该用户的独立 `DEK` 实现密码学擦除（使任何残留密文永久不可解密），并同步级联清理私有对象前缀与假名化账本关联键。

### 6.3 离线音色增益标定与在线单遍限幅编码链路
为同时满足首包低延迟指标、跨音色响度一致性与双区域合规标识要求，系统采用**“离线音色增益标定 + 在线单遍限幅编码 + 端侧实时混音”**管线：
* 研发测试台架按各厂商音色离线测量并标定固定增益补偿值 $G_{\text{voice\_db}}$（写入版本化配置 `config/voices/`），确保整篇合成自然收敛至目标综合响度 $L_{\text{target\_lufs}}$（参考初值 `-16 LUFS`）；
* 线上语音合成入口先完成 SSML 与控制符清洗并重算送音文本摘要 `server_text_sha256`，随后由服务端通过无 Shell 参数化 `FFmpeg` 单遍管道施加固定增益 $G_{\text{voice\_db}}$、执行在线真峰值硬限幅（$\le P_{\text{peak\_dbtp}}$，默认 `-1 dBTP`）、嵌入双区域合规隐式数字水印与 AI 生成元数据，统一编码输出 **`AAC (.m4a)`** 切片并计算 `audio_sha256`；

```text
                       [ 待合成语句文本 (经 SSML 清洗并重算 server_text_sha256) ]
                                         │
                  ┌──────────────────────┴──────────────────────┐
                  ▼ (命中有效 PUBLIC / 本账号 PRIVATE 缓存)       ▼ (缓存未命中)
     [ 读取已编码 AAC (.m4a) 切片 ]                 [ 流式 TTS 合成 (截断保护: T_utt_max_sec / T_sil_max_ms) ]
                  │                                             │
                  │                                             ▼
                  │                                [ 在线单遍声学管线 (FFmpeg 参数数组调用) ]
                  │                                [ 离线增益 G_voice_db -> -1 dBTP 真峰值限幅 ]
                  │                                [ 双区隐式数字水印 -> AAC (.m4a) 编码与摘要签名 ]
                  │                                             │
                  └──────────────────────┬──────────────────────┘
                                         ▼ (SSE 滑动窗口 + 音频分片直达端侧)
+---------------------------------------------------------------------------------------------------+
|                                   客户端原生多轨混音引擎 (AVAudioEngine)                            |
|                                                                                                   |
|  云端 AAC 音频流 (动态预加载缓冲 + SHA-256 帧校验) ─────────────────────────┐                        |
|  本机离线语音 PCM (AVSpeechSynthesizer.write) ─────────────────────────────┼──► [ Master Limiter ] |
|  Chapter 0 原视频音轨 (NATIVE_TRACK) ──► [ 实时 Single-pass AGC ] ──────────┤    (-1 dBTP 硬限幅)  |
|  本地微音效集 (Earcons: 调频/切章/打点/降级) ────────────────────────────────┘           │         |
|                                                                                        ▼         |
|                                                                             [ 扬声器 / 耳机 / 车载 ]|
+---------------------------------------------------------------------------------------------------+
```

### 9.2 隐私合规可观测性与核心 SLO 监控矩阵
全链路微服务通过 `X-Trace-ID` 串联分布式追踪，但**可观测性采集器强制剥离用户真实身份标识与原帖/评论正文字符串**（仅采集匿名 `ephemeral_task_id`、区域代码、语种代码、状态枚举与耗时数值）。

| 监控指标名称 | 指标类型 | 目标 SLO 阈值 | 告警级别与触发条件 |
| :--- | :--- | :--- | :--- |
| **`ttfa_same_lang_cold_ms`** | Histogram | P95 $\le 1500\text{ ms}$ | P1：连续 2 分钟 P95 $> 2000\text{ ms}$ |
| **`ttfa_cross_lang_cold_ms`** | Histogram | P95 $\le 2800\text{ ms}$ | P1：连续 2 分钟 P95 $> 3500\text{ ms}$（端侧 $500\text{ ms}$ 内必出调频等待音） |
| **`ttfa_cache_hit_ms`** | Histogram | P95 $\le 300\text{ ms}$ | P2：连续 5 分钟 P95 $> 500\text{ ms}$ |
| **`client_dom_clean_latency_ms`** | Histogram | P95 $\le 120\text{ ms}$ | P2：新版本端侧解析耗时 P95 $> 150\text{ ms}$ |
| **`audio_playback_stall_ratio`** | Gauge | $\le 0.1\%$ | P1：会话中途缓冲卡顿率 $> 0.5\%$ |
| **`client_sha256_verify_fail_total`** | Counter | $= 0$ | **P0**：出现任意单次端侧原文指纹或音频摘要校验不匹配即刻阻断告警 |
| **`private_cache_cross_access_total`** | Counter | $= 0$ | **P0**：检测到任何跨会话/跨账号访问私有域路径行为即刻触发安全熔断 |
| **`online_guard_injection_hit_total`** | Counter | 线上实时拦截 $100\%$ | P1：高频命中串场词污染或跨语种谐音引流尝试，触发源域名风控审计 |
| **`pal_public_cache_hit_ratio`** | Gauge | $\ge \eta_{\text{pub}}$ | P2：公开域缓存命中率持续低于目标基线 |
| **`pal_hedged_failover_rate`** | Gauge | $< 1\%$ | P1：1 分钟内触发主备对冲切换比例 $> 5\%$ 或全线降级 $> 0.1\%$ |
