# Post&Comments Reader 高层系统架构设计（HLD）

| 项       | 内容                                                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档版本 | v1.0（2026-12-01，收敛自原 `07`、`00` 与 `sdd.md` 全局架构部分）                                                                         |
| 文档类型 | 全栈唯一高层设计（HLD）                                                                                                                        |
| 读者     | 负责人、参与开发的工程师与 AI 编码代理                                                                                                         |
| 权威上游 | [主 PRD](prd/prd.md) 及各端 PRD；技术选型决策 [docs/adr/](adr/)（索引见 [architecture-decisions.md](../.agents/rules/architecture-decisions.md)） |

## 管辖边界声明

- **主管收录范围（In-Scope）**：系统架构驱动因素与核心设计原则、中国大陆与海外双区域物理隔离合规拓扑、系统上下文与角色进程部署单元、单仓结构与依赖方向、服务端逻辑模块与数据所有权、端云跨端关键主链路与异常不变量、契约单一事实源体系、各层技术选型总表、配置即代码总览、全局自定义工程符号总表、演进结构触发条件与当前实现差距。
- **绝对排他范围（Out-of-Scope）**：
  - **产品绝对禁区**：不支持本地截图上传与光学字符识别（OCR）；不对第三方平台原帖与评论正文做脱敏替换或摘要删减，同语种路径严禁模型改写原文；正式客户端与管理端线上契约不开放自由文本提示词；不建设热榜或展示平台虚荣指标文案；不纳入针对第三方平台的反爬对抗或代理池轮换。
  - **下位归口领域（不在本文档重复编写）**：产品业务需求归口 [docs/prd/](prd/)；各端内部模块状态机、详细算法与源码映射分别归口 [lld/ios.md](lld/ios.md)、[lld/backend.md](lld/backend.md)、[lld/admin-console.md](lld/admin-console.md)、[lld/testbench.md](lld/testbench.md) 与 [lld/deployment.md](lld/deployment.md)；依赖版本号全量登记与库偏离台账归口 [governance/toolchain-and-resources.md](governance/toolchain-and-resources.md) 与 [governance/library-governance-registry.md](governance/library-governance-registry.md)；接口字段与枚举真值归口 `packages/contracts/`；待标定运行期参数与费率数值归口 `config/`。

---

## 1. 架构驱动因素与核心设计原则

### 1.1 关键驱动因素

