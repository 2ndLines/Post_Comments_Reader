# Post&Comments Reader 架构设计 · 00 总览与共享规范

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.3（2026-12-01） |
| v1.3 变更 | 按 [ADR 0014](../adr/0014-web-ui-antd.md)（D-C）同步：`packages/ui`（`@pcr/ui`）改用 Ant Design 6（含内置 `Form` 与 `Table`）并保留 Tailwind CSS v4 布局层 |
| v1.2 变更 | 按 06 已决定事项同步（D-B、D-C、D-G、D-I）：流式通道改为 SSE（§3.1 消息定义改为指向 `streams.ts`）；OpenAPI 产物改为 `generated/converged-v3.openapi.json`；`packages/ui` 改为 Tailwind 4 + Radix / shadcn。§3.1 契约目录与基础枚举改为按 `packages/contracts/src` 现状导出；§1 系统图与 §4 标识、错误改为现行流式会话（去掉 `jobs` 与 Redis Streams 拆分） |
| v1.1 变更 | 新增 05 文档索引；待决策项 D9–D16（D16：未决事项一律取各表「未决前的默认」）；`ErrorCode` 增加 `DAILY_LIMIT`、`AUTH_REVOKED`、`SERVICE_PAUSED`、`BRANCH_DISABLED`、`SITE_RULE_DISABLED`；`config/` 补齐 `clients`、`regions`、`privacy`、`ops`、`review-accounts`、`vendors/pricing`；依据改为主 PRD v2.7 草案与三份子 PRD；新增 `config/credit-rates/<region>.yaml`（统一额度池费率系数）与 `vendors/pricing/<region>.yaml`（渠道单价），`quota.update` 改为 `remainingMc` |
| 依据 | 主 PRD v2.7 草案；《iOS 客户端 PRD》v1.3、《管理后台 PRD》v1.3、《测试台架 PRD》v1.3；在线文档《技术选型分析》（Claude 文档）的两个标签页：「技术选型分析」页（选型结论与各端选型）与「完整技术架构」页（下文简称「完整技术架构」，即在线版系统架构设计） |
| 读者 | 参与开发的工程师与 AI 编码代理 |
| 本文范围 | 文档索引、系统边界、仓库结构、共享包、跨端约定、待决策项 |

本套架构文档共 6 份，每份可以单独阅读（配套的产品文档：主 PRD v2.7 草案、《iOS 客户端 PRD》v1.3、《管理后台 PRD》v1.3、《测试台架 PRD》v1.3 与《业务闭环评审》）：

| 文件 | 内容 |
| --- | --- |
| `00-overview.md` | 本文：总览、仓库结构、共享包与跨端约定 |
| `01-ios-client.md` | iOS 客户端：模块、DesignSystem 组件库、页面、数据、采集、播放、后台、安全、测试 |
| `02-backend.md` | 后端服务：模块、接口、关键时序、数据模型、库清单、部署 |
| `03-admin-console.md` | 管理后台：页面、组件库、权限、数据层、配置发布 |
| `04-testbench.md` | 后端 Web 测试台架：runner、fixture 格式、门禁、报告 |
| `05-toolchain-and-resources.md` | 全阶段资源清单与使用规范：服务器与云服务、三方库、开发工具与 CI、AI 助手扩展（依赖的唯一登记处） |

---

## 1. 系统边界

```mermaid
flowchart LR
  subgraph Device[用户设备]
    APP[iOS 主 App]
    EXT[Share Extension]
  end
  subgraph Region[区域部署单元（国内 / 海外各一套）]
    EDGE[WAF + ALB]
    BFF[bff]
    ADM[admin-api]
    PG[(PostgreSQL)]
    RD[(Redis)]
    OS[(对象存储)]
  end
  subgraph Internal[内部工具]
    AWEB[管理后台 Web]
    TB[测试台架 Web + runner<br/>仅预发]
  end
  subgraph Vendors[区内外部供应商]
    LLM[LLM / 机审]
    TTS[TTS]
    APPLE[Apple]
  end

  APP -->|HTTPS + SSE| EDGE --> BFF
  BFF --> RD
  BFF --> LLM
  BFF --> TTS
  BFF --> OS
  APP -->|签名 URL| OS
  APPLE -->|服务器通知| BFF
  AWEB -->|零信任网关| ADM --> PG
  BFF --> PG
  TB -.-> BFF
```

