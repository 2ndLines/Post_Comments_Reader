# Post&Comments Reader 系统功能模块全景清单与依赖关系规约

* **文档版本**：v1.1.0
* **权威上游基线**：`docs/prd.md`（PRD v2.6.0）、`docs/sdd.md`（SDD v2.7.0）、`docs/master_development_plan.md`（v1.4.0）及 `contracts/` 契约目录（注：文档基线已移除免登开箱并升级为全端强制登录，涉及样帖鉴权与未登录分享拦截的契约及代码待下一阶段同步收敛）
* **一键巡检命令**：`make status-inventory`（底层执行 `scripts/verify-module-inventory.mjs`）

---

## 一、管辖边界与状态标识声明

### 1.1 主管收录范围（In-Scope）与绝对排他范围（Out-of-Scope）
* **主管收录范围（In-Scope）**：本文档专门面向系统验证（Verification）与工程进度透明化，仅主管以下事项：
  * 区分前端（移动端 iOS）与后端服务的功能模块树形分解（一级功能域 $\rightarrow$ 二级功能模块 $\rightarrow$ 按复杂程度必要展开的三级子功能）；
  * 前端内部模块依赖约束、后端内部及跨服务依赖约束、以及前后端跨端通信与状态耦合关系；
  * 各末级功能模块的当前工程状态、量化验收标准与可直接复现运行的验证入口及源码/测试落点映射。
* **绝对排他范围（Out-of-Scope）**：
  * **产品排除禁区（沿用权威基线硬禁令）**：严禁建设任何本地手机截图上传与光学字符识别（OCR）模块、针对第三方平台公开原帖及评论正文的个人隐私掩码/脱敏算子、针对第三方内容平台的反爬对抗逻辑，以及自由文本提示词或热榜推荐流能力；
  * **外部权威归口领域**：商业业务流程与用户体验目标归口 `docs/prd.md`；系统分层架构、数学模型与状态机推导归口 `docs/sdd.md`；跨端协议字段结构与接口契约细节归口 `contracts/`；研发协作分支策略归口 `docs/master_development_plan.md`。本文档不越界重复定义具体接口载荷或实现源码。

### 1.2 模块完成状态标识口径
为避免将“本地模拟通过”混同于“已具备生产云上部署能力”，全清单统一采用以下精确状态标识：

| 状态标识 | 工程含义 |
| :--- | :--- |
| **`已实现并验证通过`** | 内生业务逻辑、数据结构、并发约束与密码学契约已全部编写完成，且不依赖未接入的外部云厂商服务，已通过对应自动化静态检查与测试门禁。 |
| **`核心已完结（外部接口为本地模拟）`** | 领域状态机、安全门禁、算法算子、端口抽象与本地内存/确定性模拟适配器已全部完结并经自动化联调验证；仅真实生产云存储桶、商业模型/语音供应商接口、分布式 Redis 与系统级真机离线识别/翻译接入层尚待配置生产凭据与真实适配器。 |
| **`待开发`** | 按“核心与后端先行、表现层后置”原则规划至后续阶段，当前仅保留协议定义或占位空壳，尚未进入编码与测试验证。 |

---

## 二、符号说明与外部参数接口

本文档在验收标准中引用的跨规范工程符号与待标定参数统一定义如下。除标明“架构已锁定”的常量外，所有待实验标定或待精算参数均通过 `contracts/runtime_params.default.json` 参数化注入，严禁早熟硬编码：

| 符号代号 | 物理或工程意义 | 量纲与约束 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $H_i$ | 文本单元经端侧确定性清洗后的完整性加密指纹 | 256-bit 十六进制 `SHA-256` 摘要 | 架构已锁定 | `docs/sdd.md` |
| $[N_{\min}, N_{\max}]$ | 标准全景模式下单帖入选播报的评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$ | 待实验标定（配置注入） | `docs/prd.md`、`contracts/` |
| $N_{\text{brief}}, N_{\text{deep}}$ | 精简速听、深度穷尽模式下单帖入选评论条数上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 待实验标定（配置注入） | `docs/sdd.md`、`contracts/` |
| $N_{\text{pre}}, C_{\text{batch}}$ | 主程序亮屏期间向后预取帖子篇数与单帖预取评论上限 | 正整数（篇 / 条） | 待标定（配置注入） | `docs/prd.md`、`contracts/` |
| $N_{\text{redir}}, B_{\text{max}}$ | 外链抓取允许的最大重定向跳数与单次响应体字节上限 | 正整数跳数 / 字节（`Bytes`） | 安全阈值配置 | `docs/sdd.md`、`contracts/` |
| $c_{\text{dom}}, \tau_{\text{lineage}}$ | 端侧楼中楼回复结构实测置信度与准入阈值 | 无量纲实数，$c_{\text{dom}} \in [0, 1]$，$\tau_{\text{lineage}} \in (0, 1]$ | 待标定（配置注入） | `docs/sdd.md`、`contracts/` |
| $K_{\text{voice}}$ | 单帖会话内除主持人与楼主外网友声线池容量 | 正整数，硬约束 $K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/sdd.md` |
| $\eta_{\text{pub}}$ | 公开免登缓存域云端音频切片命中率目标 | 百分比，$\eta_{\text{pub}} \in (0, 100\%)$ | SLO 监控目标 | `docs/prd.md`、`docs/sdd.md` |
| $T_{\text{hedge}}, T_{\text{tts\_timeout}}$ | 主线 TTS 触发对冲请求提前量与首包超时判定阈值 | 毫秒（`ms`），$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | 待压测标定（配置注入） | `docs/sdd.md`、`contracts/` |
| $T_{\text{utt\_max}}, T_{\text{sil\_max}}$ | 抗声学注入单语句最大允许时长与单段连续静音硬上限 | 秒（`s`）/ 毫秒（`ms`） | 安全阈值配置 | `docs/sdd.md`、`contracts/` |
| $T_{\text{priv\_ttl}}$ | 私有音频缓存切片在云端对象存储的最长存活时间 | 分钟（`min`），播完即毁且受此上限兜底 | 安全阈值配置 | `docs/prd.md`、`contracts/` |
| $T_{\text{prev\_guard}}$ | 耳机三击切换“上一章节”与“章节内倒退 `15 s`”的分界阈值 | 秒（`s`） | 交互阈值配置 | `docs/prd.md`、`contracts/` |
| $M_{\text{bg\_ram}}$ | 音频后台播放期间客户端进程常驻运行内存上限 | 兆字节（`MB`） | 性能门禁阈值 | `docs/prd.md`、`contracts/` |
| $D_{\text{total}}, D_{\text{db\_hwm}}$ | 客户端本地总持久化磁盘上限与数据库高水位页回收阈值 | 兆字节（`MB`），$100\text{ MB} + D_{\text{db\_hwm}} < D_{\text{total}}$ | 性能门禁阈值 | `docs/prd.md`、`contracts/` |
| $Q_{\text{free}}, Q_{\text{plus}}, Q_{\text{pro}}$ | 免费、标准、旗舰档位月度按 `1.0x` 计云端合成时长配额 | 标准分钟/月 | 待商业精算标定（配置注入） | `docs/prd.md`、`contracts/` |
| $R_{\text{daily}}$ | 单账号单日大模型采编与重生成公平使用调用上限（FUP） | 次/日 | 待风控标定（配置注入） | `docs/prd.md`、`contracts/` |

---

## 三、全系统模块依赖关系规约

### 3.1 前端（移动端 iOS）内部模块依赖关系

客户端工程严格遵循单向无环依赖（DAG）与进程沙箱隔离原则：扩展进程与主程序通过 `App Groups Inbox` 异步信封解耦，主程序内部表现层与核心领域层通过协议（`Protocols`）解耦，同层功能模块禁止横向互相引用。

```mermaid
flowchart TB
  AppShell["AppShell (应用顶层装配入口 · 待开发)"]
  Features["Features (SwiftUI 视图与状态层 · 待开发)"]
  ShareExtUI["ShareExtension/UI (系统分享轻浮层 · 待开发)"]
  ShareExtEntry["ShareExtensionEntrypoint (扩展入口 · 已实现)"]
  AudioEngine["AudioEngine (流式核验/混音/盲操引擎 · 已实现)"]
  IngestKit["IngestKit (Inbox消费/按需WebKit/视频VAD · 已实现)"]
  ShareExtCore["ShareExtensionCore (防SSRF/限流传输/DOM清洗 · 已实现)"]
  SharedKitProto["SharedKit/Protocols (领域协议接口与状态枚举 · 已实现)"]
  SharedKitStore["SharedKit (模型/公钥信封/Keychain/加密库 · 已实现)"]
  InboxChannel["App Groups Inbox (tmp -> fsync -> rename 单向文件信封)"]
  ExclusiveKC["主程序独占 Keychain 访问组 (DEK / 私钥 / 站点Cookie)"]

  AppShell --> Features
  AppShell --> AudioEngine
  AppShell --> IngestKit
  AppShell --> SharedKitStore

  Features --> SharedKitProto
  AudioEngine --> SharedKitProto
  AudioEngine --> SharedKitStore

  IngestKit --> ShareExtCore
  IngestKit --> SharedKitProto
  IngestKit --> SharedKitStore

  ShareExtUI --> ShareExtEntry
  ShareExtEntry --> ShareExtCore
  ShareExtEntry --> SharedKitStore
  ShareExtCore --> SharedKitStore

  ShareExtEntry -.->|"单向公钥密封写信封"| InboxChannel
  InboxChannel -.->|"单进程私钥解密消费并擦除"| IngestKit
  IngestKit -.->|"读写"| ExclusiveKC
  SharedKitStore -.->|"硬件隔离绑定"| ExclusiveKC