| 编号 | 驱动因素                                                                                                                                                 | 来源                         | 类型     | 架构影响                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------- | --------------------------------------------------------------------- |
| R1   | 首段延迟 TTFA：同语种冷启动 P95 $\le 1.5\text{ s}$，跨语种 P95 $\le 2.8\text{ s}$（$0.5\text{ s}$ 内出等待音效），热缓存 P95 $\le 300\text{ ms}$ | PRD §10.1                   | 质量目标 | 主帖前置并发、逐句流式合成、SSE 通道（D-B）、双域缓存                 |
| R2   | 播放不断流可用性 $\ge 99.9\%$；卡顿率 $\le 0.1\%$；端侧维持 $10\text{ s}$ 预加载                                                                   | PRD §10.1–10.2             | 质量目标 | 版本化游标续传、TTS 主备对冲、端侧预加载窗口                          |
| R3   | 主线 TTS 首包超时后 $50\text{ ms}$ 内无感切换备用线路                                                                                                  | PRD §10.2                   | 质量目标 | 多供应商预热对冲与熔断网关（见 [lld/backend.md](lld/backend.md)）      |
| R4   | 初始 $100\text{ QPS}$，编排层可横向扩容至 $2000\text{ QPS}$                                                                                          | PRD §10.2                   | 容量目标 | 无状态 `bff`、会话外置 PostgreSQL/Redis、按触发条件拆分进程（§8）  |
| R5   | 国内区与海外区物理独立部署，无共享数据库与跨区内网互通；账户归属区（`home_region`）一次绑定                                                            | PRD §9.3                    | 硬约束   | 每区一套同构部署单元 + 双独立 iOS Bundle ID（§2）                    |
| R6   | 第三方站点凭证仅存于客户端主程序独占 Keychain，严禁出端                                                                                                  | PRD §9.1、`AGENTS.md` §2 | 硬约束   | 抓取与清洗在端侧完成，服务端无代抓能力                                |
| R7   | 同语种原文零篡改；外部模型仅接收一次性随机 `ephemeral_task_id`，不接触 `user_id`；海外走 ZDR                                                         | PRD §6.1、§9.1             | 硬约束   | 长度前缀指纹双端重算校验；编排/模型基座身份剥离红线                   |
| R8   | 私有音频按用户隔离加密、超期销毁；仅白名单公开帖可跨用户共享缓存                                                                                         | PRD §9.1                    | 硬约束   | `PUBLIC` / `PRIVATE` 双域对象存储与每用户 `DEK` 加密            |
| R9   | TLS 1.3 + SPKI 证书锁定；核心接口每会话区域绑定 HMAC v3 防篡改防重放；音频切片摘要校验                                                                   | PRD §9.2                    | 硬约束   | HMAC v3 中间件先于 zod 解析；iOS 传输层 SPKI 锁定                     |
| R10  | 国内出声前强制机审；输出音频嵌入合规隐式数字水印与显式披露元数据                                                                                         | PRD §9.3                    | 硬约束   | 流水线 `moderation` 在合成前；`audio_postproc` 在线单遍加水印     |
| R11  | 国内合规审计独立加密留存 $\ge 6$ 个月且业务侧不可读；海外 $24\text{ h}$ 内完成密码学擦除                                                             | PRD §9.3、§9.5             | 硬约束   | 独立加密审计库；注销毁 `DEK` 擦除与异步清理任务（D-D）              |
| R12  | 统一整数毫点额度池（`*_mc`）：每次计费调用事务核销、中途耗尽平滑交接离线、容错不加价                                                                   | PRD §11.2–11.3             | 产品行为 | 行锁幂等核销、`metering_checkpoint` 与 `quota_exhausted_handover` |
| R13  | 客户端后台 RAM $\le B_{\text{bg\_ram\_bytes}}$；本地音频缓存 $\le 100\text{ MB}$；无网/故障时离线兜底                                                | PRD §10.2–10.3             | 质量目标 | 退后台销毁非持久 WebKit、端侧 LRU 缓存与系统离线朗读/翻译             |
| R14  | 正式客户端与管理端契约仅允许封闭枚举与布尔开关，不开放自由文本提示词                                                                                     | `AGENTS.md` §2            | 硬约束   | 契约单一源校验；提示词调优严格限定在 `local` 测试台架               |
| R15  | 单仓、全栈 TypeScript + iOS Swift，由精简研发团队与 AI 代理协作维护                                                                                      | 工程现实                     | 运行条件 | 契约优先代码生成、单向依赖、自动化红线与测试守卫                      |

### 1.2 核心设计原则

| 原则                                                | 工程含义                                                                                                                         |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **契约优先（Contract-First）**                | 接口方法、路径、鉴权与 Schema 只在 `packages/contracts` 定义一次，由工具生成 OpenAPI、iOS 客户端与校验代码                     |
| **按角色分离进程**                            | 同一 `apps/server` 代码按角色启动 `bff`、`admin-api`、`testbench-runner`；正式 `bff` 物理零 `/v2/ops/*` 路由         |
| **身份剥离（Zero User Identity in AI Core）** | 编排、LLM 与 TTS 基座严禁出现 `userId` / `user_id`，仅透传匿名 `ephemeralTaskId`                                           |
| **公私双域物理隔离**                          | 缓存域取端云最严并集；私有产物按 `account_scope_hash` 分桶并以每用户独立 `DEK` 静态加密                                      |
| **跨端规范算法单一实现**                      | 清洗与 `uint32_be` 长度前缀摘要唯一归口 [packages/canonical-spec/SPEC.md](../packages/canonical-spec/SPEC.md)，双端共用黄金向量 |
| **生产默认闭环（Fail-Closed）**               | 生产环境缺失签名密钥、KMS 配置或误启调试开关时直接拒绝启动，绝不回退测试默认值                                                   |

