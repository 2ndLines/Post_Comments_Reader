# Post&Comments Reader — 后端系统设计文档 (Backend System Design Document)

---

## 1. 文档边界、版本履历与符号规范

### 1.1 管辖边界声明 (In-Scope & Out-of-Scope)

* **主管收录范围 (In-Scope)**：
  * 后端目标总体分层架构与核心不变量（单一底层管线、强制对象标签治理、纯模型调用基座与数据层解耦）；
  * 全 TypeScript（`Node.js` + `Hono` + `Zod`）统一后端技术栈定案、区域物理隔离拓扑及从现有混合服务收敛的演进路线；
  * 应用接口层（正式客户端门面与研发运维门面）的编译期能力隔离与服务端硬编码对象标签（`caller_source`）注入规范；
  * 业务编排与预处理层的统一职责：采编规则清洗、流式快车道与跳段续播调度、公私域裁决、语义缓存键构造与缓存回源编排；
  * 纯模型调用基座（文本模型基座与语音模型基座）的协议适配、主备容灾策略、按对象标签隔离的熔断器及厂商原始用量采集；
  * 数据与缓存层的物理隔离架构：`PUBLIC` 共享缓存域与 `PRIVATE` 账号独享加密落盘缓存域统一托管文本与音频产物，以及账号注销全量擦除契约；
  * 按各模型厂商原口径真实计量与面向用户的统一额度池结算状态机；
  * 生产安全默认闭环（Fail-Closed）约束与后端质量防线。

* **绝对排他范围 (Out-of-Scope)**：
  * 移动端（iOS / Android）网页采集、端侧播放器内核、端侧本地加密存储与界面交互：归口于 `docs/sdd.md` 与 `docs/prd.md`；
  * 订阅档位商业定价、面向用户的具体额度数值与费率折算常数：归口于 `docs/prd.md` 与《商业化精算与配额配置表》；
  * 跨端线上 HTTP/SSE 字段级 JSON Schema 与 OpenAPI 冻结契约：归口于 `contracts/` 与 `ios/SharedKit/Protocols/`；
  * 容器构建、Docker Compose 分组、宿主机端口互斥及云端部署操作步骤：归口于 `docs/deployment_and_docker_spec.md`；
  * 关系型数据库物理表结构 DDL、索引调优、大模型提示词模板文本与离线评测基准集：分别归口于《后端数据库物理设计规范》与《AI 采编策略与评测规范》；
  * **全栈绝对禁区**：严禁引入截图上传与 OCR；严禁修改原帖与评论正文语义或改写同语种免译路径（`SAME_LANG_VERBATIM`）；严禁面向终端客户端契约开放自由文本提示词字段；严禁构建热榜或输出平台计数、排名等虚荣指标文案；严禁第三方平台登录 Cookie 出端或在日志与监控中输出正文原文、原始外链、明文密钥或用户真实身份。

### 1.2 文档元数据与架构定案基线

* **文档名称**：Post&Comments Reader 后端系统设计文档（Backend SDD）
* **版本号**：`v1.1.0`
* **修订日期**：`2026-11-26`
* **关联上位与同级文档**：`docs/sdd.md`、`docs/prd.md`、`docs/deployment_and_docker_spec.md`、`contracts/`
* **已确认架构定案**：
  * **后端统一技术栈**：全 TypeScript（`Node.js` + `Hono` + `Zod`），底层基础设施为 `PostgreSQL` + `Redis` + 兼容 S3/R2 协议的对象存储；废弃既有 `backend-bff/python/` 迁移计划，并将 `backend-orchestrator` 既有文本编排与校验能力分阶段平滑迁入 TypeScript 统一工程。
  * **`PRIVATE` 私有缓存策略**：允许文本产物与音频产物在服务端以**账号独享、静态加密**形态落盘缓存，强制绑定不可逆 `account_scope_hash` 物理隔离、配置明确有效期上限、并接入账号注销全量物理擦除闭环（后续须同步修订 `docs/sdd.md` 与对应验收红线）。
  * **用户计费与配额形态**：采用**统一额度池**模式；底层模型基座严格按各模型厂商原始计价口径（文本按输入/输出 Token，语音按字符、Token 或音频时长）精确计量与记账，向用户侧按统一折算规则实时核销单一余额池（后续须同步修订 `docs/prd.md`、`docs/sdd.md` 及 `contracts/` 契约）。
  * **防超前合成与额度保护机制**：SSE 推流严禁无流控全篇预合成，强制实行**滑动窗口按需预取 + 断流即停 + 暂停超时断流续播**，确保用户暂停、锁屏、切帖或跳段时不会白白合成未收听段落并误扣额度。

### 1.3 自定义符号与外部依赖参数说明

本文档涉及的外部依赖阈值、待标定运行期参数与商业化配置均采用符号化接口表达，严禁在规格或业务代码中早熟固化为硬编码常量。所有表示时间、容量、偏移与响度的接口字段均强制携带物理量纲后缀（`_ms`、`_sec`、`_hours`、`_bytes`、`_lufs`、`_dbtp`）：