```

| 依赖边 / 隔离边界 | 依赖类型与方向 | 核心架构约束与工程依据 |
| :--- | :--- | :--- |
| **`Features` $\rightarrow$ `SharedKit/Protocols`** | 编译期单向接口依赖（待开发） | 未来 UI 视图层与 `ViewModel` 仅允许依赖抽象控制流与状态协议，禁止直接操作 `EncryptedPostStore` 文件底层、混音缓冲区或网络传输器。 |
| **`ShareExtension` $\rightarrow$ `ShareExtensionCore` $\rightarrow$ `SharedKit`** | 严格扩展沙箱 API 子集依赖 | 仅允许链接极简无锁框架，编译期开启 `APPLICATION_EXTENSION_API_ONLY=YES`；绝对禁止链接 `IngestKit`、`WebKit`、`Vision`、`SQLite3` 或 `SQLCipher`，确保扩展内存峰值 $\le 15\text{ MB}$。 |
| **`PostCommentsShareExtension` $\dashrightarrow$ `IngestKit`** | 跨进程 `App Groups Inbox` 单向异步消息依赖 | 扩展进程与主程序绝不共享打开同一个 SQLite 文件（消除后台播放期间 `0xdead10cc` 系统强杀风险），仅通过公钥密封文件 `tmp_<uuid>.env` $\rightarrow$ `fsync` $\rightarrow$ 原子重命名投递。 |
| **`IngestKit` $\times$ `AudioEngine`** | 兄弟模块物理隔离（禁止横向 `import`） | 采集解析域与流式播放域互相不可见，统一通过 `SharedKit` 暴露的 `EncryptedPostStoring` 持久化接口与领域值类型完成异步数据交接。 |
| **主程序独占 Keychain 访问组** | 硬件级单向访问控制边界 | 主程序私钥、数据库主密钥与第三方平台站点 Cookie 仅限主程序内部 `KeychainStoring` 读取，扩展进程签名的 Entitlements 中物理不包含该访问组。 |

---

### 3.2 后端服务内部模块依赖关系

后端按领域职责拆分为**边缘接入与网关（`backend-bff`，TypeScript）**与**安全编排与在线门禁（`backend-orchestrator`，Python）**各自独立部署的服务。各服务内部采用端口与适配器 / 管道过滤器解耦，核心逻辑层绝不直接引用具体云基础设施或外部大模型实现。

```mermaid
flowchart TB
  subgraph BFF["backend-bff (区域独立边缘接入、计量与PAL网关 · TypeScript)"]
    BffIndex["index.ts (Hono 区域路由与SSE装配)"]
    BffPipeline["pipeline/* (安全门禁/流式会话/对冲TTS/GDPR擦除)"]
    BffDomain["domain/* (契约校验/防撞音着色/防套利计量/清洗)"]
    BffPorts["ports/index.ts (鉴权/账本/缓存/TTS/匿名编排抽象端口)"]
    BffLocalAdp["adapters/local/* (本地内存与WebCrypto模拟适配器 · 已实现)"]
    BffCloudAdp["adapters/cloud/* (Redis/R2/生产TTS真实适配器 · 待接入)"]

    BffIndex --> BffPipeline
    BffIndex --> BffLocalAdp
    BffPipeline --> BffDomain
    BffPipeline --> BffPorts
    BffLocalAdp -->|"实现"| BffPorts
    BffCloudAdp -.->|"未来替换实现"| BffPorts
  end

  subgraph AI["backend-orchestrator (匿名AI安全编排与门禁引擎 · Python)"]
    AiApp["app.py (FastAPI 内部接入路由)"]
    AiPipe["pipeline.py (主帖快轨与后台并发编排管道)"]
    AiCore["核心领域算子 (language_router / security_boundary / reranker / sanity_guard)"]
    AiContracts["contracts.py & ports.py (Pydantic禁额外字段契约与抽象端口)"]
    AiLocalAdp["offline_adapters.py (确定性离线聚类/翻译/合规模拟器 · 已实现)"]
    AiCloudAdp["cloud_adapters (备案与ZDR商业大模型/机审适配器 · 待接入)"]

    AiApp --> AiPipe
    AiPipe --> AiCore
    AiPipe --> AiContracts
    AiCore --> AiContracts
    AiLocalAdp -->|"实现"| AiContracts
    AiCloudAdp -.->|"未来替换实现"| AiContracts
  end

  BffPorts -->|"HttpBridgeOrchestratorAdapter / 生产mTLS (仅传 ephemeral_task_id)"| AiApp