---

## 2. 双区域物理隔离拓扑与部署单元

### 2.1 国内与海外双区合规矩阵

全端实行启动首屏强制登录门禁（含 iOS `Sign in with Apple` 与自助 `DELETE /v3/account/erasure`）；用户注册绑定不可变 `home_region`，网络层固定接入归属区网关（严禁按出口 IP 动态切区），鉴权样帖 `GET /v3/onboarding/samples` 零扣点直出。

| 维度                       | 中国大陆合规区（`CN-Region`）                                                                                                                           | 海外合规区（`Global-Region`）                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **客户端包体与域名** | 独立安装包 **`com.pcr.app.cn`**，固定绑定境内接入域名与存储；编译期物理剔除 Firebase 等境外依赖，仅启用系统原生 `MetricKit` 与模型/算法备案公示 | 独立安装包 **`com.pcr.app`**，固定绑定海外接入域名与存储；按区启用匿名化崩溃诊断 |
| **模型与语音供应商** | 仅接入完成境内深度合成与生成式 AI 备案的模型与语音服务商                                                                                                  | 强制采用企业级**零数据留存（ZDR，零日志且禁训练）**专线协议                              |
| **出声前机审与标识** | 进入 TTS 前强制串联独立内容合规机审网关；`AAC (.m4a)` 嵌入符合深度合成管理规定的隐式水印与显式标识                                                      | 执行法定违禁与极端危害拦截；嵌入区域合规隐式元数据与 AI 生成披露标识                     |
| **审计留存与擦除**   | 常规日志零正文；独立加密合规审计库仅 `compliance` 角色受控只读，依法留存 $\ge 6$ 个月                                                                 | 常规日志零正文；注销触发 `DEK` 销毁实现密码学擦除，$24\text{ h}$ 内完成级联清理      |

### 2.2 系统上下文与同构进程角色

```text
  ┌─────────────── 用户设备（iOS 18.0+ · com.pcr.app.cn / com.pcr.app）───────────────┐
  │ 主 App（SwiftUI / IngestKit / AudioEngine / SQLCipher）  第三方凭证仅留独占 Keychain │
  │ Share Extension（无主程序钥匙串权限，仅写公钥密封信封）    抓取、清洗、摘要端侧完成   │
  └──────────────────────────────────┬────────────────────────────────────────────────┘
                                     │ HTTPS（TLS 1.3 + SPKI Pinning）+ HMAC v3 + SSE
  ┌──────────────────────────────────▼────── 区域独立部署单元（CN / Global 各一套）────┐
  │ WAF + 负载均衡                                                                     │
  │ bff（纯净客户端网关） ────┬──────────────┬──────────────┬──────────────────────────┤
  │                           │              │              │                          │
  │                      PostgreSQL        Redis      对象存储（PUBLIC/PRIVATE + KMS）  区内 LLM/机审/TTS
  │                           │                                                        │
  │ admin-api（零信任网关后，admin_limited 列级禁读角色）                               │
  └────────────────────────────────────────────────────────────────────────────────────┘
  内部工具：管理后台 Web（apps/admin-web）-> admin-api；测试台架（apps/testbench）仅限 local / staging
  外部集成：Apple（Sign in with Apple、App Store Server Notifications -> bff）
```

