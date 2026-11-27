# Post&Comments Reader — 后端系统设计文档 (Backend System Design Document)

---

## 1. 文档边界、版本履历与符号规范

### 1.1 管辖边界声明 (In-Scope & Out-of-Scope)

* **主管收录范围 (In-Scope)**：
  * 后端目标总体分层架构与核心不变量（单一底层管线、按启动角色进程隔离、强制对象标签治理、纯模型调用基座与数据层解耦）；
  * 全 TypeScript（`Node.js LTS` + `Hono` + `Zod` + `Drizzle ORM`）统一后端技术栈定案、区域物理隔离拓扑及从过渡态平滑收敛的演进路线；
  * 角色进程边界与接口隔离：正式纯净客户端网关（`bff`，物理移除 `/v2/ops/*` 路由）、同仓独立管理端进程（`admin-api`）与独立测试台架运行器（`testbench-runner`，基于库级 `PipelineHooks`、`APP_ENV=local` 与 `APP_ENV=staging` 双态分层及 `JWS` 门禁证明签发），以及服务端硬编码对象标签（`caller_source`）注入规范；
  * 业务编排与预处理层的统一职责：确定性采编清洗、长度前缀 `uint32_be` 完整性指纹、主帖优先并发通道、带 `controller_epoch` 与 `demand_revision` 版本锁的滑动窗口跳段续播调度、公私域裁决与语义缓存回源编排；
  * 纯模型调用基座（文本模型基座与语音模型基座）的协议适配、主备容灾策略、按对象标签隔离的熔断器、TTS 入口送音文本摘要重算、离线音色增益标定与在线单遍真峰值限幅水印 `AAC (.m4a)` 编码管线及厂商原始用量采集；
  * 数据与缓存层的云原生双域物理隔离架构：`PostgreSQL` + `Redis` + 区域对象存储 + 区域 KMS 托管每用户独立 `DEK`，统一托管 `PUBLIC` 公共共享缓存域与 `PRIVATE` 账号独享加密缓存域，以及每用户 `DEK` 密码学擦除闭环；
  * 按各模型厂商原口径真实计量与面向用户的整数毫点统一额度池（`*_mc`）结算状态机（含跨账号命中 `PUBLIC` 公共缓存语音扣点与 `charge_shared_cache_hit` 配置开关）；
  * 生产安全默认闭环（Fail-Closed）约束与后端质量防线。

* **绝对排他范围 (Out-of-Scope)**：
  * 移动端（`iOS 18.0+` 双 Bundle ID / Android）网页采集、端侧播放器内核、端侧本地加密存储与界面交互：归口于 `docs/sdd.md` 与 `docs/prd/prd-ios.md`；
  * 管理后台角色切换、硬件通行密钥重验、签名配置包灰度发布与运营页面视图：归口于 `admin-console/docs/admin_sdd.md` 与 `docs/prd/prd-admin-console.md`；
  * 订阅档位商业定价、面向用户的具体额度数值与费率折算常数：归口于 `config/quotas.yaml`、`config/credit-rates/` 与《商业化精算与配额配置表》；
  * 跨端线上 HTTP/SSE 字段级 JSON Schema 与 OpenAPI 冻结契约：归口于 `contracts/`、`packages/contracts/` 与 `ios/SharedKit/Protocols/`；
  * 容器构建、Docker Compose 分组、宿主机端口互斥及云端部署操作步骤：归口于 `docs/deployment_and_docker_spec.md`；
  * 关系型数据库物理表结构 DDL、索引调优、大模型提示词模板文本与离线评测基准集：分别归口于 `config/`、`evals/`、《后端数据库物理设计规范》与《AI 采编策略与评测规范》；
  * **全栈绝对禁区**：严禁引入截图上传与 OCR；严禁修改原帖与评论正文语义或改写同语种免译路径（`SAME_LANG_VERBATIM`）；严禁面向终端客户端契约开放自由文本提示词字段；严禁构建热榜或输出平台计数、排名等虚荣指标文案；严禁第三方平台登录 Cookie 出端或在日志与监控中输出正文原文、原始外链、明文密钥或用户真实身份。

### 1.2 文档元数据与版本履历

* **文档名称**：Post&Comments Reader 后端系统设计文档（Backend SDD）
* **版本号**：`v1.3.0`
* **修订日期**：`2026-11-27`
* **关联上位与同级文档**：`docs/sdd.md`（v3.0.0）、`admin-console/docs/admin_sdd.md`（v1.2.0）、`docs/deployment_and_docker_spec.md`（v1.3.0）、`docs/superpowers/plans/2026-11-26-fullstack-architecture-convergence-plan.md`、`contracts/`