| 符号 | 物理 / 工程含义 | 量纲与约束形态 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $H_{\text{unit}}$ | 单个正文或评论单元的原文完整性指纹 | `SHA-256` 十六进制摘要（`unit_id \|\| author_id \|\| clean_text`） | `docs/sdd.md` |
| $H_{\text{acct}}$ | 账号单向不可逆作用域隔离哈希（`account_scope_hash`） | `SHA-256` 十六进制摘要，禁止由其反推明文 `user_id` | `docs/sdd.md` |
| $T_{\text{pub\_text\_ttl\_hours}}$ | 公共域文本产物（译文、脚本）缓存生存时长 | 正整数小时（`hours`），参数化配置 | 运行期缓存策略配置 |
| $T_{\text{pub\_audio\_ttl\_hours}}$ | 公共域音频切片缓存生存时长 | 正整数小时（`hours`），参数化配置 | 运行期缓存策略配置 |
| $T_{\text{priv\_ttl\_hours}}$ | 私有独享域文本与音频缓存最大生存时长 | 正整数小时（`hours`），超期自动物理清理 | 《安全工程与运维规范》 / `docs/sdd.md` |
| $T_{\text{resume\_ttl\_sec}}$ | 断线续播会话状态保留窗口 | 正整数秒（`sec`） | `contracts/runtime_params.default.json` |
| $W_{\text{ahead\_sec}}$ | 单轮 SSE 滑动窗口允许超前合成的最大累计音频时长上限 | 正整数秒（`sec`），参数化配置 | `contracts/runtime_params.default.json` |
| $N_{\text{ahead\_max}}$ | 单轮 SSE 滑动窗口允许超前合成的最大句子数上限 | 正整数句，参数化配置 | `contracts/runtime_params.default.json` |
| $W_{\text{low\_water\_sec}}$ | 客户端本地待播音频剩余时长低水位线（跌破后续拉下一窗口） | 正整数秒（`sec`），约束 $0 < W_{\text{low\_water\_sec}} < W_{\text{ahead\_sec}}$ | 《客户端播放缓冲规范》 / `contracts/runtime_params.default.json` |
| $T_{\text{pause\_abort\_sec}}$ | 客户端进入暂停态后主动断开 SSE 连接的宽限超时阈值 | 正整数秒（`sec`），参数化配置 | 《客户端播放缓冲规范》 / `contracts/runtime_params.default.json` |
| $T_{\text{hedge\_ms}}$ | 语音主备对冲竞速触发延迟阈值 | 正整数毫秒（`ms`） | `contracts/runtime_params.default.json` |
| $T_{\text{tts\_timeout\_ms}}$ | 单次云端语音厂商调用超时上限 | 正整数毫秒（`ms`） | `contracts/runtime_params.default.json` |
| $T_{\text{llm\_timeout\_ms}}$ | 单次云端文本大模型调用超时上限 | 正整数毫秒（`ms`） | 厂商配置表 |
| $N_{\text{cb\_fail}}, T_{\text{cb\_cool\_ms}}$ | 厂商级熔断器连续失败阈值与半开冷却时长 | 正整数次 / 正整数毫秒（`ms`） | 《安全工程与运维规范》 |
| $L_{\text{target\_lufs}}, P_{\text{peak\_dbtp}}$ | 音频后台归档目标综合响度与真峰值上限 | 响度（`LUFS`）与真峰值（`dBTP`） | `contracts/runtime_params.default.json` |
| $B_{\text{pub\_max\_bytes}}, B_{\text{priv\_max\_bytes}}$ | 公共域与单账号私有域磁盘/对象存储容量配额上限 | 正整数（`bytes`），超限触发 LRU 淘汰 | 基础设施配额配置 |
| $Q_{\text{pool}}$ | 账户当前计费周期的统一可用额度池余额 | 非负有界数值（统一计费单位） | 《商业化精算与配额配置表》 / `docs/prd.md` |
| $R_{\text{daily}}$ | 单账户单日公平使用调用次数上限（FUP） | 正整数次/自然日 | 《商业化精算与配额配置表》 |
| $r_{\text{fx}}$ | 美元兑人民币实时/配置记账汇率（`usd_to_cny_rate`） | 正实数 | 路由与财务配置表 |
| $\alpha_{\text{in}}, \alpha_{\text{out}}, \alpha_{\text{char}}, \alpha_{\text{tts\_tok}}, \alpha_{\text{audio\_ms}}$ | 文本输入/输出 Token 及语音字符/Token/毫秒折算至统一额度池的费率系数 | 非负实数，按厂商与模型档位参数化配置 | 《商业化精算与配额配置表》 |

---

## 2. 核心架构原则与总览

### 2.1 架构不变量

后端系统演进必须持续满足以下核心不变量：