现行编排与合成都在 `bff` 进程内完成；`orchestrator`、`audio-worker` 的横向拆分是目标设计（未实施，依赖 D-D，见 02 §3.1）。

核心约束（细节见各端文档）：

1. 国内区与海外区是两套独立部署，不共享账户库和业务数据；同一份代码、同一个镜像、同一套 Pulumi 定义。
2. 第三方站点的登录凭证只存在用户手机的 Keychain 中，服务端没有代抓能力。
3. 同语种播报原文零篡改：LLM 只输出 `unit_id` 顺序、情绪与模板化串场；TTS 读取客户端提交的 `clean_text`。
4. 外部供应商只收到随机任务 ID，不收到用户 ID；海外走 ZDR 通道。
5. 共享配置（提示词、schema、站点规则、音色表、开关）以 Git 为唯一来源，CI 签名后两区发布。

---

## 2. 仓库结构

单仓（monorepo）。TypeScript 部分用 pnpm workspaces + Turborepo，iOS 用 XcodeGen + SPM。

```text
post-reader/
├─ AGENTS.md                       # 仓库级 AI 代理规则（CLAUDE.md 引用此文件）
├─ apps/
│  ├─ ios/                         # 见 01-ios-client.md
│  ├─ server/                      # 见 02-backend.md
│  ├─ admin-web/                   # 见 03-admin-console.md
│  └─ testbench/                   # 见 04-testbench.md（web/ + runner/）
├─ packages/
│  ├─ contracts/                   # zod schema、OpenAPI 生成、WS 消息、错误码
│  ├─ canonical-spec/              # 清洗与摘要规格、黄金向量、TS 参考实现
│  ├─ ui/                          # 管理后台与测试台架共用的 React 组件库
│  ├─ config-schema/               # config/ 目录下各类配置文件的 zod 校验
│  └─ tooling/                     # tsconfig、biome、vitest 共享配置
├─ config/                         # 配置即代码（见第 5 节）
├─ evals/                          # promptfoo 配置与 fixtures
├─ infra/                          # Pulumi
├─ docs/
│  ├─ architecture/                # 本套文档
│  ├─ adr/                         # 架构决策记录
│  ├─ specs/                       # 功能级任务规格
│  └─ runbooks/                    # 运维手册
├─ .github/workflows/
├─ package.json  pnpm-workspace.yaml  turbo.json  biome.json  lefthook.yml
└─ .nvmrc  .xcode-version
```

### 2.1 依赖方向

```mermaid
flowchart BT
  tooling[tooling]
  contracts[contracts]
  spec[canonical-spec]
  cfg[config-schema]
  ui[ui]
  server[apps/server]
  admin[apps/admin-web]
  tb[apps/testbench]
  tooling --> contracts
  tooling --> spec
  tooling --> cfg
  contracts --> server
  spec --> server
  cfg --> server
  contracts --> admin
  contracts --> tb
  ui --> admin
  ui --> tb
  server -. 库形式引入 .-> tb
```

- `packages/*` 不依赖 `apps/*`；`apps/*` 之间不互相依赖。唯一例外：`testbench/runner` 以库的形式引入 `apps/server` 的 `pipeline` 等模块（通过 `apps/server` 导出的 `@post-reader/server/pipeline` 子路径），以便在每一步挂检查点。
- iOS 不依赖 TS 包，但消费两样产物：`packages/contracts/generated/converged-v3.openapi.json`（由 swift-openapi-generator 生成 Swift 客户端，D-I）与 `packages/canonical-spec/vectors/*.json`（Swift 侧黄金向量测试）。

### 2.2 根命令

| 命令 | 作用 |
| --- | --- |
| `pnpm i` | 安装 |
| `pnpm verify` | Biome + typecheck + 单元测试（代理宣称完成前必须通过） |
| `pnpm test:int` | 集成测试（Testcontainers：PostgreSQL、Redis） |
| `pnpm contracts:gen` | zod → `generated/converged-v3.openapi.json` 与 iOS 路由常量 `ConvergedApiRoute`（D-I 落地后由 iOS 生成器消费该 OpenAPI） |
| `pnpm spec:vectors` | 运行 TS 侧黄金向量 |
| `pnpm db:migrate:new <name>` | `drizzle-kit generate` |
| `pnpm dev` | Docker Compose 起本地依赖 + 各 app 的 dev 模式 |
| `make -C apps/ios project` | XcodeGen 生成工程 |
| `make -C apps/ios test` | `xcodebuild test`（模拟器） |