| 进程角色             | 暴露接口前缀                                 | 允许部署环境               | 核心隔离边界                                                                                        |
| -------------------- | -------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------- |
| `bff`              | 客户端 `/v3/*`、Apple webhook、探针        | 全部环境                   | 物理零 `/v2/ops/*` 路由；仅持受限 `ProductionOrchestrationPort`；缺密钥拒绝启动                 |
| `admin-api`        | `/v3/admin/*`（兼容 `/admin/v1/*` 契约） | 全部环境（零信任网关后）   | 独占 `admin_limited` 列级禁读数据库角色；Passkey 重验 + 必填原因 + 只追加审计                     |
| `testbench-runner` | 测试台架 API                                 | 仅 `local` / `staging` | `APP_ENV=production` 启动阻断；库级导入 `./pipeline` + `PipelineHooks`；签发 `JWS` 门禁证明 |

---

## 3. 单仓结构、模块职责与数据所有权

### 3.1 单仓物理结构与单向依赖（DAG）

全仓采用 `pnpm workspaces + Turborepo`（TS 侧）与 `XcodeGen + SPM`（iOS 侧）。依赖严格单向无环：

```mermaid
flowchart BT
  tooling["packages/tooling"]
  contracts["packages/contracts"]
  spec["packages/canonical-spec"]
  cfg["packages/config-schema"]
  ui["packages/ui (@pcr/ui)"]
  server["apps/server"]
  admin["apps/admin-web"]
  tb["apps/testbench"]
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
  server -. "库级导入 ./pipeline" .-> tb
```

- `packages/*` 严禁依赖 `apps/*`；`apps/*` 间除 `testbench/runner` 库级导入 `apps/server` 导出子路径 `./pipeline` 外互不依赖；
- iOS 仅消费 `packages/contracts/generated/converged-v3.openapi.json`（由 `swift-openapi-generator` 生成客户端）与 `packages/canonical-spec/vectors/*.json`（双端黄金向量）。

### 3.2 服务端逻辑模块与数据所有权

| 逻辑模块（`apps/server/src/modules/`） | 职责                                                                       | 排他边界                                |
| ---------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------- |
| `client-gateway`                       | 客户端 `/v3/*` 鉴权、区域校验、HMAC v3 验签、请求解析                    | 不含业务编排决策                        |
| `stream-coordinator`                   | 流式会话 CAS 版本锁、滑动窗口续传、逐句合成调度、核销触发、SSE 输出        | 不含重排算法细节                        |
| `editorial`                            | 清洗校验、评论重排与导播选拔、声线分配                                     | 严禁改写原文、严禁接触 `userId`       |
| `llm-substrate` / `tts-substrate`    | 多供应商适配、熔断、TTS 对冲、入口清洗与摘要重算、单遍限幅水印编码         | 严禁接触 `userId`、不直接读写业务缓存 |
| `quota`                                | 厂商原始用量记录、毫点折算、行锁事务幂等核销、周期重置                     | 定价与费率系数来自 `config/`          |
| `config-release` / `runtime-flags`   | `Ed25519` 配置包与 `JWS` 证明验签灰度发布、限时应急开关                | 配置源码仅在 Git `config/` 维护       |
| `erasure`                              | 账号注销、会话吊销、`DEK` 销毁密码学擦除与异步级联清理                   | —                                      |
| `admin` / `ops-closure`              | 后台 RBAC 权限矩阵、支持码查账、批量补偿、缓存 `denylist` 与脱敏日志导出 | 不越权直接读写业务密文列                |