| 版本号 | 发布日期 | 变更类型 | 核心架构变更说明 |
| :--- | :--- | :--- | :--- |
| **v1.0.0** | 2026-11-25 | 初始基线 | 确立全 TypeScript 分层架构、统一底层管线、对象标签治理、双域缓存与统一额度池模型。 |
| **v1.1.0** | 2026-11-26 | 防超前合成修订 | 新增 SSE 滑动窗口按需预取（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）、低水位续拉、暂停超时断流与跳段禁回填前段约束。 |
| **v1.2.0** | 2026-11-26 | **全栈架构融合收敛定案** | **1. 纯净网关与独立测试运行器**：正式 `bff` 物理移除全部 `/v2/ops/*` 路由；研发调试与门禁收敛至独立 `testbench-runner`（基于库级 `PipelineHooks`、`APP_ENV=local` 实验态 vs `APP_ENV=staging` 只读门禁态及 `JWS` 门禁证明签发）；管理端独立为同仓 `admin-api` 角色进程。<br>**2. 云原生加密存储与密码学擦除**：明确 `PostgreSQL + Drizzle ORM + Redis + 区域对象存储 + 每用户 DEK` 方案，注销时销毁 `user_keys` 中的 `DEK` 实现密码学擦除。<br>**3. 滑动窗口版本锁与公共缓存计费**：引入 `controller_epoch` 与 `demand_revision` 单调 CAS 校验防并发重连冲突；明确整数毫点（`*_mc`）核算及跨账号命中 `PUBLIC` 公共缓存免扣文本/翻译、按档位语音费率扣点规则（受 `charge_shared_cache_hit` 控制，底层厂商成本记 `0`）。<br>**4. 语音入口校验与在线单遍编码**：升级长度前缀 `uint32_be` 指纹、TTS 入口送音文本摘要重算 `server_text_sha256`、离线音色增益标定 $G_{\text{voice\_db}}$ + 在线单遍 `-1 dBTP` 真峰值限幅 + 双区隐式水印 + `AAC (.m4a)` 输出。 |
| **v1.3.0** | 2026-11-27 | **客户端 v3 网关模块收敛** | 新增 `apps/server/src/modules/client-gateway/` 统一承接 `/v3/*` 客户端鉴权、账号摘要（`remaining_mc` / `granted_mc`）、偏好同步（`playback_style`）、推荐流/个人帖与 `DELETE /v3/account/erasure`；会话密钥 `session_key_enc` 经每用户 DEK 加密落库并支撑每会话区域绑定 HMAC v3 验签；认证 TTL、重试阈值与 Pepper 全部参数化并纳入生产启动 Fail-Closed 拦截。 |

* **已确认架构定案**：
  * **后端统一技术栈与角色分离**：全 TypeScript（`Node.js LTS` + `Hono` + `Zod` + `Drizzle ORM`），底层基础设施为 `PostgreSQL` + `Redis` + 兼容 S3 协议区域对象存储 + 区域 KMS。实验性 `backend-bff/python/` 与 `eval/verify_python_bff_stream.py` 已清理归档，既有 `backend-orchestrator` 分阶段平滑迁入统一工程 `apps/server/`，并按独立入口进程分离 `bff`（纯净客户端网关）、`admin-api`（受限管理端）与外部 `testbench-runner`（测试与门禁运行器）。
  * **`PRIVATE` 私有缓存与每用户 `DEK` 密码学擦除**：允许文本与音频产物按不可逆 $H_{\text{acct}}$ 物理分桶隔离并使用区域 KMS 信封托管的每用户独立 `DEK`（`AES-256-GCM`）静态加密落盘，受 $T_{\text{priv\_ttl\_hours}}$ 约束，注销时销毁 `DEK` 完成密码学擦除。
  * **统一毫点额度池与公共缓存计费**：底层模型基座按厂商原口径记录真实用量与微单位成本；用户侧统一以整数毫点（`*_mc`，`1` 点 `= 1000` 毫点）原子核销单一余额池 $Q_{\text{pool\_mc}}$；本人复听与样帖零扣点，跨账号命中有效 `PUBLIC` 公共缓存免扣文本/翻译、按当前档位语音费率扣减语音毫点（底层成本记 `0`，受 `charge_shared_cache_hit` 控制）。
  * **版本化滑动窗口防超前合成**：SSE 推流强制实行带 `controller_epoch` / `demand_revision` 版本锁的滑动窗口按需预取 + 连接取消 `AbortSignal` 即时中止 + 暂停超时断流续播。