---

## 3. 共享包

### 3.1 `packages/contracts`

端云契约的唯一来源。

```text
packages/contracts/
├─ src/
│  ├─ common.ts          # 基础枚举（RegionCode、TierCode、EmotionTag、ErrorCode 等）与通用 schema
│  ├─ streams.ts         # CanonicalUnit、DirectorPrefs、SSE 事件联合 StreamEventUnionSchema（字段 `event`；D-B）
│  ├─ routes.ts          # 路由注册表：CLIENT / WEBHOOK / PROBE / ADMIN / TESTBENCH_API_ROUTES 及请求、响应 schema
│  ├─ admin.ts           # 管理端领域 schema（角色、会话、审计、配置发布等）
│  ├─ testbench.ts       # 测试台架领域 schema
│  ├─ zod-introspection.ts # 读取 zod 4 检查定义（供 swift-emitter 使用）
│  ├─ swift-emitter.ts   # zod → Swift 结构体（阶段 4 随 D-I 退役）
│  ├─ codegen.ts         # 汇总生成全部产物
│  ├─ cli.ts             # `pnpm contracts:gen` / `contracts:check` 入口
│  └─ index.ts
└─ generated/converged-v3.openapi.json   # 生成产物（D-G），入库，`contracts:check` 校验与源一致
```

iOS 侧生成产物：`ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift`（`ConvergedApiRoute`）与 `GeneratedConvergedContracts.swift`。

**基础枚举**

权威定义为 `packages/contracts/src/common.ts`；下表由该文件导出（2026-11-29），只作索引，取值以源码为准。

| 类型 | 取值 |
| --- | --- |
| `CacheDomain` | `PUBLIC` · `PRIVATE` |
| `CallerSource` | `client_stream_plan` · `client_stream_tts` · `workbench_clean` · `workbench_translate` · `workbench_script_gen` · `workbench_prompt_evolve` · `workbench_tts_batch` · `workbench_tts_audition` · `admin_feed_summarize` · `admin_feed_warmup` · `ops_llm_probe` |
| `CurrencyCode` | `CNY` · `USD` |
| `DensityTier` | `BRIEF` · `STANDARD` · `DEEP` |
| `EarconCue` | `TUNING_WAIT` · `TOPIC_SWITCH` · `BOOKMARK_CONFIRM` · `FALLBACK_ALERT` · `MAIN_POST_OPEN` · `DEPTH_SHIFT` · `OFFLINE_FALLBACK` |
| `EmotionTag` | `NEUTRAL` · `EMPHATIC` · `SARCASTIC` · `LAUGHING` · `DOUBTFUL` · `SOLEMN` · `EXCITED` · `WHISPER` |
| `ErrorCode` | `AUTH_UNAUTHENTICATED` · `AUTH_REVOKED` · `REGION_MISMATCH` · `QUOTA_EXHAUSTED` · `TIER_UPGRADE_REQUIRED` · `DAILY_FUP_EXCEEDED` · `REVISION_CONFLICT` · `PRIVATE_CACHE_FORBIDDEN` · `SERVER_TTS_UNAVAILABLE_FALLBACK` · `INTEGRITY_HASH_MISMATCH` · `INVALID_PAYLOAD` · `RESOURCE_NOT_FOUND` · `ADMIN_UNAUTHENTICATED` · `ADMIN_REAUTH_REQUIRED` · `ADMIN_SESSION_IDLE_EXPIRED` · `ADMIN_REGION_MISMATCH` · `ADMIN_RBAC_FORBIDDEN` · `MAKER_CHECKER_VIOLATION` · `COMPENSATION_CAP_EXCEEDED` · `EXPORT_LIMIT_EXCEEDED` · `EXACT_CREDENTIAL_REQUIRED` · `CONFIG_SIGNATURE_INVALID` · `GATE_ATTESTATION_INVALID` · `FLAG_DURATION_EXCEEDED` · `BUDGET_LIMIT_EXCEEDED` · `STAGING_MUTATION_FORBIDDEN` · `PRODUCTION_RUNNER_FORBIDDEN` · `INVALID_EMAIL` · `INVALID_EMAIL_CODE` · `EMAIL_CODE_EXPIRED` · `AUTH_RATE_LIMITED` · `INVALID_CREDENTIALS` · `SERVICE_UNAVAILABLE` · `CLIENT_UPGRADE_REQUIRED` · `SERVICE_MAINTENANCE` · `CROSS_LANG_DISABLED` · `DATA_EXPORT_IN_PROGRESS` · `COMPLAINT_NOT_SUPPORTED_IN_REGION` |
| `EvidenceMode` | `MOCK` · `REPLAY` · `LIVE` · `DEVICE` |
| `MediaOnlyType` | `NONE` · `IMAGE` |
| `PerPostOverride` | `AUTO` · `TRANSLATED_ONLY` · `ORIGINAL_AUDIO` |
| `PlaybackStyle` | `SOLO_RADIO` · `ROUNDTABLE` · `FIRESIDE` · `RAPID_FIRE` · `CROWDSOURCED_LIST` |
| `RegionCode` | `CN-Region` · `Global-Region` |
| `TargetLanguageCode` | `zh-CN` · `zh-TW` · `en-US` · `en-GB` · `ja-JP` · `ko-KR` · `es-ES` · `fr-FR` · `de-DE` · `pt-BR` · `it-IT` · `ru-RU` · `id-ID` · `th-TH` · `vi-VN` · `ar-SA` |
| `TierCode` | `FREE` · `PLUS` · `PRO` |
| `UnitKind` | `POST_BODY` · `VIDEO_TRANSCRIPT` · `COMMENT` |
| `UtteranceKind` | `HOST_TRANSITION` · `SAME_LANG_VERBATIM` · `CROSS_LANG_TRANSLATED` · `MEDIA_NOTICE` |
| `VideoChapterMode` | `NONE` · `SKIP_BGM` · `NATIVE_TRACK` · `LOCAL_ASR_TRANSLATE` |