| 数据资产                             | 权威存储                                                       | 写入方                                      | 读取方                                                                 | 生命周期与一致性边界                                                                                   |
| ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 第三方站点凭证                       | iOS 主 App 独占 Keychain（`AfterFirstUnlockThisDeviceOnly`） | 主 App                                      | 主 App 内存态 WebKit                                                   | 登出、撤销或一键清理时销毁，永不出端                                                                   |
| 规范化文本与摘要                     | 客户端加密库；服务端加密暂存                                   | 客户端提交                                  | 编排流水线                                                             | 遵循 PRD §9.5 保留上限，常规日志零落盘                                                                |
| 账户、会话、订阅、`user_keys`      | PostgreSQL（敏感列 `*_enc` 加密）                            | `client-gateway` / Apple webhook          | `bff`、`admin-api`（`admin_limited` 禁读密文列与 `user_keys`） | 注销时立即销毁 `DEK` 与会话                                                                          |
| 流式会话（`stream_sessions`）      | PostgreSQL（键 `ephemeral_task_id`）                         | `stream-coordinator`                      | `stream-coordinator`                                                 | 元数据保留 90 天；支持无状态实例跨机续传                                                               |
| 额度账本与厂商用量                   | PostgreSQL（`quota_*`、`vendor_usage*`）                   | `quota`                                   | `bff`、管理端、对账                                                  | 查重/写用量/折算/行锁改余额在同一事务内原子完成                                                        |
| 防重放 Nonce、限流、SingleFlight     | Redis                                                          | `client-gateway` / `stream-coordinator` | 同左                                                                   | 短 TTL 可丢失状态，不影响账务正确性                                                                    |
| 公共 / 私有音频切片                  | 区域 S3 兼容对象存储                                           | `tts-substrate`                           | 客户端（签名 URL）                                                     | `PUBLIC` 受 TTL 与 `denylist` 约束；`PRIVATE` 按 $H_{\text{acct}}$ 分桶并由每用户 `DEK` 加密 |
| 共享配置（提示词、路由、费率、开关） | Git `config/`（CI 签名发布）                                 | 研发 PR 流程                                | `config-release`                                                     | 仅 `server` 包携带提示词，`client` 包零提示词                                                      |
| 后台审计 / 国内合规审计              | `admin_audit_logs`（只追加）/ 独立加密审计库                 | `audit` / 合规模块                        | `compliance` 等受控角色                                              | 后台审计 $\ge 1$ 年；国内合规审计 $\ge 6$ 个月                                                     |

---

## 4. 端云关键主链路、异常处理与异步边界

### 4.1 正常播放主链路

1. 客户端端侧抓取、按 `canonical-spec` 清洗并计算 `uint32_be` 长度前缀摘要 $H_i$，携带 Bearer、区域头与 HMAC v3 签名请求 `POST /v3/streams/orchestrate`。
2. `bff` 先校验原始请求体签名与防重放 Nonce，再做 Schema 解析并硬编码注入 `caller_source`。
3. `preflightStreamWindow` 校验 `controller_epoch` / `demand_revision` 单调 CAS 与余额 $Q_{\text{pool\_mc}}$（不足返回 `402`，版本过期返回 `409`）。
4. `planForStream` 并发推进主帖前置通道与后台评论重排导播，服务端重算摘要（不符以 `INTEGRITY_HASH_MISMATCH` 终止）并执行区域合规机审。
5. `streamWindow` 在滑动窗口上限（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）内逐句查缓存或调用对冲 TTS，单遍限幅水印编码 `AAC (.m4a)`，事务核销毫点（幂等键 `${ephemeralTaskId}:tts:${utteranceSeq}`）并推送 `utterance_ready` 与 `metering_checkpoint`。
6. 客户端校验 `text_sha256` 与 `audio_sha256` 双重摘要后混音播放；缓冲跌至 $W_{\text{low\_water\_sec}}$ 时带 `resume_cursor` 发起续拉。

### 4.2 核心异常与不变式

| 异常场景                                 | 处理策略                                                            | 守住的不变量                                 |
| ---------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------- |
| 主线 TTS 首包超 $T_{\text{hedge\_ms}}$ | 并发触发备用对冲线路；核销取实际与主线等价的较小值                  | 超时 $50\text{ ms}$ 内无感切换且容错不加价 |
| 弱网断开或并发过期请求                   | 客户端携游标重发签名请求；落后版本号直接返回 `409`                | 单会话单控制者；幂等键保证不重复扣点         |
| 摘要不符或机审拦截                       | 立即终止流并返回 `INTEGRITY_HASH_MISMATCH` 或合规拦截事件         | 绝不对篡改或违规文本发声                     |
| 播报中途额度归零                         | 持久化终态并下发 `quota_exhausted_handover`，客户端切本地离线续播 | 余额不为负；续传不重入云端合成               |
| 云端全线故障或设备无网                   | 端侧切本地预取库与离线朗读/Apple 离线翻译；缺语言包则提示跳过       | 不用错语种声线强读外文；拒绝客户端自报退费   |