* **底层管线唯一原则**：文本模型调用基座、语音模型调用基座与双域数据缓存层在系统内各自仅存在唯一权威实现。管理后台、研发测试台架、推荐流预热与正式客户端接口均必须通过统一业务编排管线接入底层能力，严禁任何外围入口绕过统一管线直连外部模型厂商或自行维护旁路缓存键。
* **职责严格正交原则**：规则型数据预处理（网页文本清洗、语音前防注入过滤）不属于大模型调用基座本体；缓存的物理隔离、加密落盘与擦除归属数据层，公私域裁决与回源调度归属编排层；模型基座仅聚焦协议适配、容灾熔断与原始用量采集。
* **对象标签强治理原则**：所有进入业务编排管线与模型基座的调用，必须携带由服务端应用接口层硬编码注入的封闭枚举来源标识（`caller_source`），严禁信任外部请求头或请求体自报来源；系统据此实现分渠道成本统计、监控分桶、熔断保护隔离与配额策略分流。
* **编译期接口隔离与生产默认闭环（Fail-Closed）**：正式客户端路由与研发运维路由通过 TypeScript 类型接口隔离能力边界；生产环境启动时必须强制关闭研发运维路由并强制开启身份提供商验签，缺失关键安全配置时拒绝启动。
* **双区域物理无共享原则**：`CN-Region`（中国大陆合规区，仅接境内合规备案模型与存储）与 `Global-Region`（海外合规区，强制企业级零数据留存 ZDR 协议）复用同构代码与镜像，但在数据库、Redis、对象存储与观测后端上彻底物理隔离。

### 2.2 后端总体分层架构图

```mermaid
flowchart TD
  subgraph L1["L1 应用接口层 (Facade & 服务端硬编码注入 caller_source)"]
    C_API["正式客户端网关接口<br/>/v2/streams/* /v2/auth/* /v2/account/*"]
    W_API["研发测试台架封装接口 (OPS 门控)<br/>/v2/ops/tts/* /v2/ops/director/*"]
    A_API["运营管理与探测接口 (OPS 门控)<br/>/v2/ops/feed/* /v2/ops/providers/*"]
  end

  subgraph L2["L2 业务编排与预处理层 (唯一统一管线)"]
    PRE["采编规则预处理<br/>HTML清洗 / 原文指纹 / 评论血缘"]
    FLOW["统一流程与流式调度<br/>主帖快车道 / start_unit_id / resume_cursor"]
    CACHE_COORD["公私域裁决与回源编排<br/>语义缓存键 / Cache-Aside / 响度归档调度"]
    METER["统一计量与额度池治理<br/>原口径记账 / 统一额度池核销 / FUP"]
  end

  subgraph L3["L3 纯模型调用基座 (TypeScript 双基座独立)"]
    LLM_CORE["文本模型基座 (LLM Substrate)<br/>协议适配 / 顺序切备 / 熔断隔离 / 服务端规则兜底"]
    TTS_CORE["语音模型基座 (TTS Substrate)<br/>安全过滤 / 协议适配 / 对冲竞速 / 熔断隔离 / 端侧语音兜底"]
  end

  subgraph L4["L4 数据与缓存层 (双域物理隔离与生命周期托管)"]
    PUB_CACHE["PUBLIC 公共共享缓存域<br/>统一托管公共译文 / 脚本 / 归一化音频"]
    PRIV_CACHE["PRIVATE 私有账号独享域<br/>绑定 account_scope_hash / 静态加密 / TTL / 注销联删"]
    CORE_DB["账本与治理持久化<br/>账户与额度池 / 凭证库(0600) / 分标签账单 / 报告"]
  end

  C_API -->|"受限生产能力接口"| FLOW
  W_API -->|"研发扩展能力接口"| FLOW
  W_API --> PRE
  A_API -->|"运营扩展能力接口"| FLOW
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
  C_API -->|"DELETE /v2/account/erasure"| PRIV_CACHE
  C_API -->|"DELETE /v2/account/erasure"| CORE_DB
```

---

## 3. 应用接口层与对象标签治理（L1）

### 3.1 能力接口编译期物理隔离

应用接口层承担鉴权、区域路由校验、请求防篡改验签（HMAC 与防重放 Nonce）、参数 Schema 校验及对象标签注入，不直接承载核心合成或模型路由逻辑。为杜绝研发调试参数误入生产客户端链路，编排层向应用接口层暴露分离的内部 TypeScript 接口：

* **受限生产能力接口（`ProductionOrchestrationPort`）**：仅供正式客户端路由持有。类型定义中不存在自定义系统提示词、指定厂商 ID、强制音色覆盖、草稿凭证或跳过配额字段。
* **研发与运维扩展能力接口（`OpsExtendedOrchestrationPort`）**：仅在 `NODE_ENV !== "production"` 且 `PCR_ENABLE_OPS_ROUTES === "1"` 时挂载至 `/v2/ops/*` 路由；允许在受控范围内传入提示词版本覆盖、单厂商排查锁定、草稿试听配置或免扣终端用户额度的预热标记。

### 3.2 对象标签（`caller_source`）规范