```

| 依赖边 / 隔离边界 | 依赖类型与方向 | 核心架构约束与工程依据 |
| :--- | :--- | :--- |
| **`pipeline/*` 与 `domain/*` $\rightarrow$ `ports/*`** | 后端核心控制反转依赖 | `backend-bff` 核心业务逻辑严禁直接引入 `node:fs` 或 `adapters/`；`backend-orchestrator` 核心管道严禁绑定具体大模型或合规厂商 SDK，确保无外部密钥全链路可测且适配 Cloudflare Workers 等无服务器运行时。 |
| **`backend-bff` $\rightarrow$ `backend-orchestrator`** | 跨服务内部异步流式调用依赖（强身份隔离） | BFF 完成账户认证、归属区校验与频控预检后，**物理剥离真实账户身份与设备标识**，仅携带随机生成的 `ephemeral_task_id`、地区代码与清洗单元发起 `POST /internal/v2/streams/plan` 请求。 |
| **`backend-orchestrator` 服务定位** | 无状态纯计算与门禁管道（零反向依赖） | AI 编排引擎不反向依赖 BFF，不感知用户账户、月度订阅余额与音频文件缓存路径，仅产出经多层在线门禁放行并附带原文/译文防伪摘要的 `VerifiedDraftEvent` 序列。 |
| **地区物理隔离拓扑约束** | 双部署实例间零共享依赖 | `CN-Region` 与 `Global-Region` 两套服务栈共享契约但不共享数据库、缓存或内网通信路径；每个部署实例按环境参数绑定唯一合规适配集合。 |

---

### 3.3 前后端跨端依赖关系

前后端之间严格通过 `contracts/` 中冻结的接口契约进行零信任协同：客户端负责原始正文真实性与本地安全隔离，服务端负责权限配额主权、防撞音分配与防注入安全门禁，并在无网或云端全线熔断时允许端侧解除对后端的运行期依赖。

```mermaid
sequenceDiagram
  autonumber
  participant C_Ingest as "客户端采集层 (ShareExtensionCore/IngestKit)"
  participant C_Store as "客户端硬件存储 (SharedKit: Keychain/SQLCipher)"
  participant C_Audio as "客户端音频核心 (AudioEngine)"
  participant S_BFF as "后端区域网关 (backend-bff)"
  participant S_AI as "后端AI编排 (backend-orchestrator)"

  Note over C_Audio,S_BFF: 场景：强制登录后静态样帖通道（iOS 严禁未登录进入，强制携带 Bearer 与 home_region）
  C_Audio->>S_BFF: GET /v2/onboarding/samples（Authorization: Bearer + X-Region-Code）
  S_BFF-->>C_Audio: 校验登录态与归属区通过，返回静态样帖清单 JSON（零配额扣减）

  Note over C_Ingest,C_Store: 场景：外链抓取与端侧确定性预处理
  C_Ingest->>C_Store: 清洗控制字符生成 clean_text 与 SHA-256 指纹 H_i（Cookie 永不出端）

  Note over C_Audio,S_AI: 场景：主业务 SSE 流式采编、双重核验与断点续传
  C_Audio->>C_Store: 读取本地 CanonicalPost 与指纹 H_i
  C_Audio->>S_BFF: POST /v2/streams/orchestrate（SPKI固定 + Bearer + HMAC + resume_cursor）
  S_BFF->>S_BFF: 校验 home_region、Nonce 防重放、档位权限、公私域并集裁决与 FUP 频控
  S_BFF->>S_AI: POST /internal/v2/streams/plan（仅传 ephemeral_task_id，主帖快轨优先出声）
  S_AI-->>S_BFF: 流式推送通过门禁的 VerifiedDraftEvent 序列
  S_BFF-->>C_Audio: SSE 推送 session_meta / chapter_open / utterance_ready / metering_checkpoint
  C_Audio->>S_BFF: GET /v2/streams/audio/public/:key 或 /private/:task/:utt（拉取音频切片）
  C_Audio->>C_Store: 硬断言比对 text_sha256 == H_i 与 audio_sha256，通过后解码混音并写 100MB 缓存

  Note over C_Audio,S_BFF: 场景：配额归零软着陆 / 无网离线解耦 / 数据擦除
  S_BFF-->>C_Audio: 配额中途归零触发 quota_exhausted_handover 并优雅结束
  C_Audio->>C_Store: 无网或接力后解除对后端依赖，直读本地预取库切系统离线语音播报
  C_Audio->>S_BFF: POST /complete 或 DELETE /v2/account/erasure 触发云端私有切片与账本级联销毁
```

| 跨端接口 / 协同边界 | 依赖方向与载体 | 强耦合契约约束与解耦兜底设计 |
| :--- | :--- | :--- |
| **登录后静态样帖获取** | 前端 `OnboardingSampleLoader` $\rightarrow$ 后端 `GET /v2/onboarding/samples` | 强制携带 `Authorization: Bearer` 令牌与 `home_region`（严禁未登录访问，试听静态样帖零配额扣减；既有免鉴权代码待同步收敛）。 |
| **账户归属区与身份鉴权绑定** | 前端 `RegionalEndpointRouter` + `RequestHmacSigner` $\rightarrow$ 后端 `security-gate.ts` | 前端按账户注册生成的不可变 `home_region` 固定路由，携带主备双公钥 SPKI 校验、`Authorization: Bearer` 令牌及按固定序列基于原始 UTF-8 请求体计算的 `X-Payload-HMAC`；后端强拒跨区请求（`403 HOME_REGION_MISMATCH`）。 |
| **同语种原文旁路保真与指纹对齐** | 前端 `DeterministicTextCleaner` $\leftrightarrow$ 后端 `BFF SSE` + `AudioEngine IntegrityAssertionGate` | 后端同语种事件 `SAME_LANG_VERBATIM` 契约物理禁止下发评论正文字段，仅下发 `unit_id` 与指纹；前端解码播报与显示底片前必须与本地 `EncryptedPostStore` 核验 `text_sha256` 逐字节相等（失配 100% 停播阻断）。 |
| **音频切片流与公私域缓存隔离** | 前端 `AudioDataTransport` $\rightarrow$ 后端 `GET /v2/streams/audio/(public|private)/...` | 后端依据“客户端申报 `PRIVATE`”与“源域名非白名单”之并集强制锁死缓存域；私有音频切片强绑定创建会话令牌，跨会话访问直接返回 `403 PRIVATE_CACHE_FORBIDDEN`。 |
| **弱网断线续传与中途配额耗尽接力** | 前端 `lastAckUtteranceSeq` $\leftrightarrow$ 后端 `StreamOrchestrationService` | 闪断携带 `resume_cursor` 重连续推后续语句且不重扣 `R_daily`；中途额度归零由后端触发 `quota_exhausted_handover` 携带剩余单元清单，交由前端无停顿切换本机离线语音读完本篇。 |
| **第三方平台凭证与无网运行期解耦** | 前端单边持有（永不上行） | 第三方平台登录 Cookie 严禁通过任何跨端接口离开客户端；设备无网时前端 `OfflineFallbackCoordinator` 直读本地快照独立完成降级播报与外语跳过保护，不阻塞于后端。 |
| **会话终结与账户级联擦除** | 前端控制调用 $\rightarrow$ 后端 `POST /complete` / `DELETE /v2/account/erasure` | 会话结束即时触发服务端私有切片物理擦除；账号注销同步清除云端配额账本、会话密钥与端侧本地钥匙串 DEK 及加密库文件。 |

---

## 四、前端（移动端 iOS）功能模块清单

### F1：跨进程公共底座与硬件安全存储（`ios/SharedKit`）

| 一级域 / 二级模块 | 三级子功能 | 当前状态 | 验收标准 | 验证入口与源码/测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **F1.1 领域模型与确定性清洗摘要** | 枚举、实体定义与 `clean_text` / $H_i$ 生成 | `已实现并验证通过` | 剥离 ASCII 控制符、零宽字符与 Bidi 控制符并转义 `< > &`；当 $c_{\text{dom}} < \tau_{\text{lineage}}$ 时强制置空 `parentId` 且置位 `lineageDegraded = true`；计算标准 `SHA-256` $H_i$。 | **入口**：`make lint-ios && IOS_SIM_NAME="iPhone 18 Pro Max" make test-ios`<br>**源码**：[DomainModels.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/SharedKit/Models/DomainModels.swift)<br>**测试**：[SharedKitTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/SharedKitTests/SharedKitTests.swift) |
| **F1.2 跨进程公钥信封与原子投递** | `Curve25519` + `HKDF` + `AES-256-GCM` 密封与拆封 | `已实现并验证通过` | 仅需收件箱公钥即可密封；错误私钥解封 100% 拒绝；投递必须经 `tmp_*.env` $\rightarrow$ `fsync` $\rightarrow$ 原子重命名为 `ready_*.env`。 | **入口**：`IOS_SIM_NAME="iPhone 18 Pro Max" make test-ios`<br>**源码**：[InboxEnvelopeCrypto.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/SharedKit/Security/InboxEnvelopeCrypto.swift)<br>**测试**：[SharedKitTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/SharedKitTests/SharedKitTests.swift) |
| **F1.3 硬件安全区钥匙串存储** | 主程序独占凭证/密钥存储协议与实现 | `核心已完结（外部接口为本地模拟）` | 属性强制设为 `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`（禁用 iCloud 同步）；提供真机 Keychain 实现与可注入内存测试仓，待阶段 C 真机环境联动验收。 | **入口**：`IOS_SIM_NAME="iPhone 18 Pro Max" make test-ios`<br>**源码**：[KeychainVault.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/SharedKit/Security/KeychainVault.swift)、[ServiceProtocols.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/SharedKit/Protocols/ServiceProtocols.swift) |
| **F1.4 全库静态加密与磁盘治理** | `AES-256-GCM` 存储、`100 MB` LRU 与密码学擦除 | `已实现并验证通过` | 目录启用 `.completeUntilFirstUserAuthentication` 且 `isExcludedFromBackup = true`；立即销毁未完成音频残片，超 `100 MB` 按 LRU 淘汰、超 `30 天` 裁剪未收藏帖；擦除即销毁 DEK 使旧密文不可解。 | **入口**：`IOS_SIM_NAME="iPhone 18 Pro Max" make test-ios`<br>**源码**：[EncryptedPostStore.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/SharedKit/Storage/EncryptedPostStore.swift)<br>**测试**：[SharedKitTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/SharedKitTests/SharedKitTests.swift) |

---

### F2：安全采集、系统分享抢抓与预处理（`ios/ShareExtension`、`ios/IngestKit`）

| 二级模块 | 三级子功能 | 当前状态 | 验收标准 | 验证入口与源码/测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **F2.1 外链防 SSRF 与受限流传输** | F2.1.1 协议端口白名单与私有保留地址段拦截 | `已实现并验证通过` | 仅放行 `https://`（及登记公开源 `http://`）标准端口；100% 阻断环回地址、RFC 1918 私网段、链路本地元数据段、CGNAT 及混淆 IP 字面量。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[IPAddressClassifier.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/IPAddressClassifier.swift)、[OutboundURLSecurityValidator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/OutboundURLSecurityValidator.swift)<br>**测试**：[SSRFAndBoundedTransportTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/SSRFAndBoundedTransportTests.swift) |
| **F2.1 外链防 SSRF 与受限流传输** | F2.1.2 防 DNS 重绑定端点 IP 固定连接 | `已实现并验证通过` | DNS 解析检验通过后生成 `PinnedEndpointTicket`，直接锁定已验证公网 IP 建立当次连接并保留原始 Host 用于 TLS SNI，消除 TOCTOU 重绑定窗口。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[NWConnectionPinnedTransport.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/NWConnectionPinnedTransport.swift)、[OutboundURLSecurityValidator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/OutboundURLSecurityValidator.swift)<br>**测试**：[SSRFAndBoundedTransportTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/SSRFAndBoundedTransportTests.swift) |
| **F2.1 外链防 SSRF 与受限流传输** | F2.1.3 重定向跳数与响应体积上限熔断 | `已实现并验证通过` | HTTP 重定向每跳重新执行地址检验且严格限制跳数 $\le N_{\text{redir}}$；响应流实时累计字节，超过 $B_{\text{max}}$ 即刻切断传输。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[BoundedHTTPTransport.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/BoundedHTTPTransport.swift)、[HTTPWireParser.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/HTTPWireParser.swift)<br>**测试**：[SSRFAndBoundedTransportTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/SSRFAndBoundedTransportTests.swift) |
| **F2.2 系统分享扩展无锁抢抓** | F2.2.1 登录态前置门禁与第三方公开源限时直抓投递 | `已实现核心直抓（未登录阻断门禁待对齐 SDD v2.7）` | 扩展进程物理零 `WebKit`、零 `Vision`、零 `SQLite`（由红线静态扫描器硬拦截）；已登录本 App 态下对第三方公开源直抓严格受控于 $2.5\text{ s}$ 超时与 $15\text{ MB}$ 内存约束并密封投递 Inbox；按 `PRD v2.6 / SDD v2.7`，未登录本 App 触发时须阻断抓取与入队，引导完整完成注册登录后再入播放队列。 | **入口**：`make lint-redlines && PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[ShareExtensionGrabCoordinator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/ShareExtensionGrabCoordinator.swift)、[ShareExtensionEntrypoint.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/ShareExtensionEntrypoint.swift)<br>**测试**：[ShareExtensionGrabCoordinatorTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/ShareExtensionGrabCoordinatorTests.swift) |
| **F2.2 系统分享扩展无锁抢抓** | F2.2.2 需站点登录源与超时任务无凭证安全转交 | `已实现并验证通过` | 本 App 已登录态下遇需第三方站点登录源或前端动态签名源时绝不读取站点凭证，生成延迟抓取元数据信封并原子投递，返回提示供用户回主程序立即抓取。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[ShareExtensionGrabCoordinator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/ShareExtensionGrabCoordinator.swift)<br>**测试**：[ShareExtensionGrabCoordinatorTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/ShareExtensionGrabCoordinatorTests.swift) |
| **F2.3 主程序 Inbox 消费与按需网页预取** | F2.3.1 Inbox 单进程私钥解密消费与安全擦除 | `已实现并验证通过` | 按序读取 `ready_*.env`，主程序私钥解密验证后入库并即刻删除原信封，损坏或伪造信封不污染加密主库。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[InboxConsumerCoordinator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/IngestKit/InboxConsumerCoordinator.swift)<br>**测试**：[InboxConsumerAndWebKitExtractorTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/InboxConsumerAndWebKitExtractorTests.swift) |
| **F2.3 主程序 Inbox 消费与按需网页预取** | F2.3.2 亮屏单实例 `OnDemandWebKitExtractor` 与退后台销毁 | `核心已完结（外部接口为本地模拟）` | 仅前景亮屏按需单实例抓取首篇与后续 $N_{\text{pre}}$ 篇（单帖上限 $C_{\text{batch}}$ 条），注入 Keychain 凭证后**硬锁定 `PRIVATE` 域**；收到退后台通知即刻终止任务、销毁容器并清理缓存以守住 $M_{\text{bg\_ram}}$（真实 `WKWebView` 载体亦已封装就绪）。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[OnDemandWebKitExtractor.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/IngestKit/OnDemandWebKitExtractor.swift)、[SystemWebKitContainer.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/IngestKit/SystemWebKitContainer.swift)<br>**测试**：[InboxConsumerAndWebKitExtractorTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/InboxConsumerAndWebKitExtractorTests.swift) |
| **F2.4 DOM 结构提取与视频 Chapter 0 分流** | F2.4.1 $O(n)$ 确定性 DOM 清洗、血缘降级与纯图标记 | `已实现并验证通过` | 大帖 DOM 提取与确定性清洗延迟 $\le 120\text{ ms}$；$c_{\text{dom}} < \tau_{\text{lineage}}$ 节点平铺降级；纯图主帖/评论标记 `mediaOnlyType = .image`。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[DeterministicDOMExtractor.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/DeterministicDOMExtractor.swift)、[HTMLTextDecoder.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/ShareExtension/Core/HTMLTextDecoder.swift)<br>**测试**：[DOMCleaningAndVideoChapterTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/DOMCleaningAndVideoChapterTests.swift) |
| **F2.4 DOM 结构提取与视频 Chapter 0 分流** | F2.4.2 端侧 VAD 检测与本地语音识别（`VIDEO_TRANSCRIPT`）分流 | `核心已完结（外部接口为本地模拟）` | 纯背景音乐判为 `SKIP_BGM`；同语种/免译人声走 `NATIVE_TRACK`；外语口播走 `LOCAL_ASR_TRANSLATE` 提取并清洗出 `VIDEO_TRANSCRIPT` 单元（封装 `SFSpeechRecognizer` 协议并经内存语音识别桩验证）。 | **入口**：`PCR_AGENT_ROLE=ios-ingest make test-ios`<br>**源码**：[VoiceActivityDetector.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/IngestKit/VoiceActivityDetector.swift)、[VideoChapterPipeline.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/IngestKit/VideoChapterPipeline.swift)<br>**测试**：[DOMCleaningAndVideoChapterTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/IngestKitTests/DOMCleaningAndVideoChapterTests.swift) |

---

### F3：流式防篡改核验、多轨混音与盲操隐私引擎（`ios/App/AudioEngine`）

| 二级模块 | 三级子功能 | 当前状态 | 验收标准 | 验证入口与源码/测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **F3.1 区域路由、SPKI 固定与签名** | F3.1.1 `home_region` 强绑定路由与跨区令牌拒止 | `已实现并验证通过` | 客户端仅绑定注册 `home_region` 接入域名，严禁按 IP 切换区域；令牌区域声明与绑定区不一致时立即报错拒绝发流。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[RegionalSecurityAndAuth.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/RegionalSecurityAndAuth.swift)<br>**测试**：[RegionalSecurityAndSseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift) |
| **F3.1 区域路由、SPKI 固定与签名** | F3.1.2 主备双公钥 SPKI 证书固定校验与轮换支持 | `已实现并验证通过` | 校验证书链公钥 SPKI `SHA-256` 必须命中当前主用或备用双哈希之一，伪造证书链路 100% 拒绝；支持主备平滑轮换验证。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[RegionalSecurityAndAuth.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/RegionalSecurityAndAuth.swift)、[StreamingHttpTransport.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/StreamingHttpTransport.swift)<br>**测试**：[RegionalSecurityAndSseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift) |
| **F3.1 区域路由、SPKI 固定与签名** | F3.1.3 `Bearer` 鉴权头、原始体 HMAC 签名与登录后样帖读取 | `已实现签名核心（样帖请求鉴权头待对齐 SDD v2.7）` | `/v2/streams/orchestrate` 携带 `Authorization: Bearer` 与按固定顺序基于原始 UTF-8 请求体计算的 `X-Payload-HMAC`（与 BFF 逐字节交叉匹配）；`/v2/onboarding/samples` 按 `SDD v2.7` 须携带 `Bearer` 登录令牌与 `home_region` 访问（当前代码仍为早期免鉴权实现，待同步收敛）。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[RequestHmacSigner.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/RequestHmacSigner.swift)、[OnboardingSampleLoader.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/OnboardingSampleLoader.swift)<br>**测试**：[RegionalSecurityAndSseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift) |
| **F3.2 SSE 流式客户端与断点续传** | F3.2.1 全类型增量 SSE 解析与双轨底片卡构建 | `已实现并验证通过` | 完整解析控制事件与播报载荷；同语种模式下双轨底片卡强制仅从本地 `EncryptedPostStoring` 取回原始 `clean_text`，跨语种并列呈现译文与本地原文。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[SseFrameParser.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/SseFrameParser.swift)、[SseEventModels.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/SseEventModels.swift)、[SseTranscriptCardBuilder.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/SseTranscriptCardBuilder.swift)<br>**测试**：[RegionalSecurityAndSseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift) |
| **F3.2 SSE 流式客户端与断点续传** | F3.2.2 `500 ms` 调频等待音触发与 `resume_cursor` 无损续传 | `已实现并验证通过` | 首包超 `500 ms` 触发调频提示音消除静默等待感；流中断重连自动携 `ephemeral_task_id` 与 `last_ack_utterance_seq` 续接后续语句零漏句、零重复播放。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[SseStreamingOrchestrationClient.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/SseStreamingOrchestrationClient.swift)<br>**测试**：[RegionalSecurityAndSseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/RegionalSecurityAndSseTests.swift) |
| **F3.3 双重哈希硬断言与本地缓存** | F3.3.1 播放前原文与音频分片双重 `SHA-256` 硬断言 | `已实现并验证通过` | 解码播放前核验 `text_sha256` 与音频载荷 `audio_sha256`；篡改样本阻断率 `100%`，即刻停播切入完整性异常态并累加安全告警计数。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[IntegrityAssertionGate.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/IntegrityAssertionGate.swift)<br>**测试**：[IntegrityAndAudioMixerTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/IntegrityAndAudioMixerTests.swift) |
| **F3.3 双重哈希硬断言与本地缓存** | F3.3.2 本地 `100 MB` 加密音频 LRU 缓存与零成本复听 | `已实现并验证通过` | 通过校验的可缓存分片落地本地加密区按 `100 MB` 上限管理，二次收听本地命中后直接零网络请求复听。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[EncryptedAudioCacheStore.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/EncryptedAudioCacheStore.swift)<br>**测试**：[IntegrityAndAudioMixerTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/IntegrityAndAudioMixerTests.swift) |
| **F3.4 实时多轨混音与响度限幅** | F3.4.1 `10 s` 动态预加载窗与 `<= 50 ms` 对冲切换 | `已实现并验证通过` | 维护 `10 s` 音频滑动预加载窗口；流拉取支持主备并发接管且备用切换开销满足 $\le 50\text{ ms}$ 门禁要求。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[AudioMixerPipeline.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/AudioMixerPipeline.swift)<br>**测试**：[IntegrityAndAudioMixerTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/IntegrityAndAudioMixerTests.swift) |
| **F3.4 实时多轨混音与响度限幅** | F3.4.2 单遍 AGC、`-1.0 dBTP` 限幅器与精确停顿/章节提示音 | `已实现并验证通过` | 实时单遍 AGC 将原视频人声贴合 `-16.0 LUFS`，前瞻峰值限幅输出真峰值严格 $\le -1.0\text{ dBTP}$；按 `200 / 350 / 550 ms` 插入精确静音帧；按章节标识去重触发每章 `chapter_open` 提示音。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[AudioAgcAndLimiter.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/AudioAgcAndLimiter.swift)、[AudioDspAndLimiter.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/AudioDspAndLimiter.swift)、[PlaybackTimelineState.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/PlaybackTimelineState.swift)<br>**测试**：[IntegrityAndAudioMixerTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/IntegrityAndAudioMixerTests.swift)、[AudioEngineEdgeCaseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/AudioEngineEdgeCaseTests.swift) |
| **F3.5 配额耗尽与无网离线兜底** | F3.5.1 `quota_exhausted_handover` 不断句软着陆接力 | `核心已完结（外部接口为本地模拟）` | 收到接力信令后完整播完当前在途语句，随后播放温和提示音并平滑切换系统离线语音朗读本篇剩余单元不断句（默认集成 `AVSpeechSynthesizer` 并用测试替身验证）。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[OfflineFallbackCoordinator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/OfflineFallbackCoordinator.swift)、[PlaybackEngine.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/PlaybackEngine.swift)<br>**测试**：[OfflineFallbackRemoteAndPrivacyTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift) |
| **F3.5 配额耗尽与无网离线兜底** | F3.5.2 无网预取直读、全零赞降级截取与外语防乱码跳过 | `核心已完结（外部接口为本地模拟）` | 无网直读本地库；有赞降序、全零赞/无赞按原序过滤低信息截取 $N_{\text{brief}}$ 条；未译非免译外语优先查端侧离线翻译，缺失语种包或纯图/未知语种安全播提示并自动顺延，严禁外文硬读乱码。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[OfflineFallbackCoordinator.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/OfflineFallbackCoordinator.swift)、[OfflineSpeechAdapters.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/OfflineSpeechAdapters.swift)<br>**测试**：[OfflineFallbackRemoteAndPrivacyTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift)、[AudioEngineEdgeCaseTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/AudioEngineEdgeCaseTests.swift) |
| **F3.6 硬件线控与锁屏隐私防窥** | F3.6.1 耳机线控盲操路由与书签持久化打点 | `已实现并验证通过` | 单击暂停/续播、双击下一章；三击在已播时长 $\le T_{\text{prev\_guard}}$ 切回上一章，否则章内倒退 `15 s`；支持 `bookmarkCommand` 落库并播确认提示音。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[RemoteCommandRouter.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/RemoteCommandRouter.swift)、[BookmarkAndPrivacyGuard.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/BookmarkAndPrivacyGuard.swift)<br>**测试**：[OfflineFallbackRemoteAndPrivacyTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift) |
| **F3.6 硬件线控与锁屏隐私防窥** | F3.6.2 `LockScreenPrivacyGuard` 锁屏/车载防窥网关 | `已实现并验证通过` | 隐私模式开启时强制抹除锁屏与车载 `NowPlaying` 面板中的真实帖名、作者、配图及字幕，仅输出通用脱敏状态标题。 | **入口**：`PCR_AGENT_ROLE=ios-audio make test-ios`<br>**源码**：[BookmarkAndPrivacyGuard.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AudioEngine/BookmarkAndPrivacyGuard.swift)<br>**测试**：[OfflineFallbackRemoteAndPrivacyTests.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift) |

---

### F4：客户端可视化交互表现与顶层装配（`ios/App/Features`、`ios/ShareExtension/UI`、`ios/App/AppShell`）【阶段 C 范围】

| 二级模块 | 三级子功能（仅必要说明） | 当前状态 | 验收标准（对齐 `PRD v2.6`） | 计划验证入口与落点 |
| :--- | :--- | :--- | :--- | :--- |
| **F4.1 首屏强制认证与登录后样帖界面** | 首屏强制注册/登录门禁、一键 `Sign in with Apple` 与登录后样帖入口 | `待开发` | **iOS 严禁未登录状态进入主界面**；首屏明示服务依赖云端生成配额账本与加密同步，必须完成注册或登录（绑定 `home_region`，iOS 强制提供一键 `Sign in with Apple`）后方可进入主界面及点击试听预置样帖。 | **入口（待建）**：阶段 C 新增 `XCUITest`<br>**当前占位**：[DeferredRootPlaceholderView.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/Features/DeferredRootPlaceholderView.swift) |
| **F4.2 收件箱待听队列与显式粘贴界面** | 待听队列管理列表与系统显式粘贴授权导入控件 | `待开发` | 严禁后台静默读取剪贴板；支持触发 `InboxConsumerCoordinator` 消费队列并按需拉起前端预取；含状态与降级诚实提示（禁止出现平台虚荣指标文案）。 | **入口（待建）**：阶段 C 新增 `XCUITest`<br>**目录**：`ios/App/Features/` |
| **F4.3 播放器主面板与导播偏好抽屉** | 播放控台、封闭偏好枚举抽屉与单帖“原音/译文”开关 | `待开发` | 导播面板仅含封闭枚举与布尔开关（零自由文本 Prompt 输入框）；非 `PRO` 档对 `DEEP` 给出升级引导；源语属 `Tier 3` 时置灰禁用“听原音”开关并解释原因；展示深度合成/AI 生成标识。 | **入口（待建）**：阶段 C 新增 `XCUITest`<br>**目录**：`ios/App/Features/` |
| **F4.4 原文/译文对照底片卡与书签页** | 音频联动底片速查卡（禁止越权脱敏原话）与收藏书签列表 | `待开发` | 同语种仅渲染本地 `clean_text`；跨语种并列渲染译文与原文对照；支持一键回跳书签锚定秒数。 | **入口（待建）**：阶段 C 新增 `XCUITest`<br>**目录**：`ios/App/Features/` |
| **F4.5 第三方站点内置登录与设置隐私页** | 站点内置授权网页容器、额度账单、“锁屏隐私”开关、“一键清数”与自助账号注销入口 | `待开发` | 站点授权页产生的凭证直存 Keychain 硬件安全区且零出端；提供对等的自助账号注销删除与一键清数入口，调用 `performCryptoShredding` 并同步服务端 `/v2/account/erasure`。 | **入口（待建）**：阶段 C 新增 `XCUITest`<br>**目录**：`ios/App/Features/` |
| **F4.6 系统分享扩展轻浮层与顶层装配** | `ShareExtension/UI` 轻浮层（含未登录先认证引导）与 `AppShell` 全局依赖装配 | `待开发` | 分享浮层保持内存 $\le 15\text{ MB}$；未登录本 App 触发分享时阻断入队并引导唤起主程序，待完整完成注册登录后再加入播放队列；已登录遇需站点授权源提供一键跳转回主程序拉起抓取。 | **入口（待建）**：阶段 C `XCUITest` 与 `XCUI` 内存评测<br>**当前入口**：[PostCommentsReaderApp.swift](file:///Users/shi/workspace/Post_Comments_Reader/ios/App/AppShell/PostCommentsReaderApp.swift) |

---

## 五、后端服务功能模块清单

### B1：区域独立接入、防套利计量与 PAL 语音网关（`backend-bff`，TypeScript）

| 二级模块 | 三级子功能 | 当前状态 | 验收标准 | 验证入口与源码/测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **B1.1 双区域隔离与防伪造门禁** | B1.1.1 归属区强绑定校验与跨区拒绝 | `已实现并验证通过` | 令牌内 `home_region` 与 `X-Region-Code` 必须均等于当前网关部署区（忽略客户端 IP 头），不匹配直接返回 `403 HOME_REGION_MISMATCH`。 | **入口**：`make lint-bff && make test-bff`<br>**源码**：[security-gate.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/security-gate.ts)<br>**测试**：[auth-replay-hmac.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/auth-replay-hmac.test.ts) |
| **B1.1 双区域隔离与防伪造门禁** | B1.1.2 时间戳窗口、Nonce 防重放与 `HMAC` 验签 | `已实现并验证通过` | `Web Crypto` 校验 `X-Payload-HMAC`（过期请求返回 `401 TIMESTAMP_EXPIRED`、重复 Nonce 阻断防重放）；`Nonce` 存储已封装端口且本地由内存适配器实现。 | **入口**：`make test-bff`<br>**源码**：[auth-hmac.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/auth-hmac.ts)、[replay-nonce-store.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/replay-nonce-store.ts)<br>**测试**：[auth-replay-hmac.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/auth-replay-hmac.test.ts) |
| **B1.1 双区域隔离与防伪造门禁** | B1.1.3 严格 Schema 禁自由文本 Prompt、档位权控与样帖鉴权 | `已实现 Schema/档位门禁（样帖端点鉴权待对齐 SDD v2.7）` | Zod `.strict()` 拒绝任何未声明扩展字段（阻断自定义 Prompt 注入）；`BRIEF/STANDARD` 全档位放行，非 `PRO` 请求 `DEEP` 返回 `403 TIER_UPGRADE_REQUIRED`；`/v2/onboarding/samples` 按 `SDD v2.7` 须强制校验 `Bearer` 与 `home_region`（当前代码仍为早期免鉴权直出，待同步收敛）。 | **入口**：`make test-bff`<br>**源码**：[contracts.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/contracts.ts)、[index.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/index.ts)<br>**测试**：[contracts.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/contracts.test.ts)、[auth-replay-hmac.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/auth-replay-hmac.test.ts) |
| **B1.2 身份剥离、缓存域裁决与脱敏观测** | B1.2.1 真实 UID 剥离映射与匿名 `ephemeral_task_id` | `已实现并验证通过` | 进入编排调用与内部链路前剥离真实账户与设备标识，仅生成和透传随机 `ephemeral_task_id`；Golden Gate 检测真实 UID 泄漏计数器始终为 `0`。 | **入口**：`make test-bff && node --experimental-transform-types --no-warnings eval/run_eval.mjs`<br>**源码**：[stream-session.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/stream-session.ts)、[http-orchestrator-bridge.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/http-orchestrator-bridge.ts)<br>**测试**：[hedged-tts-and-sse.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/hedged-tts-and-sse.test.ts) |
| **B1.2 身份剥离、缓存域裁决与脱敏观测** | B1.2.2 公私缓存域服务端并集裁决与零正文日志监控 | `已实现并验证通过` | `resolveEffectiveCacheDomain` 对客户端申报 `PRIVATE` 与源站非公开白名单条件取并集（任一命中即强制锁定 `PRIVATE`）；日志采集器物理剥离任何帖评正文与身份令牌。 | **入口**：`make test-bff && node --experimental-transform-types --no-warnings eval/run_eval.mjs`<br>**源码**：[contracts.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/contracts.ts)、[observability.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/observability.ts)<br>**测试**：[contracts.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/contracts.test.ts)、[dual-domain-cache.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/dual-domain-cache.test.ts) |
| **B1.3 流式分段计量与防套利状态机** | B1.3.1 日频控（$R_{\text{daily}}$）、起播额度预检与 `1.0x` 分段核销 | `核心已完结（外部接口为本地模拟）` | 起播核验日上限（超限 `429`）与月剩余额度（零额度 `402`）；按 `1.0x` 标准物理时长逐句实时核销并推送 `metering_checkpoint`；账本后端当前使用本地内存适配器实现。 | **入口**：`make test-bff`<br>**源码**：[metering.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/metering.ts)、[quota-ledger.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/quota-ledger.ts)<br>**测试**：[metering-arbitrage.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/metering-arbitrage.test.ts) |
| **B1.3 流式分段计量与防套利状态机** | B1.3.2 存活缓存复听免扣、销毁后重合成计费与中途接力 | `核心已完结（外部接口为本地模拟）` | 复听免扣严格锚定既有存活音频缓存命中，双端销毁后或偏好变更重生成正常计入 $R_{\text{daily}}$ 与时长扣费；中途归零推完当前句下发 `quota_exhausted_handover`；无客户端单方面退费入口。 | **入口**：`make test-bff`<br>**源码**：[stream-session.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/stream-session.ts)、[metering.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/metering.ts)<br>**测试**：[metering-arbitrage.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/metering-arbitrage.test.ts) |
| **B1.3 流式分段计量与防套利状态机** | B1.3.3 `resume_cursor` 零丢句续推与 GDPR 级联擦除 | `核心已完结（外部接口为本地模拟）` | 异步合成期间取消断开时未下发语句不推进游标，携 `resume_cursor` 重连零丢句且不重扣 `R_daily`；`DELETE /v2/account/erasure` 级联擦除账本、会话与私有缓存密钥。 | **入口**：`make test-bff`<br>**源码**：[stream-session.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/stream-session.ts)、[gdpr-erasure.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/gdpr-erasure.ts)<br>**测试**：[hedged-tts-and-sse.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/hedged-tts-and-sse.test.ts)、[metering-arbitrage.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/metering-arbitrage.test.ts) |
| **B1.4 PAL 声线分配、双域缓存与对冲** | B1.4.1 `SessionVoiceAssigner` 整帖冲突图着色分配器 | `已实现并验证通过` | 强制 $K_{\text{voice}} \ge 4$，匿名实体逐条独立标识；同一作者全帖音色 100% 一致，相邻与父子回复撞音率 0%，超色数团自动插入主持人过渡词隔离。 | **入口**：`make test-bff`<br>**源码**：[voice-assigner.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/voice-assigner.ts)<br>**测试**：[voice-assigner.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/voice-assigner.test.ts) |
| **B1.4 PAL 声线分配、双域缓存与对冲** | B1.4.2 公私双域物理隔离加密缓存与后台 `-16 LUFS` 归档队列 | `核心已完结（外部接口为本地模拟）` | `PUBLIC` 按内容寻址共享并异步触发归档；`PRIVATE` 使用随机会话密钥（`HKDF-SHA256` + `AES-256-GCM`）加密且超 $T_{\text{priv\_ttl}}$ 或完成即毁，跨账号读取 100% 返回 `403`（由本地内存双域适配器与加密器实现，待接 R2/OSS 生产桶）。 | **入口**：`make test-bff`<br>**源码**：[dual-domain-cache.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/dual-domain-cache.ts)<br>**测试**：[dual-domain-cache.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/dual-domain-cache.test.ts) |
| **B1.4 PAL 声线分配、双域缓存与对冲** | B1.4.3 主备 TTS $T_{\text{hedge}}$ 对冲切换、`100 QPS` 基线与出站 SSE 锁 | `核心已完结（外部接口为本地模拟）` | 主路超 $T_{\text{hedge}}$ 并发起备用请求，超 $T_{\text{tts\_timeout}}$ 或失败在 $\le 50\text{ ms}$ 内无感切换；同语种出站 SSE 强制校验无任何正文泄漏；进程内基准压测达标 $\ge 100\text{ QPS}$（TTS 供应商当前接 `MockTtsProvider`）。 | **入口**：`make test-bff && node --experimental-transform-types --no-warnings eval/run_eval.mjs`<br>**源码**：[hedged-tts.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/pipeline/hedged-tts.ts)、[mock-tts-provider.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/local/mock-tts-provider.ts)、[tts-sanitizer.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/domain/tts-sanitizer.ts)<br>**测试**：[hedged-tts-and-sse.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/hedged-tts-and-sse.test.ts) |

---

### B2：AI 安全编排、多语种重排与在线门禁引擎（`backend-orchestrator`，Python）

| 二级模块 | 三级子功能 | 当前状态 | 验收标准 | 验证入口与源码/测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **B2.1 语种分级路由与密码学边界** | B2.1.1 Tier 1/2/3 语种路由、Tier 3 原音拦截与 Tier 2 情绪收敛 | `已实现并验证通过` | 准确识别源语种及非拉丁/连字符英文语种；Tier 3 强制拦截原音直出请求并回传拒因、转译目标语言；Tier 2 强制所有情绪标签收敛为 `NEUTRAL`。 | **入口**：`make lint-ai && make test-ai`<br>**源码**：[language_router.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/language_router.py)<br>**测试**：[test_language_and_boundary.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_language_and_boundary.py) |
| **B2.1 语种分级路由与密码学边界** | B2.1.2 `128-bit` 动态随机密码学边界封装 | `已实现并验证通过` | 每次请求动态生成加密安全随机边界标记包裹不可信帖评语料并转义正文冲突标记，防止模型越界把正文识别为指令。 | **入口**：`make test-ai`<br>**源码**：[security_boundary.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/security_boundary.py)<br>**测试**：[test_language_and_boundary.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_language_and_boundary.py) |
| **B2.2 多语种有界重排算子（`PriorityScore`）** | B2.2.1 热度、无空格字符熵、MMR 异质度与有界半衰计算 | `已实现并验证通过` | 妥善处理负赞与全零赞（$U_i = 0$ 绝不除零）；基于可见字符香农熵密度消除中日泰无空格文本偏差并抑制复读灌水；结合字符 n-gram 余弦 MMR 与有界半衰实现多场景稳定有界得分。 | **入口**：`make test-ai`<br>**源码**：[reranker.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/reranker.py)、[contracts.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/contracts.py)<br>**测试**：[test_reranker.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_reranker.py) |
| **B2.2 多语种有界重排算子（`PriorityScore`）** | B2.2.2 密度档位与结构化偏好加权开关映射 | `已实现并验证通过` | `BRIEF` / `STANDARD` / `DEEP` 条数与权重严格对齐配置注入；非匿名同主帖作者加权、避坑反转意图加权及低信息过滤精确生效（同时保留 `IMAGE` 纯图节点）。 | **入口**：`make test-ai`<br>**源码**：[reranker.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/reranker.py)<br>**测试**：[test_reranker.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_reranker.py) |
| **B2.3 主帖快轨与双分支编排译制** | B2.3.1 主帖 `POST_BODY`（及 `VIDEO_TRANSCRIPT`）前置并发快轨 | `已实现并验证通过` | 收到 `/internal/v2/streams/plan` 请求后立即并发处理并率先推出主帖，不受慢速评论重排聚类队列阻塞。 | **入口**：`make test-ai`<br>**源码**：[pipeline.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/pipeline.py)、[app.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/app.py)<br>**测试**：[test_pipeline_and_api.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_pipeline_and_api.py) |
| **B2.3 主帖快轨与双分支编排译制** | B2.3.2 同语种禁正文旁路绑定与跨语种独立逐条译制 | `核心已完结（外部接口为本地模拟）` | 同语种 Schema（`SameLangLlmSelectionItem`）物理禁止输出正文字段，正文旁路直取请求 `clean_text`；跨语种先选 `unit_id` 再送入无历史上下文独立译制端口（当前默认绑定确定性离线模拟译制与聚类适配器）。 | **入口**：`make test-ai`<br>**源码**：[contracts.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/contracts.py)、[pipeline.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/pipeline.py)、[offline_adapters.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/offline_adapters.py)<br>**测试**：[test_pipeline_and_api.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_pipeline_and_api.py) |
| **B2.4 在线流式安全门禁（`OnlineStreamingSanityGuard`）** | B2.4.1 幻觉单元丢弃、低置信度血缘平铺与同语种旁路绑定校验 | `已实现并验证通过` | 拦截不存在 `unit_id` 并阻止其附带前置孤立串场词；`lineage_degraded` 节点强制抹除父关系；100% 强制以原请求 `clean_text` 与 $H_i$ 绑定同语种脚本。 | **入口**：`make test-ai`<br>**源码**：[sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/sanity_guard.py)、[pipeline.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/pipeline.py)<br>**测试**：[test_sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_sanity_guard.py) |
| **B2.4 在线流式安全门禁（`OnlineStreamingSanityGuard`）** | B2.4.2 跨语种极性/数字回检与主持人串场词实体溯源及模板回退 | `核心已完结（外部接口为本地模拟）` | 拦截语义极性反转、关键数值篡改及夹带外链/联系方式，触发单次降级直译重试或阻断；串场词含未入原帖实体或违规指令时零延迟回退至静态安全模板（规则与回检目前接入本地确定性校验适配器）。 | **入口**：`make test-ai`<br>**源码**：[sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/sanity_guard.py)、[offline_adapters.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/offline_adapters.py)<br>**测试**：[test_sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_sanity_guard.py) |
| **B2.4 在线流式安全门禁（`OnlineStreamingSanityGuard`）** | B2.4.3 区域出声前合规机审（主帖整帖中止）与 SSML 白名单清洗 | `核心已完结（外部接口为本地模拟）` | 国内区域命中违禁词：主帖违规直接返回中止整帖，评论违规单条剔除；彻底剥离 SSML/XML 语音标签及异常拟声重复，并强制截断超长文本与超出 $T_{\text{sil\_max}}$ 的静音设置。 | **入口**：`make test-ai && node --experimental-transform-types --no-warnings eval/run_eval.mjs`<br>**源码**：[sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/sanity_guard.py)、[offline_adapters.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/offline_adapters.py)<br>**测试**：[test_sanity_guard.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_sanity_guard.py)、[golden_suite.json](file:///Users/shi/workspace/Post_Comments_Reader/eval/fixtures/golden_suite.json) |

---

### B3：生产云基础设施与商业接口多厂商智能路由层

| 二级模块 | 三级子功能（接口契约与实现落点） | 当前状态 | 接入验收标准 | 预留抽象端口 / 代码与测试落点 |
| :--- | :--- | :--- | :--- | :--- |
| **B3.1 商业大模型与合规机审适配器** | 多协议云 LLM 适配器与异构安全分槽智能路由器（含境内合规主备及海外 ZDR 专线接入协议） | `协议适配与路由已完结（真实 API Key 于控制台注入）` | 严守同区强隔离，禁止跨区调用；同区多模型启用时优先为 `verifier` 分派异构模型独立核验，无密钥时平滑退回离线确定性实现；物理遵循 `SameLangLlmSelectionItem` 结构化无正文契约。 | **端口与路由**：[ports.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/ports.py)、[cloud_adapters.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/src/orchestrator/cloud_adapters.py)<br>**单测与控制台**：[test_cloud_router.py](file:///Users/shi/workspace/Post_Comments_Reader/backend-orchestrator/tests/test_cloud_router.py)、`make workbench` |
| **B3.2 主备神经 TTS 与多厂商智能路由适配器** | 跨平台 Fetch HTTP 神经语音合成客户端与区域分层路由器（含多厂商协议与宿主机 FREE 原生声源注入通道） | `协议适配与路由已完结（慢轨数字水印工作节点待接）` | 严守同区强隔离与全帖音色一致性；与 `HedgedTtsGateway` 串联后主路失败或超 $T_{\text{tts\_timeout}}$ 可无感切换至同区备路；`FREE` 档可在台架试听通道注入宿主机声源。 | **端口与路由**：[ports/index.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/ports/index.ts)、[multi-vendor-tts.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/adapters/cloud/multi-vendor-tts.ts)<br>**单测与控制台**：[multi-vendor-router.test.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/tests/multi-vendor-router.test.ts)、`make workbench` |
| **B3.3 分布式 Redis 账本与对象存储桶** | Redis Cluster 原子 FUP/配额与 Nonce 适配器、区域双域 R2/OSS 桶适配器 | `待开发` | 支持多实例横向扩展防并发重放与配额超卖；`PRIVATE` 桶强制配置物理生命周期自动销毁规则（$\le T_{\text{priv\_ttl}}$）与加密隔离权限策略。 | **预留端口**：[ports/index.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/ports/index.ts)、[wrangler.jsonc](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/wrangler.jsonc) |
| **B3.4 生产级密码验签与双向传输通道** | Apple App Attest 真机核验、JWT/JWKS 账户令牌签发与内部双向 mTLS 通道 | `待开发` | 替换本地演示 HMAC/Attest 校验器；`BFF` 与 `AI Orchestrator` 间启用强制双向 TLS（mTLS）证书认证。 | **预留端口**：[ports/index.ts](file:///Users/shi/workspace/Post_Comments_Reader/backend-bff/src/ports/index.ts) |

---

## 六、分级验证入口与全景状态巡检

| 验证粒度 | 执行命令 | 覆盖模块范围与实时判准 |
| :--- | :--- | :--- |
| **本地全景监控与后端测试台架** | `make workbench` | 启动仅监听 `127.0.0.1` 的工程Web控制面板（含项目进度与依赖看板、多厂商 API Key 脱敏与智能路由、macOS 原生 `say`/`Translation` 调试试听、全链路功能台、接口故障注入与黄金用例中心）。 |
| **全局模块盘点与红线快检** | `make status-inventory` | 扫描前后端源码与测试落盘状态，执行跨端架构与内容红线静态扫描，终端直观打印全景完成矩阵（秒级返回）。 |
| **静态规则与红线全扫** | `make lint` | 全仓库契约结构校验、架构红线扫描（禁 OCR / 禁扩展 `WebKit`/`SQLite` / 禁 UID 泄漏 / 禁禁用文案）、`SwiftLint --strict`、`swift-format --strict`、`Biome`、`tsc --noEmit`、`Ruff`、`Mypy --strict`。 |
| **移动端分角色隔离单测** | `make test-ios` | 自动触发 `XcodeGen` 生成工程并在对应模拟器编译运行 `SharedKitTests`、`IngestKitTests` 与 `AudioEngineTests`。 |
| **后端双服务独立单测** | `make test-bff` / `make test-ai` | 分别在进程内运行 BFF `Vitest`（含防撞音、双域加密缓存、防套利状态机及高并发基准压测）与 AI Orchestrator `Pytest`（含重排边界随机测试、主帖快轨及间接注入与区域拦截测试）。 |
| **端云全链路黄金评测与声学实测** | `node --experimental-transform-types --no-warnings eval/run_eval.mjs` | 将 `backend-bff` 与 `backend-orchestrator` 全链路打通实调（`mode: full-e2e`），并调用宿主机 `FFmpeg` 实测 `-16 LUFS` 响度、$\le -1.0\text{ dBTP}$ 真峰值与 `200 / 350 / 550 ms` 停顿标尺，校验 P0 安全计数器全零。 |
| **全仓确定性发布门禁** | `make harness-verify` | 串联执行上述全部静态检查、多技术栈单元套件、iOS 模拟器测试及全链路黄金评测门禁，全量通过退出码 `0`。 |