### 4.3 异步与定时工作边界（D-D）

流式合成留在请求进程内处理；注销级联擦除、数据导出、保留期清理、每日计费对账、账期滚动与告警升级归口异步队列 **BullMQ**（随首个场景引入），所有任务须按业务键幂等并配置重试上限与死信告警。

---

## 5. 契约体系与跨端命名规范

```text
packages/contracts（单一版本 zod 4 + CLIENT / ADMIN / TESTBENCH 路由注册表）
  ├── 服务端：@hono/zod-openapi 注册并校验（HMAC 中间件先于解析执行）
  ├── Web 管理端/台架：直接 import，经 callRoute 推导强类型与运行时校验
  ├── OpenAPI 3.1（@asteasolutions/zod-to-openapi）──▶ iOS：swift-openapi-generator 生成客户端
  ├── JSON Schema（zod 4 导出）──▶ eval/ 黑盒评测与红线守卫
  └── packages/contracts/fixtures/（服务端进程内生成）──▶ 全栈共享语义样例
```

- **单一真值约束**：所有实体名、枚举值（`CacheDomain`、`CallerSource`、`ErrorCode`、`StreamEventUnionSchema` 等）唯一归口 `packages/contracts/src/`，本文档不抄写枚举清单；运行与门禁配置归口 `contracts/`（D-J）。
- **命名与量纲底线**：JSON 载荷与数据库列名统一 `snake_case`，TS 与 Swift 属性统一 `camelCase`；时间、容量、偏移、响度、毫点与货币微单位字段强制带显式后缀（`Ms`/`_ms`、`Sec`/`_sec`、`Min`/`_min`、`Hours`/`_hours`、`Bytes`/`_bytes`、`Lufs`/`_lufs`、`Dbtp`/`_dbtp`、`Mc`/`_mc`、`Micros`/`_micros`）；时间统一 UTC ISO 8601，语言代码统一 BCP 47，HTTP 错误遵循 RFC 9457 `application/problem+json`（按 `code` 分支）。
- **配置即代码（`config/`）**：提示词、Schema、站点规则、音色增益、路由、渠道单价、费率系数、白名单、开关与合规公示统一在 Git `config/` 维护，经预发门禁校验并签发 `JWS` 后以 `Ed25519` 签名发布；`client` 配置包严禁包含任何提示词。
- **环境分层**：`local`（本地 Docker 依赖与 Mock）、`cn-staging` / `intl-staging`（预发与测试台架门禁）、`cn-prod` / `intl-prod`（双区生产）。

---

## 6. 各层技术选型总览（对齐 ADR D-A 至 D-K）

详细决策依据与禁用依赖机器检查见 [docs/adr/](adr/) 与 [architecture-decisions.md](../.agents/rules/architecture-decisions.md)，全量依赖版本登记见 [governance/toolchain-and-resources.md](governance/toolchain-and-resources.md)。