`caller_source` 必须为服务端封闭枚举，由各路由入口在构造内部调用上下文时**硬编码注入**，严禁从 HTTP Header 或 JSON Body 读取，且严禁在标签中携带任何用户身份、正文文本或自定义自由字符串。

| 对象标签枚举值 | 所属接入面 | 底层触发模型 | 熔断器隔离策略 | 用户额度池策略 |
| :--- | :--- | :--- | :--- | :--- |
| `client_stream_plan` | 正式客户端 `/v2/streams/orchestrate` | 文本模型基座 | 计入生产熔断器 | 核销用户统一额度池 |
| `client_stream_tts` | 正式客户端 `/v2/streams/orchestrate` | 语音模型基座 | 计入生产熔断器 | 核销用户统一额度池 |
| `workbench_clean` | 研发台架清洗核验 | 仅规则预处理 | 不涉及厂商熔断 | 不扣费 |
| `workbench_translate` | 研发台架跨语种译制核验 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 按测试账号口径核销或记入研发账单 |
| `workbench_script_gen` | 研发台架多槽位脚本生成 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 按测试账号口径核销或记入研发账单 |
| `workbench_prompt_evolve` | 研发台架提示词进化 | 文本模型基座 | 独立测试统计，不触发生产熔断 | 记入研发账单，不扣终端用户池 |
| `workbench_tts_batch` | 研发台架批量/单句脚本语音合成 | 语音模型基座 | 自动路由计观测；指定单厂商排查不污染生产熔断 | 按测试账号口径核销 |
| `workbench_tts_audition` | 研发台架音色试听与草稿试听 | 语音模型基座 | 严格隔离，失败绝不计入生产熔断 | 记入研发账单，不扣终端用户池 |
| `admin_feed_summarize` | 运营后台推荐贴文摘要 | 文本模型基座 | 独立观测，不触发生产用户链路误降级 | 记入运营成本账单，不扣用户池 |
| `admin_feed_warmup` | 运营后台推荐贴文公共音频预热 | 语音模型基座 | 独立观测，不触发生产用户链路误降级 | 记入运营成本账单，不扣用户池 |
| `ops_llm_probe` | 厂商中心连通性与模型探测 | 文本模型基座 | 严格隔离，绝不计入生产熔断 | 记入运维探测账单，不扣用户池 |

### 3.3 研发台架正式链路联调要求

为消除“台架测试通过但正式接口链路未经实测”的脱节，研发测试台架除保留单步白盒调试能力外，必须直接提供**正式客户端流式验证模式**：携带真实账号 Bearer 令牌与 HMAC 签名调用 `POST /v2/streams/orchestrate`，实时消费 SSE 音频流、支持选定起始单元（`start_unit_id`）跳段起播、模拟断线续播（`resume_cursor`）以及暖缓存复听验证。

---

## 4. 业务编排与预处理层（L2）

业务编排与预处理层是串联应用接口层、模型基座与数据层的唯一中枢。

### 4.1 采编规则预处理（独立于模型基座）

采编预处理为纯确定性代码规则模块，不调用大模型，也不纳入模型调用基座：
* 剥离网页 `<script>`、`<style>` 及 HTML 标签，解码标准 HTML 实体，剔除不可见控制与双向排版字符；
* 识别纯图片/媒体占位单元，避免将纯文本正文误判为媒体占位；
* 重建评论父子回复血缘树并校验结构置信度；
* 计算每个单元的原文完整性指纹 $H_{\text{unit}}$，并在后续所有环节强制守卫同语种免译路径（`SAME_LANG_VERBATIM`）原文不可篡改。

### 4.2 统一流式编排与跳段续播状态机

```mermaid
sequenceDiagram
  autonumber
  participant Client as 客户端 / 台架实流验证
  participant L1 as L1 应用接口层
  participant L2 as L2 唯一编排与缓存协调
  participant LLM as L3 文本模型基座
  participant TTS as L3 语音模型基座
  participant L4 as L4 双域数据与缓存层

  Client->>L1: POST /v2/streams/orchestrate (可选 start_unit_id / resume_cursor)
  L1->>L1: 鉴权 / HMAC防篡改 / 区域校验 / 注入 caller_source
  L1->>L2: 进入统一编排管线
  L2->>L4: 校验账户状态、FUP 频控与统一额度池预检
  L2->>L2: 裁决缓存域 (PUBLIC 或 PRIVATE) 并构造语义缓存键
  alt 暖缓存或复听回执命中
    L2->>L4: 按缓存域与 account_scope_hash 读取产物
    L2->>L2: 按 start_unit_id 裁剪目标起始单元及补齐章节头
    L2-->>Client: SSE 推送音频流 (零模型费用)
  else 缓存未命中
    L2->>LLM: 匿名 ephemeral_task_id 请求编排与译制 (主帖快车道优先)
    LLM-->>L2: 流式产出校验后脚本句 + 原始 Token 用量
    L2->>L4: 写入对应域文本缓存 + 核销文本消耗额度
    loop 逐句到达且未取消连接且未达窗口上限
      L2->>L2: 若位于 start_unit_id 之前则跳过不合成不扣费
      L2->>L4: 查对应域音频缓存 (含厂商与真实音色维度)
      alt 音频缓存未命中
        L2->>TTS: 请求单句语音合成 (绑定连接 AbortSignal，自动路由走对冲容灾)
        TTS-->>L2: 音频字节流 + 原始字符/Token/时长用量 + 真实音色
        L2->>L4: 写入对应域音频缓存 (PUBLIC 触发异步响度归档)
      end
      L2->>L4: 扣减统一额度池并检查是否归零
      alt 额度归零
        L2->>L4: 持久化终态与 handover 接力载荷 (阻断续传重入合成)
        L2-->>Client: SSE 推送 quota_exhausted_handover 并结束云端合成
      else 达到单轮窗口上限 (W_ahead_sec 或 N_ahead_max)
        L2->>L4: 持久化续播游标与剩余待合成队列
        L2-->>Client: SSE 推送窗口收束事件 (含 resume_cursor) 并停止本轮合成
      else 额度充足且未满窗
        L2-->>Client: SSE 实时推送 utterance_ready 与 metering_checkpoint
      end
    end
  end
```