**流式事件（已由 D-B 取代原 WebSocket 设计）**

流式通道为 SSE（`POST /v3/streams/orchestrate`，`text/event-stream`），事件是以 `event` 为判别字段的联合类型，权威定义为 [`packages/contracts/src/streams.ts`](../../packages/contracts/src/streams.ts) 的 `StreamEventUnionSchema`（`session_opened`、`session_meta`、`chapter_open`、`utterance_ready`、`window_paused`、`metering_checkpoint`、`quota_exhausted_handover`、`stream_complete`、`stream_error`）。续拉、跳转与偏好变更不走流内上行消息，而是带签名的 HTTP 请求，携带 `resume_cursor` 与 `controller_epoch` / `demand_revision`，过期请求返回 409。决定依据见 [06 §5](06-tech-stack-and-architecture.md#5-待决策项) D-B。

规则：只增加可选字段或新事件类型；客户端遇到未知 `event` 必须忽略而不是报错。

### 3.2 `packages/canonical-spec`

```text
packages/canonical-spec/
├─ SPEC.md               # 清洗步骤、摘要算法、版本历史
├─ vectors/
│  ├─ cjk.json
│  ├─ emoji-zwj.json
│  ├─ bidi.json
│  ├─ zero-width.json
│  ├─ html-entities.json
│  ├─ whitespace.json
│  └─ edge-cases.json    # 空串、超长、仅 emoji、仅空白
└─ src/
   ├─ clean.ts           # 参考实现
   ├─ hash.ts
   └─ vectors.test.ts
```

清洗与摘要规则（`schemaVersion = 1`）：

1. 解码 HTML 实体 → 2. NFC → 3. 删除 C0/C1 控制字符（保留 `\n`）、BOM、U+200B、U+2060、U+202A–U+202E、U+2066–U+2069 → 4. U+200C/U+200D 仅在 emoji 序列或文字连写上下文中保留 → 5. 换行统一为 `\n`，连续空行折叠为一个，首尾空白去除 → 6. 不在本阶段做 SSML 转义（待决策项 D3）。

```text
H_i = hex( SHA256( lp(unitId) ‖ lp(authorId) ‖ lp(cleanText) ) )
lp(x) = uint32_be(len(utf8(x))) ‖ utf8(x)
```

向量格式：

```json
{
  "name": "family-emoji-kept",
  "raw": "我家 👨‍👩‍👧 去了",
  "unitId": "c_123",
  "authorId": "u_9",
  "expectedClean": "我家 👨‍👩‍👧 去了",
  "expectedHash": "<64 hex>"
}
```

TS（Vitest）与 Swift（Swift Testing）两侧都必须 100% 通过；规则变更升级 `schemaVersion` 并新增向量，旧向量保留。

### 3.3 `packages/ui`

管理后台与测试台架共用的 React 组件库（`@pcr/ui`），基于 Ant Design 6（`antd@6`，经 `@pcr/ui` 统一封装 `<StyleProvider layer>` 与 `<ConfigProvider locale={zhCN}>`）并保留 Tailwind CSS v4 作为布局与专用可视化层（D-C，[ADR 0014](../adr/0014-web-ui-antd.md)）。组件清单见 `03-admin-console.md` 第 4 节；测试台架专用组件见 `04-testbench.md` 第 5 节。

### 3.4 `packages/config-schema`

为 `config/` 目录中每类文件提供 zod schema；CI、`admin-api`、`testbench` 共用。

---

## 4. 跨端约定

### 4.1 命名

| 对象 | 约定 | 示例 |
| --- | --- | --- |
| 数据库表 / 列 | `snake_case`，表名复数 | `quota_ledger.idempotency_key` |
| TS 类型 / 组件 | `PascalCase` | `CanonicalPost`、`JobTimeline` |
| TS 变量 / 函数 | `camelCase` | `createJob` |
| JSON 字段（API、WS） | `camelCase` | `audioSha256` |
| Redis 键 | 冒号分段 | `rl:daily:{userId}:{yyyymmdd}` |
| Swift 类型 | `PascalCase`；协议用名词或 `-ing` | `PlaybackCoordinator`、`AudioCaching` |
| 文件 | TS `kebab-case.ts`；Swift 与类型同名 | `llm-gateway.ts`、`PlaybackEngine.swift` |
| 配置版本 | `<task>@<semver>` | `select@1.3.0` |

### 4.2 ID

- 服务端主键：UUIDv7（应用生成）。
- 任务 ID：流式会话以 `ephemeral_task_id`（`tsk_` 前缀的随机值，由服务端生成，续拉时经 `resume_cursor` 带回）标识，作为发往外部供应商的唯一标识；编排与模型调用基座只见此 ID，不见用户 ID。
- 客户端本地：`post_key = sha256(site + ":" + postId)` 前 32 位 hex。

### 4.3 时间与语言

- 时间一律 UTC ISO 8601 传输，展示时本地化。
- 语言代码使用 BCP 47（`zh-CN`、`en-US`）；Tier 定义见 PRD 5.1，集中放在 `config/langs.yaml`。

### 4.4 错误

- HTTP：RFC 9457 `application/problem+json`，含 `code`（`ErrorCode`）与 `traceId`。
- SSE：`stream_error` 事件的错误码复用同一枚举。
- 客户端只按 `code` 分支处理，不解析 `detail` 文本。

### 4.5 日志与隐私红线（所有端）

不记录：帖子正文、评论、译文、URL、Cookie、邮箱、`Authorization` 头、用户 ID 与内容的关联。允许记录：`traceId`、`taskId`、`region`、站点 ID、错误码、耗时、字节数。

---

## 5. 配置即代码（`config/`）

```text
config/
├─ langs.yaml                 # 语种 Tier、默认 target_lang 映射
├─ tiers.yaml                 # 档位权益：可用 density、weights、style，Q_* 默认值
├─ quotas.yaml                # R_daily、令牌桶参数、配额重置口径、公共缓存扣费口径、补偿上限
├─ credit-rates/<region>.yaml # 统一额度池费率系数：渠道 × 计价单位 → 毫点（服务端包；客户端包只带「额度说明」的参考消耗）
├─ prompts/<task>/<semver>.md
├─ schemas/<task>/<semver>.ts # 结构化输出 zod
├─ transitions/<lang>.yaml    # 串场句式模板（带槽位）
├─ voices/<region>.yaml       # 槽位 → 厂商音色、标定增益
├─ routing/<region>.yaml      # task → 主/备渠道（渠道 ID = 区域.厂商.模型.线路，计费两层共用）、超时
├─ vendors/pricing/<region>.yaml # 渠道单价：渠道 × 计价单位 → 本区币种微单位（后台成本指标与台架成本报告共用，评审 F25）
├─ site-adapters/<site>.json  # 站点提取规则
├─ allowlist.yaml             # 公开免登白名单（可进共享缓存）
├─ flags.yaml                 # 特性开关（含运行时开关白名单）
├─ clients.yaml               # 客户端最低 / 建议版本、客户端展示开关
├─ regions.yaml               # 各区允许的 App Store 店面（主 PRD U14）
├─ privacy.yaml               # 注销与导出时限、诊断默认值、保留期
├─ ops.yaml                   # 灰度自动回滚阈值、风控倍数
├─ review-accounts.yaml       # 审核演示账号（邮箱哈希 + 密钥引用，仅生产区生效）
└─ compliance/<region>.yaml   # 模型备案公示、合成标识资源版本、投诉时限与类别
```

发布流程：PR → CI 校验 schema 与评测门禁 → 合并 → 打包并以 Ed25519 签名 → 上传两区 `config-bundles` 为候选 → 后台 `publisher` 发布（可灰度）→ 服务端 5 分钟内生效、客户端前台时拉取验签。

配置包结构：

```json
{
  "kind": "server" ,
  "version": "2026.11.26-3",
  "createdAt": "2026-11-26T03:00:00Z",
  "gitSha": "abc1234",
  "files": { "routing/cn.yaml": "<base64>", "...": "..." },
  "evalReport": "https://…/runs/123"
}
```

`kind` 分 `server`（服务端用，含提示词与路由）与 `client`（客户端用，只含站点规则、白名单、开关、合规公示、「额度说明」的参考消耗），客户端包里不包含任何提示词。

---

## 6. 环境

| 环境 | 用途 | 数据 |
| --- | --- | --- |
| `local` | Docker Compose：PostgreSQL 18、Valkey、S3 兼容本地存储（SeaweedFS）、Mailpit、厂商 Mock | 合成 |
| `cn-staging` · `intl-staging` | 预发；测试台架；TestFlight | 合成 / 公开样本 |
| `cn-prod` · `intl-prod` | 生产 | 真实 |

---

## 7. 待决策项

| ID | 事项 | 默认方案（未决前按此开发） | 影响文档 |
| --- | --- | --- | --- |
| D1 | 国内 / 海外是否两个 Bundle ID | 两个 Bundle ID，每个包固定一个区 | 01、02 |
| D2 | 命中他人生成的公共缓存是否扣额度 | 命中的音频按所在档位的语音合成费率扣，未实际调用的文本生成与翻译不扣；可由开关改为不扣（主 PRD U3） | 02 |
| D3 | SSML 转义放清洗还是 TTS 边界 | TTS 边界 | 00、01、02 |
| D4 | PRD 12.6 自然度评测模型 | 待定；先实现评测接口与人工打分对照 | 04 |
| D5 | `T_quota_reset` 口径 | 配置项，默认自然月 | 02、03 |
| D6 | Tair 与 BullMQ 兼容性 | 预发验证；不兼容换 Redis 社区版兼容实例 | 02 |
| D7 | 海外区放欧盟还是美国 | 代码按 N 区实现，部署前定 | 02 |
| D8 | 最低 iOS 版本 | iOS 18 | 01 |
| D9 | Node.js 基线 | Node 26 LTS（原 24）；V1 验证不通过则回退 24 | 02、04、05 |
| D10 | PostgreSQL 基线 | 18（原 17），两区同一大版本 | 00、02、05 |
| D11 | 订阅事件如何改变档位与配额 | 主 PRD v2.7 草案 §11.4 | 02、03、04 |
| D12 | 数据保留期 | 主 PRD v2.7 草案 §9.5 | 02 |
| D13 | 国内投诉举报时限、实名认证、数据导出时限 | 投诉入口国内必做；不做实名；导出海外 30 天（主 PRD v2.7 §13 U5、U7、U9） | 02、03 |
| D14 | 主 PRD v2.7 草案是否定稿 | 未定稿前按草案开发，草案第 13 节各项取默认 | 全部 |
| D15 | 可豁免门禁清单 | G6、G8、G11、G15（测试台架 PRD TB-WAIVE-02） | 04 |
| D16 | 各 PRD 待确认事项未决时如何开发 | 一律取各表「未决前的默认」列：主 PRD v2.7 第 13 节、iOS PRD 第 10 节、管理后台 PRD 第 10 节、测试台架 PRD 第 10 节；确认后只改配置与文档 | 全部 |