| 技术层                       | 锁定选型                                                                                                                                                                                                                                                 | 关键取舍（不采用项）                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **服务端运行时与框架** | **Node.js 26 LTS**（D-E）+ **Hono 4**（D-A）+ `@hono/zod-openapi` + **zod 4**（D-H、D-K）                                                                                                                                           | 不引入 Fastify、Express、Koa、Nest                             |
| **端云流式通道与前缀** | **SSE** + 带游标签名续传（D-B）、路由前缀 **`/v3`**（D-F）                                                                                                                                                                                 | 不引入 WebSocket；禁止手写路径字面量                           |
| **数据与异步基础设施** | PostgreSQL（目标 18，D-E）+ Drizzle ORM + Redis 7 协议（Tair/Valkey）+ S3 兼容对象存储（OSS/R2/本地 SeaweedFS）+ 区域 KMS + **BullMQ**（D-D）                                                                                                      | Redis 不放账务权威数据；异步任务必须幂等                       |
| **两个 Web 后台前端**  | React 19 + Vite + **Ant Design 6**（`@pcr/ui` 封装含内置 `Form`/`Table`）+ **Tailwind CSS v4**（仅布局与可视化）+ TanStack Query/Router + `callRoute`（D-C，[ADR 0014](adr/0014-web-ui-antd.md)）                                     | 不引入 Refine、`react-hook-form`，不再新增 shadcn/Radix 原语 |
| **iOS 客户端**         | Swift 6 严格并发 + SwiftUI + iOS 18.0+ + XcodeGen + **`swift-openapi-generator`** + 官方 `URLSessionTransport`（SPKI 锁定）（D-I，[ADR 0011](adr/0011-ios-network-swift-openapi-generator.md)）+ `AVAudioEngine` + `SQLCipher` + StoreKit 2 | 生产代码不自写 `ClientTransport`，不新增手写 `*Wire`       |
| **质量与验证工具链**   | pnpm workspaces、Biome、SwiftLint/swift-format、`lint-redlines.mjs`、`verify-test-guardrails.mjs`（G1–G11）、`verify-docs-ssot.mjs`、Vitest / Testcontainers / Swift Testing / `eval/`                                                          | 测试分层与门禁规则唯一归口 [AGENTS.md §6](../AGENTS.md)        |

---

## 7. 全局自定义符号与外部参数总表

跨端待标定阈值与抽象工程符号定义如下（具体数值归口对应 `config/` 文件，严禁在设计文档或源码中早熟硬编码）：

| 符号                                                                                    | 物理 / 工程含义                                                       | 量纲与约束                                                                    | 权威归口                                                             |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| $H_{\text{unit}}$（$H_i$）                                                          | 单元确定性清洗后的 `uint32_be` 长度前缀 `SHA-256` 完整性指纹      | 256-bit 小写十六进制摘要                                                      | [packages/canonical-spec/SPEC.md](../packages/canonical-spec/SPEC.md) |
| $H_{\text{acct}}$                                                                     | 账号单向不可逆作用域隔离哈希（`account_scope_hash`）                | `SHA-256` 摘要，禁反推明文 `user_id`                                      | [lld/backend.md](lld/backend.md)                                      |
| $Q_{\text{pool\_mc}}, R_{\text{daily}}$                                               | 账户统一额度池整数毫点余额（`1` 点 `= 1000` 毫点）与单日 FUP 上限 | 非负整数毫点（`_mc`）/ 正整数次/日                                          | `config/quotas.yaml`                                               |
| $W_{\text{ahead\_sec}}, N_{\text{ahead\_max}}$                                        | 单轮 SSE 滑动窗口超前合成最大时长与最大句数上限                       | 正整数秒（`_sec`）/ 正整数句                                                | `config/runtime.yaml`                                              |
| $W_{\text{low\_water\_sec}}, T_{\text{pause\_abort\_sec}}$                            | 端侧续拉低水位时长与暂停主动断流超时阈值                              | 正整数秒（`_sec`），$W_{\text{low\_water\_sec}} < W_{\text{ahead\_sec}}$  | `config/runtime.yaml`                                              |
| $T_{\text{hedge\_ms}}, T_{\text{tts\_timeout\_ms}}, T_{\text{llm\_timeout\_ms}}$      | TTS 备用对冲提前量、语音与文本厂商单次调用超时上限                    | 正整数毫秒（`_ms`），$T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | `config/routing/`                                                  |
| $T_{\text{pub\_ttl\_hours}}, T_{\text{priv\_ttl\_hours}}$                             | `PUBLIC` 与 `PRIVATE` 对象缓存最长存活时长                        | 正整数小时（`_hours`）                                                      | `config/privacy.yaml`                                              |
| $G_{\text{voice\_db}}, L_{\text{target\_lufs}}, P_{\text{peak\_dbtp}}$                | 音色离线标定固定增益、目标综合响度与在线单遍真峰值上限                | `dB` / `_lufs` / `_dbtp`（默认 `-1 dBTP`）                            | `config/voices/`                                                   |
| $B_{\text{bg\_ram\_bytes}}, B_{\text{disk\_total\_bytes}}, B_{\text{db\_hwm\_bytes}}$ | 客户端后台常驻内存、总磁盘与加密库 LRU 高水位上限                     | 正整数字节（`_bytes`）                                                      | [lld/ios.md](lld/ios.md)                                              |