关键工程约束（含防超前扣费与评审缺陷闭环）：
* **滑动窗口按需预取（杜绝整篇无控合成）**：服务端单轮 SSE 推流必须受双阈值硬上限约束——累计已合成时长达到 $W_{\text{ahead\_sec}}$ 或句数达到 $N_{\text{ahead\_max}}$（任一先触发）时，立即停止继续调用云端语音基座，保存剩余待合成脚本及续播状态并发送窗口收束事件（携带 `resume_cursor`）正常结束本轮流；待客户端本地剩余可播音频跌至低水位线 $W_{\text{low\_water\_sec}}$ 时，再携带 `resume_cursor` 发起下一窗口续拉，期间不重跑文本编排且不重复扣减已下发段落；
* **暂停超时断流与连接取消即时中止**：客户端进入暂停态且持续超过 $T_{\text{pause\_abort\_sec}}$ 后，须主动断开当前 SSE 连接并记录已收到的最新段号（恢复播放时携带 `resume_cursor` 续拉）；服务端一旦感知连接断开（`cancel` / `abort`），必须立即通过 `AbortSignal` 中止正在进行的下游请求并阻断后续句子进入合成，确保单次异常中断的最大未消费误差严格收敛至当前在途单句以内；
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
* **音频切片缓存键**：基于 `{schema_ver, sanitized_tts_text, target_lang, provider_id, resolved_voice_id, emotion, region_watermark_profile}` 计算 `SHA-256`（必须在查缓存前解析出**真实厂商与具体音色 ID**，避免角色槽位换音色后串音，且保障推荐预热、台架合成与客户端流式播放完全命中同一份公共缓存）。
* **并发防击穿（SingleFlight）**：同缓存键在飞行中的回源请求在进程内（单机）或经 Redis 分布式锁（多实例）合并，防止高并发冷启动对同一热点贴文重复计费。

---

## 5. 纯模型调用基座（L3）

模型调用基座分为**文本模型基座**与**语音模型基座**，均以 TypeScript 实现并运行于统一后端工程内，遵循“纯调用、无存储、强脱敏、可观测”原则：不直接读写业务缓存文件、不接触明文 `user_id`（仅接收匿名 `ephemeral_task_id` 与 `caller_source`）。

### 5.1 文本模型基座（LLM Substrate）

* **协议适配**：统一封装 OpenAI 兼容协议、Gemini 原生协议、Anthropic 原生协议，并受区域合规守卫约束（海外专属厂商锁定 `Global-Region`，严禁在 `CN-Region` 路由）。
* **容灾与熔断策略**：
  * 采用**优先级主备顺序切备**（不采用并发双发对冲，避免高成本上下文重复消耗 Token 与放大上游限流）；
  * 维护厂商级熔断器（依据 $N_{\text{cb\_fail}}$ 与 $T_{\text{cb\_cool\_ms}}$ 自动摘除故障节点与半开探测）；依据 `caller_source` 做熔断隔离，`ops_llm_probe` 与 `workbench_*` 排障失败不计入生产熔断计数；
  * 当全部云端文本厂商不可用时，由编排层在通过合规门禁前提下切换至**服务端规则兜底**（按原帖与评论顺序确定性拼装免译直读脚本）。
* **标准原始计量输出**：每次调用统一返回 `{provider_id, model_id, input_tokens, output_tokens, latency_ms, fallback_used}`；密钥在任何异常堆栈返回前必须强制脱敏擦除。

### 5.2 语音模型基座（TTS Substrate）