### 1.3 自定义符号与外部依赖参数说明

本文档涉及的外部依赖阈值、待标定运行期参数与商业化配置均采用符号化接口表达，严禁在规格或业务代码中早熟固化为硬编码常量。所有表示时间、容量、偏移、响度与额度的接口字段均强制携带物理量纲后缀（`_ms`、`_sec`、`_hours`、`_bytes`、`_lufs`、`_dbtp`、`_mc`、`_micros`）：

| 符号 | 物理 / 工程含义 | 量纲与约束形态 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $H_{\text{unit}}$ | 单个正文或评论单元经确定性清洗后的长度前缀原文完整性指纹 | `SHA-256` 小写十六进制摘要（`lp(unit_id) \|\| lp(author_id) \|\| lp(clean_text)`，其中 `lp(s) = uint32_be(byteLen) \|\| utf8(s)`） | `packages/canonical-spec/SPEC.md` / `docs/sdd.md` |
| $H_{\text{acct}}$ | 账号单向不可逆作用域隔离哈希（`account_scope_hash`） | `SHA-256` 十六进制摘要，禁止由其反推明文 `user_id` | `docs/sdd.md` |
| $T_{\text{pub\_text\_ttl\_hours}}$ | 公共域文本产物（译文、脚本）缓存生存时长 | 正整数小时（`_hours`），参数化配置 | `config/privacy.yaml` |
| $T_{\text{pub\_audio\_ttl\_hours}}$ | 公共域音频切片缓存生存时长 | 正整数小时（`_hours`），参数化配置 | `config/privacy.yaml` |
| $T_{\text{priv\_ttl\_hours}}$ | 私有独享域文本与音频缓存最大生存时长 | 正整数小时（`_hours`），超期自动物理清理 | `config/privacy.yaml` / `docs/sdd.md` |
| $T_{\text{resume\_ttl\_sec}}$ | 断线续播会话状态保留窗口 | 正整数秒（`_sec`） | `config/runtime.yaml` |
| $W_{\text{ahead\_sec}}$ | 单轮 SSE 滑动窗口允许超前合成的最大累计音频时长上限 | 正整数秒（`_sec`），参数化配置 | `config/runtime.yaml` |
| $N_{\text{ahead\_max}}$ | 单轮 SSE 滑动窗口允许超前合成的最大句子数上限 | 正整数句，参数化配置 | `config/runtime.yaml` |
| $W_{\text{low\_water\_sec}}$ | 客户端本地待播音频剩余时长低水位线（跌破后续拉下一窗口） | 正整数秒（`_sec`），约束 $0 < W_{\text{low\_water\_sec}} < W_{\text{ahead\_sec}}$ | `config/runtime.yaml` |
| $T_{\text{pause\_abort\_sec}}$ | 客户端进入暂停态后主动断开 SSE 连接的宽限超时阈值 | 正整数秒（`_sec`），参数化配置 | `config/runtime.yaml` |
| $T_{\text{hedge\_ms}}$ | 语音主备对冲竞速触发延迟阈值 | 正整数毫秒（`_ms`），$0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | `config/routing/` |
| $T_{\text{tts\_timeout\_ms}}$ | 单次云端语音厂商调用超时上限 | 正整数毫秒（`_ms`） | `config/routing/` |
| $T_{\text{llm\_timeout\_ms}}$ | 单次云端文本大模型调用超时上限 | 正整数毫秒（`_ms`） | `config/routing/` |
| $N_{\text{cb\_fail}}, T_{\text{cb\_cool\_ms}}$ | 厂商级熔断器连续失败阈值与半开冷却时长 | 正整数次 / 正整数毫秒（`_ms`） | 《安全工程与运维规范》 |
| $G_{\text{voice\_db}}, L_{\text{target\_lufs}}, P_{\text{peak\_dbtp}}$ | 音色离线标定固定增益、整篇验收目标综合响度与在线单遍真峰值上限 | 分贝（`dB`）/ 响度（`_lufs`）/ 真峰值（`_dbtp`） | `config/voices/` |
| $B_{\text{pub\_max\_bytes}}, B_{\text{priv\_max\_bytes}}$ | 公共域与单账号私有域对象存储容量配额上限 | 正整数字节（`_bytes`），超限触发 LRU 淘汰 | 基础设施配额配置 |
| $Q_{\text{pool\_mc}}$ | 账户当前计费周期的统一可用额度池整数毫点余额（`1` 点 `= 1000` 毫点） | 非负整数毫点（`_mc`） | `config/quotas.yaml` / `docs/prd/prd.md` |
| $R_{\text{daily}}$ | 单账户单日公平使用调用次数上限（FUP） | 正整数次/自然日 | `config/quotas.yaml` |
| $B_{\text{run\_micros}}, B_{\text{suite\_micros}}, B_{\text{day\_micros}}$ | `testbench-runner` 预发态单次运行、单次套件与单区单日真实厂商调用微单位预算上限 | 正整数货币微单位（`_micros`） | `evals/suites.yaml` |
| $r_{\text{fx}}$ | 美元兑人民币记账汇率（`usd_to_cny_rate`） | 正实数 | `config/vendors/pricing/` |
| $\alpha_{\text{in}}, \alpha_{\text{out}}, \alpha_{\text{char}}, \alpha_{\text{tts\_tok}}, \alpha_{\text{audio\_ms}}$ | 文本输入/输出 Token 及语音字符/Token/毫秒折算至统一额度池毫点的费率系数 | 非负实数，按厂商与模型档位参数化配置 | `config/credit-rates/` |