---

## 8. 演进触发条件、未验证假设与实现差距

### 8.1 结构性演进触发条件

| 结构变化                                                              | 触发条件                                                          | 影响范围                                                                   |
| --------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 编排与音频后处理拆分为独立进程（`orchestrator` / `audio-worker`） | `bff` 水平扩容仍无法满足 TTFA / SSE 并发或音频 CPU 干扰请求延迟 | 引入进程间投递（BullMQ / Redis Streams）；会话状态已在 PostgreSQL 无需迁移 |
| 退役 Swift 结构体生成器（`swift-emitter`）                          | iOS 完成全量生成客户端切换，仅剩枚举与路由常量                    | 契约包收敛为 OpenAPI 与 JSON Schema 两种导出                               |
| 测试台架路由前缀统一                                                  | 另行决定合并 `/api/*` 与 `/api/v1/*`                          | 仅影响内部测试台架，不影响 `/v3` 契约                                    |

### 8.2 待验证假设与关键未决项

| 编号 | 假设 / 未决项                                           | 验证或收敛方式                                                                                      | 不成立时的回退策略                    |
| ---- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------- |
| V1   | 阿里云 RDS 与 AWS RDS 均已提供 PostgreSQL 18            | 核查两区托管服务支持列表                                                                            | 取两区共同支持的最高大版本            |
| V2   | 国内 Tair 与海外 Valkey 完整兼容 BullMQ 命令            | 在两区实例跑 BullMQ 最小验证套件                                                                    | 改用 Redis 社区兼容实例或数据库任务表 |
| V3   | Node 26 直接运行 TS 兼容全量门禁                        | 已在 Node 26.13.1 实测通过（原生类型擦除，移除旧实验标志）                                          | —                                     |
| V4   | SeaweedFS 满足对象存储全量预签名测试                    | 运行对象存储集成测试                                                                                | 本地替身换用其他 S3 兼容服务          |
| V5   | 单进程 `bff` 水平扩容满足 $100 \to 2000\text{ QPS}$ | 执行含 SSE 长连接与行锁争用的压测                                                                   | 提前触发 §8.1 进程拆分               |
| V6   | 双人复核数据库层约束与海外区生成安全审计落点            | 合规评审拍板后沉淀至 [lld/backend.md](lld/backend.md) 与 [lld/admin-console.md](lld/admin-console.md) | 现阶段保持应用层矩阵与脱敏审计        |

### 8.3 目标设计与当前实现的主要差距（截至 2026-12-02）

详细逐项整改台账与批次归口 [governance/library-governance-registry.md](governance/library-governance-registry.md)：

- 基础版本基线：Node 26 LTS 已落地切换；PostgreSQL 18、SeaweedFS 尚未切换（现为 PostgreSQL 16、MinIO）；
- 服务端：`@hono/zod-openapi` 逐域迁移进行中；BullMQ 定时与异步任务、OpenTelemetry 指标、`R_daily` 接入编排路由与文本阶段 `settleCall` 核销待补齐；
- Web 后台：`@pcr/ui` 与双前端 `antd@6` 底座、根包装、`ErrorBoundary` 及 `jsdom` 测试已落地；`admin-web` 真实接口联调、`callRoute`、TanStack Query/Router 接入与 `@tanstack/react-table` 退场待推进；
- iOS：SSE 流式解析迁入生成客户端与真机每晚真实后端冒烟待推进。