* **入口前置语音安全过滤**：内嵌于语音模型调用入口的确定性安全过滤器（`tts-sanitizer`），仅在送入 TTS 引擎前剔除 XML/SSML 控制标签（防 SSML 注入）、Emoji 表情符号与不可见控制字符并压缩超长重复字符，绝不改写编排层保存的 `display_text` 与原文指纹 $H_{\text{unit}}$。
* **协议适配**：统一封装 DashScope HTTP TTS、DashScope WebSocket 实时 TTS、OpenAI Speech、ElevenLabs、MiniMax、火山引擎及开发态本机离线语音适配。
* **对冲容灾与熔断策略**：
  * 生产与自动路由模式统一走 `HedgedTtsGateway`：主厂商超过 $T_{\text{hedge\_ms}}$ 未返回时并发触发备用厂商竞速，超时上限受 $T_{\text{tts\_timeout\_ms}}$ 约束；研发台架自动路由模式复用同一对冲网关，仅在研发显式锁定单厂商排障或草稿试听时切换为单点直连执行器；
  * 厂商熔断器按 `caller_source` 隔离，`workbench_tts_audition`（含草稿试听）的失败绝不触发生产线路熔断；
  * 当主备云端 TTS 全部熔断不可用时，向上返回 `SERVER_TTS_UNAVAILABLE_FALLBACK` 供客户端无缝切换至**端侧系统语音兜底**。
* **标准原始计量输出**：按厂商配置计价模式原样返回 `{provider_id, model_id, resolved_voice_id, billing_mode, billed_chars, billed_tokens, audio_duration_ms, audio_bytes, latency_ms}`。
* **响度归一化慢轨触发**：当新合成的公共域音频写入数据层后，由编排层统一异步派发后台慢轨响度归一化任务（目标响度 $L_{\text{target\_lufs}}$，真峰值上限 $P_{\text{peak\_dbtp}}$），消除不同厂商及句子间的音量跳变。

---

## 6. 数据与缓存层（L4）

数据与缓存层统一承接文本产物、音频产物与业务治理数据的持久化，向上层暴露与具体存储介质解耦的抽象仓储接口（本机开发使用磁盘 + SQLite/本地卷，云端生产平滑映射至 `PostgreSQL` + `Redis` + S3/R2 区域对象存储）。

### 6.1 双域统一缓存存储架构

文本产物（译文、导播脚本）与音频产物（单句音频切片）共用统一的双域存储治理接口，彻底消除此前文本缓存无公私域隔离的漏洞：

| 缓存域 | 物理隔离方式 | 托管产物范围 | 加密与访问控制 | 生命周期与清理机制 |
| :--- | :--- | :--- | :--- | :--- |
| **`PUBLIC` 公共共享域** | 区域内共享内容寻址空间 | 公开贴文的译文、导播脚本、归一化音频切片 | 明文对象存储，跨用户与跨场景（预热/台架/正式播放）共享复用 | 文本按 $T_{\text{pub\_text\_ttl\_hours}}$、音频按 $T_{\text{pub\_audio\_ttl\_hours}}$ 自动过期；超容量上限 $B_{\text{pub\_max\_bytes}}$ 按 LRU 淘汰 |
| **`PRIVATE` 私有账号独享域** | 强制按不可逆 $H_{\text{acct}}$ 物理分桶与索引隔离 | 私有/需登录贴文的译文、导播脚本、音频切片 | 静态加密存储（`AES-256-GCM`）；所有读写接口强制入参校验请求方 $H_{\text{acct}}$，跨账号访问底层物理返回 `403 PRIVATE_CACHE_FORBIDDEN`；音频下载链接绑定短期签名与账号鉴权 | 统一受最大生存时长 $T_{\text{priv\_ttl\_hours}}$ 约束并自动清理；单账号超容量上限 $B_{\text{priv\_max\_bytes}}$ 触发账号内 LRU 淘汰；账号注销时全量物理擦除 |

> [!IMPORTANT]
> **私有音频与工作区隔离硬约束**：针对评审发现的“正式 `PRIVATE` 音频明文副本漏入长期研发工作区”问题，生产路径下的 `PRIVATE` 音频与文本产物严禁旁路写入未加密工作区目录；研发台架若需查看测试账号私有历史，必须经由同一套加密 `PRIVATE` 存储接口按该测试账号 $H_{\text{acct}}$ 受控读取。

### 6.2 账号注销全量擦除闭环（GDPR / 隐私合规）

触发 `DELETE /v2/account/erasure` 时，数据层必须以同一 $H_{\text{acct}}$ 执行原子级联清理：
* 立即作废会话凭证并标记账户已擦除；
* 物理销毁该账号在 `PRIVATE` 独享域下的全部加密文本缓存与加密音频切片；
* 销毁续播会话状态、统一额度池账本、交易关联映射及用户工作区记录；
* 审计日志仅保留脱敏后的擦除履约回执，不留存任何正文或个人身份信息。

### 6.3 核心治理持久化存储

* **账户与额度池账本**：持久化账户基础信息、固定归属区域（`home_region`）、订阅档位、计费周期标识、幂等授予记录、统一额度池余额 $Q_{\text{pool}}$ 及每日 FUP 计数。
* **厂商凭证与模型目录库**：本机持久化文件权限强制 `0600`，云端接入密钥托管服务；禁止凭证出镜像或在任何非授权接口返回明文密钥。
* **分对象标签财务与观测账单**：按 `caller_source`、`region_code`、`provider_id`、`model_id`、`billing_mode` 与缓存命中状态归集原始用量、真实金额与缓存节省额，支撑 FinOps 成本毛利核算与异常告警。