---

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
  * （过渡期兼容说明：在当前仓库完成 Phase 3 切流前，`backend-bff/Dockerfile` 暂保留既有 `PCR_ENABLE_OPS_ROUTES=0` 静态门禁锚点。）
* **同仓管理端角色进程（`admin-api`，`apps/server/src/entry/admin-api.ts`）**：
  * 独立于 `bff` 部署在企业零信任网关后，仅使用受限数据库账号 `admin_limited`，承接配置包灰度发布、运行时应急开关、推荐流策展预热与客服运维闭环（详细契约归口 `admin-console/docs/admin_sdd.md`）。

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

## 9. 全 TypeScript 统一后端收敛与迁移路线

按已确认的全 TypeScript 统一后端与单仓架构定案（详细任务拆解与准出命令见 `docs/superpowers/plans/2026-11-26-fullstack-architecture-convergence-plan.md`），按以下有序阶段平滑收敛，全程保持回归门禁全绿：

### 阶段一：权威规格对齐、废弃过渡目录清理与单仓契约基座
* 已归档 `docs/superpowers/plans/2026-11-25-python-bff-migration.md` 并彻底清理实验性 `backend-bff/python/` 目录与 `eval/verify_python_bff_stream.py`，恢复 TypeScript 为后端唯一演进运行时；
* 建立根目录 `pnpm workspaces + Turborepo` 单仓与共享工具链；落地 `packages/canonical-spec`（`uint32_be` 长度前缀黄金向量，TS 与 Swift 100% 校验一致）、`packages/contracts`（`Zod` 单一契约源自动生成 OpenAPI 与 Swift 模型）及 `packages/config-schema`（`Ed25519` 配置包签名与验签）。

### 阶段二：核心后端全 TypeScript 合并、缺陷闭环与云原生存储账本
* 清零后端代码评审识别的 P0/P1 安全与一致性缺陷（启动 Fail-Closed、私有音频零明文落盘、配额耗尽终态锁、账期刷新、暖缓存 `start_unit_id` 裁剪、真实厂商与音色缓存键）；
* 将 `backend-orchestrator` 全量平移至 `apps/server/` 统一工程并通过静态红线与等价黄金集回归后，下线独立 Python 编排服务与容器；
* 以 `PostgreSQL + Drizzle ORM + Redis + 区域对象存储 + 区域 KMS 每用户 DEK` 替换本地磁盘 JSON 存储，落地整数毫点统一额度池、跨账号 `PUBLIC` 缓存语音扣点（`charge_shared_cache_hit`）、`controller_epoch / demand_revision` 版本化滑动窗口与 `FFmpeg` 在线单遍限幅水印 `AAC (.m4a)` 编码管线。

### 阶段三：纯净生产网关、分层测试台架与管理后台收敛
* 从正式 `bff` 入口物理移除全部 `/v2/ops/*` 路由，抽离独立 `apps/testbench/runner`（基于库级 `PipelineHooks` 区分 `APP_ENV=local` 实验态与 `APP_ENV=staging` 只读门禁态并签发 `JWS` 门禁证明）；
* 同仓建立受限数据库角色（`admin_limited`）驱动的 `admin-api` 角色进程，对接 `Ed25519` 签名配置包灰度发布、限时应急开关、事件关联批量补偿与公共缓存 `denylist` 下架闭环，并与 `iOS 18.0+` 双 Bundle ID 客户端完成全链路契约协同。