---

## 7. 按厂商原口径计量与统一额度池结算

### 7.1 底层按厂商原口径精确计量

系统底层不以单一粗略估算替代真实账单，而是按每个模型厂商的实际计价模式保存原始计量快照：

* **文本模型计价模式**：`PER_1M_TOKENS`（分别记录 `input_tokens` 与 `output_tokens` 及对应输入/输出单价）；
* **语音模型计价模式**：
  * `PER_10K_CHARS`（记录实际送入合成的有效字符数 `billed_chars`）；
  * `PER_1M_TOKENS`（适用于大模型语音合成，记录 `billed_tokens`）；
  * `PER_MINUTE_AUDIO`（记录合成产出音频实际时长 `audio_duration_ms`）。

每次调用完成（含缓存命中）均生成一条标准内部计量记录：
* **缓存未命中**：记录原始用量、按厂商币种（`CNY` / `USD`）与汇率 $r_{\text{fx}}$ 核算的真实成本，计入对应 `caller_source` 支出；
* **缓存命中**：原始上游调用成本记为 `0`，同时记录本应产生的 `saved_cost`，计入对应 `caller_source` 的缓存节省收益。

### 7.2 面向用户的统一额度池折算与核销状态机

向终端用户统一呈现单一额度池余额 $Q_{\text{pool}}$，底层将文本模型消耗与语音模型消耗通过参数化费率系数实时折算并原子核销：

$$\Delta Q_{\text{text}} = \alpha_{\text{in}} \cdot N_{\text{tok\_in}} + \alpha_{\text{out}} \cdot N_{\text{tok\_out}}$$

$$\Delta Q_{\text{tts}} = \begin{cases} \alpha_{\text{char}} \cdot N_{\text{char}}, & \text{计价模式为 } \texttt{PER\_10K\_CHARS} \\ \alpha_{\text{tts\_tok}} \cdot N_{\text{tts\_tok}}, & \text{计价模式为 } \texttt{PER\_1M\_TOKENS} \\ \alpha_{\text{audio\_ms}} \cdot D_{\text{audio\_ms}}, & \text{计价模式为 } \texttt{PER\_MINUTE\_AUDIO} \end{cases}$$

```mermaid
stateDiagram-v2
  [*] --> Precheck: 发起业务请求
  Precheck --> RejectedFup: 超出当日 FUP 上限 R_daily (HTTP 429)
  Precheck --> RejectedQuota: Q_pool <= 0 (HTTP 402)
  Precheck --> ActiveStream: 预检通过并校验计费周期自动刷新
  ActiveStream --> DeductText: 文本基座冷调用完成 -> 核销 ΔQ_text
  DeductText --> ActiveStream: Q_pool > 0 进入逐句语音
  DeductText --> ExhaustedHandover: Q_pool <= 0
  ActiveStream --> DeductTts: 语音基座单句合成完成 -> 核销 ΔQ_tts
  DeductTts --> ActiveStream: Q_pool > 0 且未满窗 -> 推送 metering_checkpoint
  DeductTts --> WindowPaused: 达到 W_ahead_sec 或 N_ahead_max -> 保存 resume_cursor 收束本轮
  DeductTts --> ExhaustedHandover: Q_pool <= 0 持久化终态并推送 handover
  WindowPaused --> ActiveStream: 客户端缓冲跌至 W_low_water_sec 或恢复播放 -> 携带 resume_cursor 续拉
  ActiveStream --> Completed: 全篇完成或客户端暂停超时/切帖主动断流即停
  ExhaustedHandover --> [*]: 后续续传仅重发 handover 绝不重入合成
  Completed --> [*]
```

核心防套利与一致性约束：
* **防超前合成误扣保护**：计费核销严格与滑动窗口预取上限（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）及连接活性绑定；未达续拉条件、连接已断开或跳段跳过的前段严禁提前合成并扣减 $Q_{\text{pool}}$，保障用户仅对实际缓冲与收听的段落承担费用。
* **周期自动刷新与幂等授予**：账本持久化每个账户的当前计费周期标识（自然月或订阅周期），免费档与付费档跨周期时自动幂等重置周期额度；内购回执校验严格基于交易唯一 ID 幂等入账，禁止重放刷额。
* **缓存复听零扣费锚定**：仅当命中有效缓存（`PUBLIC` 公共缓存或该账号 $H_{\text{acct}}$ 下存活的 `PRIVATE` 独享缓存）且未触发新一次模型调用时，豁免本次模型额度扣减；若缓存已过期清除或用户更改偏好触发重新生成，则按新消耗正常核销。
* **非终端来源免扣用户池**：`admin_feed_summarize`、`admin_feed_warmup`、`workbench_tts_audition`、`workbench_prompt_evolve` 与 `ops_llm_probe` 仅记入平台分标签财务账单，绝不扣减终端用户额度池。
* **服务端兜底防套利**：仅当服务端监控确认云端主备厂商全部熔断并主动下发降级信令时，才豁免未合成段落的扣费，不接受客户端单方面上报退费。

---

## 8. 生产安全门禁与工程质量防线

结合既有安全规范与后端代码评审结论，后端启动与运行期必须内置以下不可绕过的硬防线：

* **生产模式 Fail-Closed 启动自检**：
  * 当 `NODE_ENV === "production"` 时，无论外部是否漏配环境变量，默认强制关闭 `/v2/ops/*` 路由（除非在非生产测试显式开启）；若生产环境错误传入启用调试路由开关或关闭 OIDC 公钥验签开关，服务必须直接拒绝启动并退出；
  * 缺失区域签名密钥、加密主密钥或必要数据库连接配置时直接启动失败，禁止回退至开发态默认测试密钥。
* **鉴权与契约一致性**：
  * 全端强制登录态访问控制与 `home_region` 绑定校验必须在所有业务接口与 OpenAPI 契约间完全一致（含样帖接口鉴权策略的契约与实现对齐）；
  * 跨区域令牌访问直接返回 `403`。
* **观测与日志零泄漏**：
  * 后端双区域各自独立接入本区开源 GlitchTip（Sentry SDK `beforeSend` 强脱敏），`CN-Region` 严禁向境外上报异常或遥测数据；
  * 任何日志与异常对象严禁包含原帖/评论正文、API Key、第三方 Cookie 或明文 `user_id`。

---

## 9. 全 TypeScript 统一后端收敛与迁移路线

当前仓库处于混合态：`backend-bff/` 存在既有 TypeScript 实现及近期实验性 `backend-bff/python/` 迁移目录，`backend-orchestrator/` 为 Python FastAPI 服务。按已确认的全 TypeScript 统一后端定案，按以下有序阶段平滑收敛，全程保持回归门禁全绿：

### 阶段一：止损清理与语音基座 / 数据层收口（当前优先）
* 废弃并归档 `docs/superpowers/plans/2026-11-25-python-bff-migration.md`，清理未切流的 `backend-bff/python/` 过渡代码与相关冗余配置，恢复 TypeScript 为 `backend-bff` 唯一运行时；
* 修复后端代码评审中识别的 P0/P1 安全与一致性缺陷（生产 Fail-Closed、私有音频不再明文写入工作区、配额耗尽终态防续传重入、账本周期刷新、暖缓存 `start_unit_id` 裁剪、公共音频缓存键绑定真实厂商与音色）；
* 在流式调度中落地**滑动窗口按需预取（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）**、连接断开 `AbortSignal` 即时中止与跳段禁回填前段约束，彻底消除暂停或弃听导致的整篇误扣费；
* 在 TypeScript 侧落盘**统一语音模型基座（L3）**、**统一双域数据与缓存层接口（L4）**与**服务端硬编码 `caller_source` 对象标签体系（L1）**，将 `/v2/streams/orchestrate`、`/v2/ops/tts/synthesize-script`、音色试听与推荐预热全部收口至唯一底层管线；
* 在研发测试台架前端补齐**正式客户端实流播放验证模式**与**指定段号起播/切段互斥暂停**。

### 阶段二：文本编排与模型基座平移至 TypeScript
* 将 `backend-orchestrator` 中的采编规则清洗、评论重排算子、在线安全门禁（`OnlineStreamingSanityGuard`）、多厂商文本模型协议适配、提示词版本库与语种检测（替换为 Node.js 侧成熟语种检测库，经既有语种评测集对比达标后切换）按模块平移至 TypeScript 统一工程；
* 通过 TypeScript 类型隔离与静态红线门禁（`scripts/lint-redlines.mjs`）强制保障文本模型基座模块严禁引用 `user_id`，以编译期与静态门禁替代原有的跨进程语言边界；
* 接入同一套 L4 双域缓存层（落地 `PUBLIC` 公共文本缓存与 `PRIVATE` 加密独享文本缓存）与统一 `caller_source` 计量账单；
* 完成全量单元、集成、反假绿覆盖率与黑盒主线验收后，下线独立 Python `backend-orchestrator` 进程与容器，消除跨进程凭证同步与双套运行时维护成本。

### 阶段三：跨端契约与商业化规格协同升级
* 同步修订 `docs/sdd.md`（更新后端统一 TypeScript 技术栈、`PRIVATE` 加密独享缓存生命周期条款、滑动窗口预取与暂停断流约定及统一额度池状态机）与 `docs/prd.md`（明确统一额度池展示与消耗说明）；
* 按变更审批规程升级 `contracts/` 中的跨端 OpenAPI 与 JSON Schema（纳入统一额度池余量字段、SSE 窗口收束事件与续拉参数、同步样帖鉴权契约），并联动更新 iOS 客户端（低水位线续拉与暂停超时断流）及管理后台展示。
