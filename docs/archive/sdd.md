# Post&Comments Reader - 系统设计文档 (SDD v3.0)

---

## 1. 文档边界、版本履历与符号规范

### 1.1 管辖边界声明 (Scope & Responsibility)
* **主管收录范围 (In-Scope)**：本系统端云协同总体分层架构、中国大陆与海外双区域物理隔离合规拓扑、客户端双独立安装包（双 Bundle ID）与安全采集无锁投递架构、端云流式通信契约与防篡改协议结构、AI 安全编排与多语种重排算子工程接口、抗间接提示词注入与在线确定性安全门禁、语音合成网关（PAL）声学处理与公私双域加密缓存隔离机制、客户端存储内存治理架构、统一额度池计量防套利状态机、多级对冲容错与全链路可观测性指标。
* **绝对排他范围 (Out-of-Scope)**：
  * 本系统**不支持**本地手机截图上传与光学字符识别（OCR）链路，不设任何截图解析模块与截图缓存目录（严格对齐《产品需求文档 PRD》排他边界）。
  * 本系统**不对**第三方平台已发布原帖及评论正文中的个人敏感信息执行内容脱敏或掩码替换；系统隐私安全架构聚焦于**保护本 App 用户自身的第三方登录凭证、真实身份标识、收听偏好及私有域抓取内容**。
  * 本系统架构**不纳入**针对第三方内容平台的反爬对抗、代理池轮换或账号风控解封机制。
  * 下位专项工程细节不在本文档越界定义：后端统一工程内部分层与纯模型基座（归口 `docs/backend_system_design.md`）；管理后台权限与配置发布机制（归口 `admin-console/docs/admin_sdd.md`）；容器编排与发布清单（归口 `docs/deployment_and_docker_spec.md`）；大模型提示词模板、重排超参数实验标定及离线基准评测集（归口 `config/` 与 `evals/` 及《AI 采编策略与评测规范》）；后端物理表结构 DDL 与索引调优（归口《后端数据库物理设计规范》）；客户端像素级界面布局与动效曲线（归口 `docs/ios_ui_freeze.md`）；订阅档位商业定价与配额精算数值（归口《商业化精算与配额配置表》）。

### 1.2 文档元数据与版本履历
* **文档名称**：Post&Comments Reader 系统设计文档 (System Design Document, SDD)
* **版本号**：v3.0.0
* **权威需求基线**：《Post&Comments Reader 产品需求文档 (`docs/prd/prd.md` / `docs/prd.md`)》
* **目标客户端技术栈与双安装包隔离基线**：
  * **iOS 18.0+**：`Swift 6` / `SwiftUI` / `WebKit`（内存态 `WKWebsiteDataStore.nonPersistent()`）/ `AVAudioEngine` / `TranslationSession`（系统原生离线翻译）/ `GRDB + SQLCipher` / `Keychain Services`
  * **中国大陆与国际双独立 Bundle ID 构建目标**：
    * 中国大陆专版（`com.pcr.app.cn`）：固定绑定 `CN-Region` 境内网关域名，编译期物理剔除 Firebase Crashlytics 等境外依赖，仅启用系统原生 `MetricKit` 并内置模型与算法备案公示入口。
    * 国际版（`com.pcr.app`）：固定绑定 `Global-Region` 海外网关域名，按区启用匿名化崩溃诊断。
  * **Android（后续规划）**：`Kotlin` / `WebView` / `AAudio & AudioTrack` / `SQLCipher` / `Android Keystore`
* **后端与基础设施技术栈**：
  * **统一后端工程**：全 TypeScript（`Node.js LTS` + `Hono` + `Zod` + `Drizzle ORM`），将正式客户端网关（`bff`）与安全编排校验引擎收敛至单一 TypeScript 工程按角色进程分离部署（彻底废弃实验性 `backend-bff/python/` 迁移分支，并将既有 Python `backend-orchestrator` 平滑平移合并）。
  * **持久化、缓存与密钥底座**：`PostgreSQL`（关系型账户、统一额度池账本与治理存储）+ `Redis`（会话状态、频控、防重放与并发请求合并锁）+ 兼容 S3 协议区域对象存储（国内阿里云 OSS / 海外 Cloudflare R2 或 AWS S3）+ 区域 KMS 托管每用户独立数据加密密钥（`DEK`）。
  * **分区域供应商适配层（Regional PAL & Storage）**：按中国大陆合规区与海外合规区物理隔离部署，分别绑定境内合规备案模型/语音/机审/对象存储与海外企业级零数据留存（ZDR）模型/语音/区域对象存储。

| 版本号 | 发布日期 | 变更类型 | 核心架构变更说明 |
| :--- | :--- | :--- | :--- |
| **v1.0.0** | 2026-11-01 | 初始基线 | 确立客户端采集、BFF 网关、AI 编排与云端语音合成基础分层架构。 |
| **v2.0.0** | 2026-11-10 | 架构扩展 | 引入视频音轨混音管线与基础对象存储音频缓存。 |
| **v2.3.0** | 2026-11-20 | 协议迭代 | 引入同语种与跨语种响应结构、结构化偏好映射及离线响度归一化。 |
| **v2.4.0** | 2026-11-20 | 安全与流式重构 | 移除云端正文 PII 脱敏算子与端侧截图缓存；补齐外链防 SSRF、硬件安全区凭证托管、SQLite 全库加密与锁屏隐私脱敏架构；确立同语种网关旁路直连合成、端侧 `SHA-256` 指纹验签、公私双域缓存隔离与流式防套利计量状态机。 |
| **v2.5.0** | 2026-11-20 | 架构评审闭环修订 | 引入主帖首包前置并发通道保障 `TTFA P95 <= 1500 ms`；外语视频改由端侧本地识别提取 `VIDEO_TRANSCRIPT` 上行；补齐 SSE 断点续传与纯图/视频事件；落地会话级冲突图着色声线分配；采用公钥单向密封信封隔离主程序钥匙串组；补齐防重绑 SSRF IP 绑定与字素簇香农熵信息密度公式。 |
| **v2.6.0** | 2026-11-20 | 同步 PRD v2.5 修订 | 确立按账户注册归属区（`home_region`）固定绑定区域网关路由机制；BFF 放行全档位使用 `BRIEF / STANDARD` 密度控制（仅 `DEEP` 校验 `Pro` 权限）；新增 SSE `quota_exhausted_handover` 信令支撑中途配额归零切换本机离线语音读完剩余单元；补齐无网预取直读与外语离线兜底机制。 |
| **v2.7.0** | 2026-11-20 | 同步 PRD v2.6 强制登录重构 | 全端前置强制登录门禁与样帖鉴权收敛（`GET /v2/onboarding/samples` 纳入强制 `Bearer` 与 `home_region` 校验，试听零扣减）；Share Extension 未登录态阻断外链抓取与信封入队，待完整登录后由主程序校验入队。 |
| **v2.8.0** | 2026-11-25 | 全栈错误归类与双区域可观测性定案 | 建立客户端统一故障分类层、定长本机脱敏诊断环形缓存与帮助中心自检页；确立双区域独立部署开源 GlitchTip 及 `beforeSend` 强脱敏上报规范。 |
| **v2.9.0** | 2026-11-26 | **全栈架构融合收敛基线** | **1. 客户端基线与双包隔离**：最低部署系统升级至 `iOS 18.0+`（接入原生 `TranslationSession` 离线翻译与内存态 `WKWebsiteDataStore.nonPersistent()`），构建目标拆分为中国大陆专版（`com.pcr.app.cn`，编译期零 Firebase）与国际版（`com.pcr.app`）。<br>**2. 后端全 TypeScript 与云原生存储收敛**：收敛至统一 TypeScript（`Node.js + Hono + Zod`）+ `PostgreSQL + Redis + 区域对象存储 + 每用户 DEK` 密码学擦除架构；正式 `bff` 物理剥离 `/v2/ops/*`。<br>**3. 长度前缀完整性指纹**：单元原文哈希升级为 `uint32_be` 字节长度前缀 `SHA-256`，消除拼接边界碰撞。<br>**4. 统一额度池与跨账号公共缓存语音扣点**：用户侧收敛至整数毫点统一额度池（`*_mc`），跨账号命中 `PUBLIC` 公共缓存免扣文本/翻译点数、按档位语音费率扣减语音毫点（底层厂商成本记 `0`，受 `charge_shared_cache_hit` 控制），本人复听与样帖保持零扣点。 |
| **v3.0.0** | 2026-11-27 | **客户端 v3 契约与统一网关强对齐** | 面向 iOS 正式客户端接口统一升级为 `/v3/*`（由 `packages/contracts/src/routes.ts` 集中生成 `ConvergedApiRoute` 与 OpenAPI）；账号注销升级为签名校验的 `DELETE /v3/account/erasure`；请求防篡改签名收敛至每会话区域绑定 HMAC v3（`UPPER(METHOD)\nPATH\nREGION\nTIMESTAMP_SEC\nNONCE\n` + 原始体 UTF-8 字节）；账号摘要与导播偏好线端字段分别收敛为 `remaining_mc` / `granted_mc` 与 `playback_style`，并将会话 TTL、验证码 TTL/重试阈值及哈希盐参数化外置。 |

### 1.3 自定义符号与外部依赖参数说明
本文档引用的跨规范参数、待实验标定超参数及自定义工程符号统一定义如下，正文中严禁将未标定参数早熟固化为硬编码常量：

| 符号 | 物理/工程含义 | 量纲与数学约束 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $H_{\text{unit}}$（或 $H_i$） | 第 $i$ 个文本单元经确定性清洗后的长度前缀加密完整性指纹 | 256-bit 小写十六进制摘要，$H_i = \text{SHA-256}(\text{lp}(\text{unit\_id}_i) \parallel \text{lp}(\text{author\_id}_i) \parallel \text{lp}(\text{clean\_text}_i))$，其中 $\text{lp}(s) = \text{uint32\_be}(\text{byteLen}(\text{UTF-8}(s))) \parallel \text{UTF-8}(s)$ | 本文档 / `packages/canonical-spec/SPEC.md` |
| $H_{\text{acct}}$ | 账号单向不可逆作用域隔离哈希（`account_scope_hash`） | `SHA-256` 十六进制摘要，严禁由其反推明文 `user_id` | `docs/backend_system_design.md` |
| $[N_{\min}, N_{\max}]$ | 标准全景模式下单帖入选播报的评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$（参考初值 $[8, 12]$） | 《AI 采编策略与评测规范》 |
| $N_{\text{brief}}, N_{\text{deep}}$ | 精简速听模式、深度穷尽模式下单帖入选评论条数上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 《AI 采编策略与评测规范》 |
| $N_{\text{pre}}$ | 主 App 前台亮屏期间向后预取的同平台帖子篇数 | 正整数（参考初值 $2\text{--}3$ 篇） | 《客户端采集与缓存架构规范》 |
| $C_{\text{batch}}$ | 单帖亮屏预取拉取的评论条数上限 | 正整数（参考初值 $60\text{--}80$ 条） | 《客户端采集与缓存架构规范》 |
| $c_{\text{dom}}, \tau_{\text{lineage}}$ | 端侧还原楼中楼回复关系的实测结构置信度与准入阈值 | 无量纲实数，$c_{\text{dom}} \in [0, 1]$，$\tau_{\text{lineage}} \in (0, 1]$ | 《客户端采集与缓存架构规范》 |
| $N_{\text{redir}}, B_{\text{max\_bytes}}$ | 外链抓取允许的最大 HTTP 重定向跳数与单次响应体字节上限 | 正整数跳数 / 正整数字节（`_bytes`） | 《安全工程与运维规范》 |
| $S_i$ | 第 $i$ 条候选评论的确定性重排综合优先级得分 | 无量纲有界实数 | 《AI 采编策略与评测规范》 |
| $U_i, D_i, V_i, T_i$ | 第 $i$ 条评论的归一化热度分、信息密度分、观点异质度增益与有界时间衰减项 | 无量纲实数，$U_i, D_i, V_i \in [0, 1]$，$T_i \in [0, 1)$ | 《AI 采编策略与评测规范》 |
| $w_u, w_d, w_s, w_t$ | 评论重排算子中点赞热度、信息密度、观点异质度与时间衰减的权重系数 | 非负实数，$w_u + w_d + w_s > 0$ | 《AI 采编策略与评测规范》 |
| $L_{\text{sat}}$ | 信息密度算子中有效字素簇长度的饱和折算基准 | 正整数（字素簇个数，$L_{\text{sat}} > 0$） | 《AI 采编策略与评测规范》 |
| $N_{g,i}$ | 第 $i$ 条清洗文本 `clean_text` 包含的可见有效 Unicode 字素簇总数 | 非负整数（剔除空白符后计数） | 本文档 |
| $\theta_{\text{brief}}, \theta_{\text{junk}}$ | 精简速听最低信息密度准入阈值与低信息量灌水过滤阈值 | 无量纲实数，$0 < \theta_{\text{junk}} < \theta_{\text{brief}} < 1$ | 《AI 采编策略与评测规范》 |
| $\beta_{\text{op}}, \beta_{\text{warn}}$ | 楼主亲自回应置顶偏置加分项与避坑反转意图加权乘子 | 正实数，$\beta_{\text{op}} > 1$，$\beta_{\text{warn}} > 1$ | 《AI 采编策略与评测规范》 |
| $b_i, \gamma_i$ | 第 $i$ 条评论生效的楼主置顶偏置项与避坑意图加权系数 | 离散二值实数，$b_i \in \{0, \beta_{\text{op}}\}$，$\gamma_i \in \{1.0, \beta_{\text{warn}}\}$ | 《AI 采编策略与评测规范》 |
| $T_{\text{half\_hours}}$ | 评论相对主帖发布时间的有界时间衰减半衰期 | 正实数小时（`_hours`，$T_{\text{half\_hours}} > 0$） | 《AI 采编策略与评测规范》 |
| $K_{\text{voice}}$ | 单帖会话除主持人与楼主专享槽位外的网友可用多角色声线槽位数 | 正整数，约束 $K_{\text{voice}} \ge 4$（保障相邻与主客反驳零撞音） | 本文档 |
| $\eta_{\text{pub}}$ | 公开免登缓存域（Public Domain）云端音频切片命中率目标 | 百分比，$\eta_{\text{pub}} \in (0, 100\%)$（参考初值 $\ge 50\%$） | 本文档 |
| $W_{\text{ahead\_sec}}, N_{\text{ahead\_max}}$ | 单轮 SSE 滑动窗口允许超前合成的最大累计音频时长与最大句数上限 | 正整数秒（`_sec`）/ 正整数句 | `config/runtime.yaml` |
| $W_{\text{low\_water\_sec}}, T_{\text{pause\_abort\_sec}}$ | 客户端触发续拉下一窗口的缓冲低水位时长与暂停主动断流超时阈值 | 正整数秒（`_sec`），$0 < W_{\text{low\_water\_sec}} < W_{\text{ahead\_sec}}$ | `config/runtime.yaml` |
| $T_{\text{tts\_timeout\_ms}}$ | 主线高保真 TTS 首包响应超时阈值 | 正整数毫秒（`_ms`，参考初值 $1000\text{ ms}$） | `config/routing/` |
| $T_{\text{hedge\_ms}}$ | 主线 TTS 未返回首字节时并发触发备用线路对冲请求的提前量阈值 | 正整数毫秒（`_ms`），约束 $0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | `config/routing/` |
| $G_{\text{voice\_db}}, L_{\text{target\_lufs}}, P_{\text{peak\_dbtp}}$ | 音色离线标定固定增益、整篇验收目标响度与在线单遍真峰值硬上限 | 分贝（`dB`）/ 响度（`_lufs`）/ 真峰值（`_dbtp`） | `config/voices/` |
| $T_{\text{utt\_max\_sec}}, T_{\text{sil\_max\_ms}}$ | 抗声学注入单语句最大允许合成音频时长与单段连续静音硬上限 | 正整数秒（`_sec`）/ 正整数毫秒（`_ms`） | 《安全工程与运维规范》 |
| $T_{\text{pub\_ttl\_hours}}, T_{\text{priv\_ttl\_hours}}$ | 公共共享域与私有加密独享域缓存在云端区域对象存储中的最长存活时间 | 正整数小时（`_hours`） | `config/privacy.yaml` |
| $T_{\text{prev\_guard\_sec}}$ | 耳机三击切换“上一章节”与“章节内倒退 15 秒”的已播时长分界阈值 | 正整数秒（`_sec`，参考初值 $3\text{ s}$） | 《UI/UX 交互设计规范》 |
| $B_{\text{bg\_ram\_bytes}}$ | 音频后台播放期间客户端进程常驻运行内存上限 | 正整数字节（`_bytes`，参考初值 $\le 80\text{ MB}$） | 《客户端性能与稳定性规范》 |
| $B_{\text{disk\_total\_bytes}}, B_{\text{db\_hwm\_bytes}}$ | 客户端本地全量持久化磁盘空间硬上限与加密数据库触发 LRU 裁剪高水位 | 正整数字节（`_bytes`），约束 $100\text{ MB} + B_{\text{db\_hwm\_bytes}} < B_{\text{disk\_total\_bytes}}$ | 《客户端性能与稳定性规范》 |
| $Q_{\text{pool\_mc}}$ | 账户统一额度池当前可用整数毫点余额（`1` 点 `= 1000` 毫点） | 非负整数毫点（`_mc`） | `config/quotas.yaml` / 《商业化精算与配额配置表》 |
| $R_{\text{daily}}$ | 单账号单日大模型采编与重生成公平使用调用上限（FUP） | 正整数次/自然日 | `config/quotas.yaml` / 《风控与反滥用策略规范》 |

---

## 2. 系统总体架构与分区域合规拓扑

### 2.1 国内与海外双区域物理隔离部署架构
为消除不同司法辖区在数据跨境、出声前内容审查及日志留存周期上的法规冲突，系统在基础设施层实施**无共享数据库、无跨区内部网络互通**的双区域独立部署（`CN-Region` 中国大陆合规区与 `Global-Region` 海外合规区）。
* **全端前置强制登录门禁与鉴权样帖直出**：全平台客户端（明确包含 **iOS 端**与 Android 端）实行启动首屏强制认证门禁，严禁未登录状态进入主界面或访问样帖。用户完成注册或登录后方可调用预置样帖清单端点（`GET /v3/onboarding/samples`，BFF 强制校验 `Authorization: Bearer` 登录令牌与 `home_region` 签名），获取只读静态样帖并在端侧核验完整摘要后播放（不经过实时编排且不扣减用户统一额度池毫点）；同时登录首屏显式声明服务依赖账户级云端实时生成配额账本与加密同步，iOS 端强制集成一键 `Sign in with Apple`，并在设置内绑定自助账号注销擦除接口（`DELETE /v3/account/erasure`）。
* **账户归属区（`home_region`）固定路由契约**：用户在首次注册（或按区域发行包体激活）时生成不可变归属区声明 `home_region`，客户端网络层始终按令牌中的 `home_region` 绑定对应区域接入域名（BFF 网关强校验区域颁发者签名，拒绝跨区令牌），严禁按当次实时出口 IP 动态切换区域网关，防止跨国差旅漫游期间发生账户与订阅状态失联：

| 架构维度 | 中国大陆合规区 (`CN-Region`) | 海外合规区 (`Global-Region`) |
| :--- | :--- | :--- |
| **客户端安装包与接入域名** | 独立安装包 **`com.pcr.app.cn`**，固定绑定中国大陆境内独立接入域名与边缘节点，全量存储（PostgreSQL、Redis、区域对象存储）部署于中国境内可用区；编译期物理剔除 Firebase 等境外依赖，仅启用系统原生 `MetricKit` 与模型/算法备案公示。 | 独立安装包 **`com.pcr.app`**，固定绑定海外合规区独立接入域名与边缘节点，存储严格驻留于对应海外合规区域；按区启用匿名化崩溃诊断。 |
| **大模型与 TTS 适配器** | 仅接入完成境内深度合成与生成式 AI 备案的模型及语音服务商接口。 | 强制走企业级**零数据留存（ZDR，零日志留存且严禁用于模型训练）**商业专线协议接口。 |
| **出声前内容合规机审** | 在编排/译制输出后、进入 TTS 合成前**强制串联独立内容合规机审网关**，拦截违法违规文本（含海外源帖跨语种译入内容）。 | 执行当地法定违禁内容及极端安全危害拦截策略。 |
| **深度合成标识与水印** | 音频切片封装（`AAC .m4a`）嵌入符合《互联网信息服务深度合成管理规定》的隐式数字水印，下行契约置位显式合成提示标志。 | 音频切片嵌入区域合规隐式元数据标识，下行契约置位 AI 生成内容披露元数据供客户端界面展示。 |
| **日志隔离留存与密码学擦除** | 常规应用日志零正文落盘；独立部署**加密合规审计库**（独立 KMS 密钥隔离，常规研发与运营权限不可读，管理端仅限 `compliance` 专属角色受控审阅），依法留存可追溯审计记录不少于 `6 个月`。 | 常规应用日志零正文落盘；内置异步密码学擦除编排器，收到用户删除请求后销毁该用户在 `user_keys` 的独立 `DEK` 并在 `24 小时` 内级联清除私有对象、假名化账本关联键并下发端侧销毁密钥指令。 |

### 2.2 端云协同分层架构图

```text
+----------------------------------------------------------------------------------------------------------+
|                                   客户端层 (iOS 18.0+ · com.pcr.app.cn / com.pcr.app)                     |
|  +------------------------------+  +----------------------------------+  +----------------------------+  |
|  | Share Extension (<=15MB,2.5s)|  | Main App 采集与硬件安全存储层     |  | 流式核验与多轨混音播放引擎  |  |
|  | - 外链 SSRF IP 绑定/体积限流 |  | - 独占钥匙串组托管凭证与私钥     |  | - 长度前缀 SHA-256 硬核验   |  |
|  | - 公开源原生直抓 (零登录凭证) |  | - 前台按需非持久 WebKit 预抓引擎 |  | - 视频 Chapter 0 VAD/端侧ASR|  |
|  | - 公钥单向封装原子信封投递   |  | - 确定性清洗 + SQLCipher 加密库  |  | - TranslationSession/混音器 |  |
|  +--------------┬---------------+  +----------------┬-----------------+  +-------------▲--------------+  |
|                 └─────────────────►(App Groups Inbox)┘                                 │                 |
+-----------------------------------------------------│----------------------------------│-----------------+
                                                      │ HTTPS (TLS 1.3 + SPKI Pinning)   │ SSE 滑动窗口流 +
                                                      ▼ + HMAC 防重放 + 版本化续传游标   │ 完整性签名音频切片
+----------------------------------------------------------------------------------------│-----------------+
|                      区域独立统一 TypeScript 服务端 (Node.js + Hono + Zod · 正式 bff 角色)                |
|  - 设备证明与 HMAC 防重放鉴权       - 物理移除 /v2/ops/* 路由，硬编码注入 caller_source   │                 |
|  - PostgreSQL + Redis 统一毫点账本  - 滑动窗口版本锁 (controller_epoch / demand_revision) │                 |
|  - 身份解耦器 (进入编排/模型模块前剥离真实 user_id -> 仅传递一次性匿名 ephemeral_task_id) │                 |
|                                                     │ 进程内模块强类型边界调用          │                 |
|                                                     ▼                                  │                 |
|  +----------------------------------------------------------------------------------+  │                 |
|  | AI 安全编排与在线确定性门禁模块 (模块级零 user_id 静态红线守卫)                    |  │                 |
|  | [前置并发通道] 主帖 POST_BODY 经合规门禁先行送 TTS 出声 (解除评论编排串行阻塞)     |  │                 |
|  | [后台并发编排] 128-bit 随机边界封装 + 多语种有界重排 (PriorityScore) + 语种路由    |  │                 |
|  +----------------------------------------┬-----------------------------------------+  │                 |
|                     ┌─────────────────────┴─────────────────────┐                      │                 |
|                     ▼ (need_translation == false)               ▼ (need_translation == true)             |
|  +----------------------------------------+  +--------------------------------------+  │                 |
|  | 同语种免译路径                         |  | 跨语种译制与视频端侧转写译制路径      |  │                 |
|  | - LLM 仅输出 unit_id 序列与受限串场词  |  | - LLM 仅输出入选 unit_id 序列        |  │                 |
|  |   (Schema 物理禁止生成任何评论正文)    |  | - 独立低温度 VerbatimTranslator 精译 |  │                 |
|  | - 旁路绑定器按 ID 直读原始 clean_text  |  | - 独立模型逐条回检极性/实体/谐音引流 |  │                 |
|  +--------------------┬-------------------+  +------------------┬-------------------+  │                 |
|                       └───────────────────┬─────────────────────┘                      │                 |
|                                           ▼                                            │                 |
|  +----------------------------------------------------------------------------------+  │                 |
|  | 在线确定性门禁：血缘强断言 -> 串场词实体溯源 -> 区域合规机审 -> SSML 清洗与摘要重算|  │                 |
|  +----------------------------------------┬-----------------------------------------+  │                 |
|                                           ▼                                            │                 |
|  +----------------------------------------------------------------------------------+  │                 |
|  | PAL 语音合成网关与双域加密对象存储 (区域 KMS + 每用户 DEK)                         |  │                 |
|  | - 冲突图着色声线分配 (主持人/OP 专享槽 + K_voice 网友池，同人同音且相邻零撞音)     |  │                 |
|  | - PUBLIC 明文共享域 vs PRIVATE 账号隔离每用户 DEK AES-256-GCM 加密持久化域         |  │                 |
|  | - 离线音色增益 G_voice_db + 在线单遍 -1 dBTP 限幅 + 双区水印 + AAC (.m4a) 输出 ────┘                 |
|  +----------------------------------------------------------------------------------+                    |
+----------------------------------------------------------------------------------------------------------+
```

---

## 3. 端侧采集、硬件凭证隔离与无锁协同设计

### 3.1 外链入口防内网探测（SSRF）与响应限流机制
客户端仅接收来自操作系统原生分享面板（Share Sheet）或用户显式触发的系统粘贴控件输入（严禁后台静默轮询系统剪贴板）。任何外部链接在发起网络请求及每次触发 HTTP 重定向回调时，均须通过统一网络拦截器校验：
1. **协议与端口白名单**：仅放行标准 `https://`（及明确登记的公开源 `http://`）的默认标准端口。
2. **DNS 解析后目标地址阻断与端点 IP 绑定（防 DNS 重绑定）**：在底层 Socket 建立连接前校验解析所得全部 IP 地址，强制阻断本地环回地址（`127.0.0.0/8`, `::1`）、RFC 1918 私网地址段（`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`）、链路本地及云主机元数据地址（`169.254.0.0/16`, `fe80::/10`）。校验通过后，底层传输器（如 iOS `NWConnection` 自定义传输协议）**必须直接将该已验证公网 IP 绑定为当次 TCP 建连端点**（同时保留原始主机名用于 TLS `SNI` 与服务端证书主机名核验），彻底消除校验与实际建连之间的二次解析时间差（TOCTOU DNS Rebinding）。
3. **重定向与体积熔断**：最大重定向跳数严格限制在 $\le N_{\text{redir}}$ 跳（每次重定向跳均重新执行上述 IP 校验与绑定）；流式读取响应头与字节流时持续累加字节计数，一旦超出单次体积上限 $B_{\text{max\_bytes}}$ 立即中止传输。

### 3.2 Share Extension 登录态前置门禁与非对称公钥信封投递
针对移动端扩展进程严格的资源沙箱限制及“未登录不得入播放队列”的业务硬规则，确立**“本 App 登录态前置门禁 + 钥匙串访问组物理隔离 + 公钥单向信封 + 无共享数据库文件锁”**协同机制，既确保未完成注册登录前零抓取、零入队，又彻底规避主 App 退入后台播放音频期间因跨进程持有 SQLite 文件锁被系统看门狗强杀（iOS `0xdead10cc` 异常）的风险：

* **登录态生命周期绑定与公钥单向密封机制**：主 App 将私钥、数据库主密钥（DEK）、用户登录令牌与第三方站点登录 Cookie 全部锁入**主 App 独占钥匙串访问组**（`ShareExtension` 的签名 Entitlements 中不包含该访问组，系统内核级拒绝访问）。**仅当用户已完成本 App 账号注册登录且加密主库密钥就绪时**，主 App 才将对应的**收件箱公钥**与非敏感布尔就绪标记（`app_auth_ready = true`，不含任何令牌或用户身份明文）导出至 `App Groups` 只读配置区；用户登出、注销或未登录期间，该标记与收件箱公钥保持擦除状态。
* **未登录态阻断入队与完整登录后接力机制**：当 `ShareExtension` 检测到 `app_auth_ready == false`（或收件箱公钥缺失）时，**立即阻断外链网络请求与 `App Groups Inbox` 信封落盘**，浮层直接展示注册/登录引导；用户点击前往登录时，通过系统安全深链唤起主 App 进入认证页（待分享目标 URL 仅暂存于主 App 瞬时内存上下文，严禁写入未授权队列或日志）。若用户中途关闭或放弃认证，主 App 立即清空该瞬时内存上下文，绝不入队；仅当用户**完整完成注册与登录**（获取有效 `Bearer` 令牌与 `home_region` 并解锁 `SQLCipher` 主库）后，主 App 方才对该链接执行防重绑 SSRF 校验、内容抓取并正式写入播放队列。

```text
User Share Sheet ──> Share Extension 启动 (内存硬上限 <= 15 MB, 无主程序钥匙串组权限)
                             │
                             ▼
             [ 检查 App Groups 中 app_auth_ready 与收件箱公钥 ]
                             │
            ┌────────────────┴──────────────────────────────────────┐
            ▼ (未登录本 App: false)                                  ▼ (已登录本 App: true)
  [ 严禁网络抓取 / 严禁写入 Inbox 队列 ]              [ 外链 URL 防重绑 SSRF 与域名类型判定 ]
  展示登录引导 -> 安全深链唤起主 App 认证页                          │
            │                                        ┌──────────────┴──────────────┐
            ▼                                        ▼                             ▼
  [ 用户完整完成注册/登录并解锁加密主库 ]     [ 第三方公开免登源 ]         [ 需站点登录/前端签名源 ]
  (中途放弃则清空瞬时上下文，绝不入队)        原生网络栈直抓 (<= 2.5s)     封装待抓元数据并提示回主 App
            │                                        │                             │
            │                                        └──────────────┬──────────────┘
            │                                                       ▼
            │                           [ 收件箱公钥单向密封 tmp_<uuid>.env -> fsync -> rename ]
            │                           (投递至 App Groups Inbox，严禁打开主 App SQLite 数据库)
            │                                                       │
            └───────────────────────────┬───────────────────────────┘
                                        ▼
        [ 主 App 已登录态单进程校验抓取 / 独占私钥解密合入 SQLCipher 正式播放队列并擦除信封 ]
```

### 3.3 第三方凭证硬件隔离与按需单实例 WebKit 预抓引擎
1. **第三方凭证硬件安全区托管与零出端**：
   * 用户在主 App 内置授权页登录第三方内容平台产生的会话 Cookie 与令牌，**严禁写入 SQLite 数据库、偏好设置文件、App Groups 共享目录、崩溃转储或任何日志**，且严禁在任何端云请求头或报文中上传至我方服务器。
   * iOS 端直接存入系统 Keychain，访问控制属性强制设为 `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`（硬件设备绑定，禁止 iCloud 同步与整机备份迁移）；Android 端通过硬件支持的 `Android Keystore` 生成不可导出 AES-256-GCM 主密钥，加密后存储于应用私有目录。
2. **按需单实例非持久容器生命周期控制（保障后台内存 $\le B_{\text{bg\_ram\_bytes}}$）**：
   * 摒弃后台常驻多实例网页池，采用单实例串行复用的 `OnDemandWebKitExtractor`，强制绑定非持久内存态存储容器（iOS `WKWebsiteDataStore.nonPersistent()`），严禁第三方站点登录 Cookie 与 DOM 缓存落盘至沙盒 `Library/WebKit` 或 `Cookies` 目录。
   * **前台亮屏激活态**：仅在主 App 位于前台亮屏，且存在强登录首篇待抓任务或当前播放队列后续 $N_{\text{pre}}$ 篇帖子（单帖拉取上限 $C_{\text{batch}}$ 条评论）的预抓任务时，按需创建单个隐藏网页容器并从硬件安全区动态注入内存态会话凭证完成抓取入库（登录授权完成后立即提取 Cookie 加密存入主程序独占 Keychain）。
   * **退后台即刻销毁态**：一旦预抓队列清空，或客户端收到系统退入后台通知（iOS `didEnterBackgroundNotification` / Android `onStop`），立即终止未完成的网页渲染，销毁 `WKWebView` / `WebView` 实例及其关联内存态存储与渲染进程内存，仅保留轻量原生音频解码引擎运行，确保后台常驻运行内存严格受控于 $B_{\text{bg\_ram\_bytes}}$ 以内且沙盒零凭证残留。

### 3.4 端侧确定性清洗、血缘置信度与视频 Chapter 0 预处理
1. **确定性格式清洗与长度前缀原文指纹生成**：
   * 客户端提取原始贴文与评论后，不修改、不掩码任何自然语言词汇与事实实体，仅执行跨端一致的确定性清洗（权威黄金向量归口 `packages/canonical-spec/SPEC.md`）：解码标准 HTML 实体、执行 Unicode `NFC` 归一化、剥离 ASCII 控制符、Unicode 零宽隐藏字符（`U+200B`–`U+200F`, `U+FEFF`）与双向文本控制符（Bidi Override），同时完整保留合法 Emoji ZWJ 复合序列，并将 `<`, `>`, `&` 规范化转义以阻断语音合成标签解析，产出 `clean_text`。
   * 逐单元采用 **`uint32_be` 字节长度前缀编码**计算加密指纹：$H_i = \text{SHA-256}(\text{lp}(\text{unit\_id}_i) \parallel \text{lp}(\text{author\_id}_i) \parallel \text{lp}(\text{clean\_text}_i))$，其中 $\text{lp}(s) = \text{uint32\_be}(\text{byteLen}(\text{UTF-8}(s))) \parallel \text{UTF-8}(s)$，从编码结构上彻底消除相邻字段拼接边界碰撞（例如 `{unit_id: "ab", author_id: "c"}` 与 `{unit_id: "a", author_id: "bc"}` 必然产出互异摘要），并由 TypeScript 与 Swift 双端共享黄金向量校验完全一致后存入本地加密库及随请求上报。
2. **楼中楼血缘防错配与多模态缺失标记**：
   * 解析器对每条评论输出 `parent_id` 及 DOM 层级还原置信度 $c_{\text{dom}} \in [0, 1]$。凡 $c_{\text{dom}} < \tau_{\text{lineage}}$ 的节点，端侧强制清空 `parent_id` 并置位 `lineage_degraded = true`，交由下游按独立平级评论播报。
   * 对正文为空且依赖图片承载语义的主帖或纯图片评论，置位 `media_only_type = "IMAGE"`，触发云端在对应位置生成标准化简明提示语引导用户查阅底片卡。
3. **视频帖音轨提取与人声检测（Chapter 0 分流）**：
   * 针对含视频的帖子，客户端优先解析 DASH 独立纯音频流（无独立流时流式解复用音频轨，不缓存完整视频流）。
   * **端侧人声活动检测（VAD）与外语口播本地转写**：对音轨采样帧执行轻量 VAD 检测：
     * 若判定为无口播人声的纯背景配乐视频，标记 `video_chapter_mode = "SKIP_BGM"`，自动跳过 Chapter 0 直接进入图文与评论章节。
     * 若判定存在有效口播人声，提取音频语种特征：当口播语种匹配用户 `target_lang` 或位于免译白名单 `passthrough_langs` 内时，采用原视频音轨直播模式（`NATIVE_TRACK`）；否则标记 `video_chapter_mode = "LOCAL_ASR_TRANSLATE"`，由客户端调用操作系统原生端侧离线语音识别引擎（如 iOS 本地 `SFSpeechRecognizer` / Android 本地识别器）将视频口播流式转写为文本，执行第 3.4.1 节确定性格式清洗并计算摘要后，封装为 `unit_kind = "VIDEO_TRANSCRIPT"` 的标准文本单元随上行 `units` 列表提交云端（走独立精译 $\to$ 语义回检 $\to$ TTS 播报），无需上传原始音频流且不触碰登录态外链代拉，同时在本地保留原视频音轨引用以支持用户单帖实时切回原声。

---

## 4. 端云流式通信契约与防篡改协议

端云通信全程强制采用 **TLS 1.3 + 公钥证书固定（SPKI Pinning，预置主备双公钥哈希平滑轮换）**。核心接口均携带请求头 `X-Trace-ID`、`X-Region-Code`、`X-Timestamp`、`X-Nonce`、`X-Device-Attest` 与 `X-Payload-HMAC`；强制签名路由（`DELETE /v3/account/erasure`、`POST /v3/streams/orchestrate`）以每会话随机下发并经用户 DEK 加密托管的 `hmac_signing_key` 作为 HMAC-SHA256 密钥，对规范串 `UPPER(METHOD)\nPATH\nREGION\nTIMESTAMP_SEC\nNONCE\n` 直接拼接原始请求体 UTF-8 字节流计算签名，BFF 网关基于 Redis 时间窗与 Nonce 集合校验防重放与防篡改。

### 4.1 上行编排请求契约 (`POST /v3/streams/orchestrate`)

```json
{
  "post_id": "zhihu_q_65432198",
  "source_domain": "www.zhihu.com",
  "client_cache_domain": "PRIVATE",
  "language_prefs": {
    "target_lang": "zh-CN",
    "passthrough_langs": ["zh-CN", "en-US"],
    "per_post_override": "AUTO"
  },
  "director_prefs": {
    "playback_style": "ROUNDTABLE",
    "density_tier": "STANDARD",
    "op_must_read": true,
    "pitfall_boost": true,
    "filter_low_info": true
  },
  "video_chapter": {
    "has_video": true,
    "video_chapter_mode": "LOCAL_ASR_TRANSLATE",
    "detected_audio_lang": "en-US"
  },
  "resume_cursor": {
    "ephemeral_task_id": null,
    "last_ack_utterance_seq": 0
  },
  // 过渡契约说明：上行续拉契约演进至 packages/contracts 时，resume_cursor 同步纳入单调版本锁字段 controller_epoch 与 demand_revision
  "units": [
    {
      "unit_id": "u_video_ch0",
      "unit_kind": "VIDEO_TRANSCRIPT",
      "author_id": "uid_op_01",
      "is_anonymous": false,
      "parent_id": null,
      "lineage_degraded": false,
      "media_only_type": "NONE",
      "upvotes": 0,
      "published_offset_hours": 0.0,
      "clean_text": "端侧本地语音识别提取并经确定性格式清洗的原视频口播文本...",
      "text_sha256": "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d"
    },
    {
      "unit_id": "u_post_main",
      "unit_kind": "POST_BODY",
      "author_id": "uid_op_01",
      "is_anonymous": false,
      "parent_id": null,
      "lineage_degraded": false,
      "media_only_type": "NONE",
      "upvotes": 1280,
      "published_offset_hours": 0.0,
      "clean_text": "端侧已完成确定性格式清洗的主帖原始正文...",
      "text_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
    },
    {
      "unit_id": "u_cmt_101",
      "unit_kind": "COMMENT",
      "author_id": "uid_user_88",
      "is_anonymous": false,
      "parent_id": null,
      "lineage_degraded": false,
      "media_only_type": "NONE",
      "upvotes": 540,
      "published_offset_hours": 3.5,
      "clean_text": "端侧已完成确定性格式清洗的评论原始正文...",
      "text_sha256": "4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a"
    }
  ]
}
```
* **公私缓存域服务端强制裁决**：BFF 网关不盲信客户端上报的 `client_cache_domain`，而是取“客户端上报为 `PRIVATE`”与“服务端判定 `source_domain` 非公开免登白名单”的并集：任一条件命中即强制锁定会话 `effective_cache_domain = "PRIVATE"`（端侧凡经 `OnDemandWebKitExtractor` 或携带任何站点会话态抓取的任务，必须在入库时硬编码置位 `client_cache_domain = "PRIVATE"`）。
* **弱网闪断无损续传与版本化滑动窗口机制**：当移动网络闪断重连或本地待播缓冲跌至低水位 $W_{\text{low\_water\_sec}}$ 续拉下一窗口时，客户端在会话存活窗口内携带 `resume_cursor`（含 `ephemeral_task_id`、`last_ack_utterance_seq`、`controller_epoch` 与 `demand_revision`）发起续拉；BFF 经单调版本 CAS 校验通过后直接从 `last_ack_utterance_seq + 1` 按窗口上限（$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$）恢复推送后续语句块与音频描述符（过期版本返回 `409 REVISION_CONFLICT`），**不重复触发大模型编排、不重复扣减当日公平使用调用上限 $R_{\text{daily}}$**。

### 4.2 下行 SSE 流式增量响应协议 (`text/event-stream`)
为彻底消除等待整篇音频生成与离线落盘造成的高延迟，服务端采用 SSE 按**章节（Chapter）$\to$ 语句块（Utterance）**粒度流式推送元数据与短签名音频流描述符：

```json
// Event 1: session_meta (会话初始化与语种/合规裁决)
{
  "event": "session_meta",
  "ephemeral_task_id": "tsk_random_88a1c9f0e2",
  "detected_source_lang": "zh-CN",
  "effective_target_lang": "zh-CN",
  "need_translation": false,
  "effective_cache_domain": "PRIVATE",
  "compliance_flags": {
    "ai_generated_disclosure": true,
    "deep_synthesis_watermark": true
  },
  "override_rejected_reason": null
}

// Event 1B: video_chapter_directive (存在视频时的 Chapter 0 端侧播放控制指令)
{
  "event": "video_chapter_directive",
  "chapter_id": "ch_00",
  "directive": "PLAY_NATIVE_TRACK",
  "fallback_notice": null
}

// Event 2: chapter_open (章节边界与过渡微音效)
{
  "event": "chapter_open",
  "chapter_id": "ch_01",
  "chapter_index": 1,
  "title": "核心争议焦点",
  "earcon_cue": "TOPIC_SWITCH"
}

// Event 3A: utterance_ready - 主持人受限过渡串场词
{
  "event": "utterance_ready",
  "utterance_seq": 1,
  "utterance_id": "utt_01_host",
  "chapter_id": "ch_01",
  "utterance_kind": "HOST_TRANSITION",
  "voice_slot": "HOST_PRIMARY",
  "emotion": "NEUTRAL",
  "pause_before_ms": 350,
  "host_text": "围绕主楼提到的续航表现，高赞评论给出了实测反馈。",
  "audio_descriptor": {
    "stream_url": "https://cn-edge.reader.example/priv-stream/utt_01_host?sig=...",
    "duration_ms": 3600,
    "audio_sha256": "a1b2c3d4e5f6..."
  }
}

// Event 3B: utterance_ready - 同语种免译模式 (严禁下发云端评论文本，客户端强制验签取本地原文)
{
  "event": "utterance_ready",
  "utterance_seq": 2,
  "utterance_id": "utt_02_verbatim",
  "chapter_id": "ch_01",
  "utterance_kind": "SAME_LANG_VERBATIM",
  "unit_id": "u_cmt_101",
  "text_sha256": "4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a",
  "voice_slot": "NETIZEN_SLOT_2",
  "emotion": "EMPHATIC",
  "pause_before_ms": 200,
  "audio_descriptor": {
    "stream_url": "https://cn-edge.reader.example/priv-stream/utt_02_verbatim?sig=...",
    "duration_ms": 8200,
    "audio_sha256": "f6e5d4c3b2a1..."
  }
}

// Event 3C: utterance_ready - 跨语种译制模式 (附带本地原文指纹与经一致性回检的目标语译文)
{
  "event": "utterance_ready",
  "utterance_seq": 3,
  "utterance_id": "utt_03_translated",
  "chapter_id": "ch_01",
  "utterance_kind": "CROSS_LANG_TRANSLATED",
  "unit_id": "u_cmt_205",
  "source_text_sha256": "7c9e6679742540de944be07fc1f90ae7...",
  "translated_tts_text": "上个月我在柏林实测过同款固件，低温下确实会出现掉电。",
  "voice_slot": "NETIZEN_SLOT_3",
  "emotion": "NEUTRAL",
  "pause_before_ms": 200,
  "audio_descriptor": {
    "stream_url": "https://global-edge.reader.example/priv-stream/utt_03_translated?sig=...",
    "duration_ms": 6900,
    "audio_sha256": "89ab01cd23ef..."
  }
}

// Event 3D: utterance_ready - 纯图片单元标准化播报提示 (对应 media_only_type == "IMAGE")
{
  "event": "utterance_ready",
  "utterance_seq": 4,
  "utterance_id": "utt_04_media_notice",
  "chapter_id": "ch_01",
  "utterance_kind": "MEDIA_NOTICE",
  "unit_id": "u_cmt_209",
  "voice_slot": "HOST_PRIMARY",
  "emotion": "NEUTRAL",
  "pause_before_ms": 200,
  "notice_text": "该条回复包含图片内容，可在原文视图查阅原帖。",
  "audio_descriptor": {
    "stream_url": "https://cn-edge.reader.example/pub-stream/std_media_notice_zh?sig=...",
    "duration_ms": 3100,
    "audio_sha256": "77cc88dd99ee..."
  }
}

// Event 4: metering_checkpoint (服务端权威分段核销回执；统一以整数毫点 remaining_mc / delta_mc 结算)
{
  "event": "metering_checkpoint",
  "billed_duration_ms": 18700,
  "delta_mc": 18700,
  "remaining_mc": 3420000,
  "stage": "tts"
}

// Event 5: quota_exhausted_handover (播报中途配额归零平滑降级接力信令，仅中途耗尽时触发)
{
  "event": "quota_exhausted_handover",
  "completed_utterance_seq": 4,
  "remaining_mc": 0,
  "handover_units": [
    {
      "unit_id": "u_cmt_302",
      "utterance_kind": "SAME_LANG_VERBATIM",
      "text_sha256": "e3b0c44298fc1c149afbf4c8996fb924...",
      "translated_tts_text": null
    }
  ]
}
```

### 4.3 客户端播放前双重完整性硬断言
1. **原文指纹核验**：收到 `SAME_LANG_VERBATIM` 或 `CROSS_LANG_TRANSLATED` 事件时，客户端根据 `unit_id` 查询本地加密 SQLite，比对服务端回传的 `text_sha256`（或 `source_text_sha256`）与本地记录 $H_i$ 是否逐字节相等。若 `unit_id` 本地不存在或哈希不匹配，**立即阻断该会话音频解码播放**，触发端侧完整性告警并记录安全事件。
2. **音频载荷摘要核验**：拉取音频流分片后核验 `audio_sha256` 摘要通过后方可送入解码器；底片卡在同语种模式下仅渲染本地 SQLite 中的原始 `clean_text`，在跨语种模式下并列渲染“`translated_tts_text` + 本地 `clean_text` 原文对照”。
3. **听觉停顿标尺执行**：客户端音频调度器依据 `pause_before_ms` 在语句块之间插入精确静音帧（说话人交替 `200 ms`、议题切换 `350 ms`、叙事留白 `550 ms`）。

---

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

---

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
   * 音频内容寻址键计算：`pub_aud_v24_` + `SHA-256(schema_ver | server_text_sha256 | target_lang | provider_id | resolved_voice_id | emotion_enum | region_watermark_profile | audio_codec_profile)`（必须在查缓存前解析出真实厂商与目标音色 ID，并绑定经 TTS 入口清洗重算的 `server_text_sha256` 与编码配置 `audio_codec_profile`，与 `docs/backend_system_design.md` 音频切片语义缓存键完全一致）。命中缓存时跳过云端 TTS 合成，直接签发边缘加速流，P95 首包响应 $\le 300\text{ ms}$。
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

---

## 7. 客户端存储安全、内存治理与盲操隐私交互

### 7.1 全库静态加密、分级磁盘配额与密钥销毁
客户端持久化数据严格控制在总磁盘上限 $B_{\text{disk\_total\_bytes}}$ 以内，彻底移除一切截图存储目录，采用以下结构化治理策略（Swift 核心架构契约示意）：

```swift
public final class SecureStorageGovernor {
    private let maxTempAudioBytes: Int64 = 100 * 1024 * 1024 // 100 MB 临时音频切片硬上限
    private let unbookmarkedRetentionDays: Int = 30          // 未收藏快照保留 30 天

    /// 会话播完、退入后台及启动时触发的存储与内存治理任务
    public func enforceStorageAndMemoryPolicy(dbHighWaterMarkBytes: Int64, isBackground: Bool) async {
        // 1. 退后台时立即销毁非持久 WebKit 实例，保障后台 RAM <= B_bg_ram_bytes
        if isBackground {
            await OnDemandWebKitExtractor.shared.teardownAndPurgeWebCache()
        }

        // 2. 清理异常中断的未完成残片，已核销加密音频在 100 MB 本地配额内按 LRU 留存以支撑本机零成本复听
        await audioSegmentStore.shredAbortedIncompleteFragments()
        await audioSegmentStore.enforceLRUCap(maxBytes: maxTempAudioBytes)

        // 3. SQLCipher (AES-256) 快照库瘦身：超过 30 天未收藏帖子剥离正文仅留元数据，超水位触发增量页回收
        await encryptedDB.pruneExpiredSnapshots(olderThanDays: unbookmarkedRetentionDays)
        if await encryptedDB.physicalFileSizeBytes() > dbHighWaterMarkBytes {
            await encryptedDB.evictLeastRecentlyPlayedUnbookmarkedPosts()
            await encryptedDB.runIncrementalVacuum()
        }
    }

    /// 用户撤销第三方站点登录、登出或触发“一键清理”时执行密码学销毁 (Crypto-shredding)
    public func performCryptoShredding(scope: WipeScope) async throws {
        try keychainVault.deleteKeys(for: scope) // 销毁硬件安全区托管的 DEK 与站点凭证
        try await encryptedDB.overwriteAndDeleteFiles(for: scope)
        try await audioSegmentStore.shredAllFiles()
    }
}
```

### 7.2 硬件线控盲操路由与锁屏隐私脱敏模式
1. **标准化硬件按键与盲操打点路由**：
   * 客户端注册系统媒体会话（iOS `MPRemoteCommandCenter` / Android `MediaSession`）：单击映射暂停/续播；双击（`nextTrackCommand`）跳转下一章节并触发议题切换微音效；三击（`previousTrackCommand`）读取当前章节已播时长：若未超过 $T_{\text{prev\_guard\_sec}}$ 则切回上一章节开头，若已超过 $T_{\text{prev\_guard\_sec}}$ 则在当前章节内倒退 `15 s`。
   * 收藏打点同时绑定媒体中心 `bookmarkCommand`、应用内悬浮盲操手势及系统快捷指令入口，触发后将当前播放语句对应的 `unit_id` 写入本地加密收藏表并播放确认微音效。
2. **锁屏与车载隐私防窥网关（Lock-Screen Privacy Guard）**：
   * 当用户开启“锁屏隐私模式”时，媒体元数据发布器在向系统锁屏面板、通知中心及蓝牙/CarPlay/Android Auto 车载屏幕推送 `NowPlaying` 信息前执行硬拦截：屏蔽具体帖子标题、作者昵称、原帖配图与实时双轨字幕，统一输出脱敏通用状态标题；真实双轨底片速查卡仅在设备解锁且主 App 处于前台可见窗口时渲染。

---

## 8. 统一额度池商业计量核销与反算力套利状态机

为落实公平计费并阻断恶意客户端无偿消耗前置大模型与语音合成算力，计量逻辑由服务端 `PostgreSQL` 事务账本与 PAL 网关闭环掌控，不信任任何客户端上报的时长或降级免扣声明：

1. **前置频控、档位权限与统一额度池预检**：
   * 底层按各模型厂商原始计价口径（输入/输出 Token、万字符、语音 Token、音频毫秒）记录真实用量与微单位成本；用户侧统一以整数毫点（`*_mc`，`1` 点 `= 1000` 毫点）原子核销单一额度池余额 $Q_{\text{pool\_mc}}$（具体档位配置归口 `config/quotas.yaml` 与 `config/credit-rates/`）。
   * 每次发起 `/v3/streams/orchestrate` 请求时，BFF 校验请求偏好枚举是否符合当前订阅档位权限（如拦截非 `Pro` 请求 `DEEP` 档位），原子递增并校验当日采编/重生成计数是否超出公平使用上限 $R_{\text{daily}}$，同时核验 $Q_{\text{pool\_mc}}$ 剩余余额：若新帖起播时余额 $= 0$，直接返回 `402 QUOTA_EXHAUSTED` 供客户端展示订阅升级或切换纯本机离线朗读入口（`/v3/account/me` 统一以 `remaining_mc` 与 `granted_mc` 返回）。
2. **滑动窗口分段原子核销、容错不加价与中途耗尽接力**：
   * 单轮推流严格受滑动窗口上限（$W_{\text{ahead\_sec}}$ 与 $N_{\text{ahead\_max}}$）与连接活性约束；主备容错切换至高单价备用厂商时，用户侧按实际消耗与主线等价消耗取较小值核销（容错不加价）。
   * 每完成一次文本编排或单句语音交付，服务端在数据库行锁事务内原子扣减 $Q_{\text{pool\_mc}}$ 并下发 `metering_checkpoint`；若用户暂停超过 $T_{\text{pause\_abort\_sec}}$ 或中途划走断开连接，服务端通过 `AbortSignal` 立即中止未开始的后续语句合成与扣点。
   * **中途归零不断句接力**：若单帖起播时余额 $> 0$ 但在某语句块结算后 $Q_{\text{pool\_mc}}$ 降至 `0`，服务端立即停止后续语句块的云端 TTS 调用，持久化会话终态并向 SSE 流推送 `quota_exhausted_handover` 事件（携带剩余单元列表）后正常关闭流；客户端完整播完当前已接收音频块，播放到期提示音后无缝切换系统内置离线语音读完本篇剩余单元，后续断线重连携带 `resume_cursor` 仅重发接力事件、绝不重入云端合成。
3. **跨账号公共缓存语音扣点与本人复听/样帖零扣点规则**：
   * **本人已结算复听与官方静态样帖零扣点**：用户在端侧 `100 MB` 本地加密音频 LRU 缓存未淘汰前直接本地复听，或在云端命中本人有效期内已结算回执 `BillingReceiptKey = H(account_scope_hash || post_id || units_merkle_root || effective_target_lang || director_prefs_hash)` 对应的存活切片（含本人 `PRIVATE` 加密缓存与本人已结算 `PUBLIC` 切片），以及播放官方只读静态样帖（`GET /v3/onboarding/samples`），均保持**零扣点**。
   * **跨账号命中有效 `PUBLIC` 公共缓存计费策略**：当用户 B 命中由其他账号或推荐流预热生成的有效 `PUBLIC` 公共音频缓存切片时，由于未实际执行文本编排与跨语种翻译，**文本与翻译环节免扣点（`0`）**，仅按用户 B 当前账户档位的语音合成费率扣减对应语音毫点（同时底层厂商调用次数与真实算力成本严格记为 `0` 并计入缓存节省收益）；该行为受版本化配置开关 `charge_shared_cache_hit` 控制，当 `charge_shared_cache_hit = false` 时同步豁免用户侧语音扣点。
   * **销毁后重合成计费保护**：一旦云端 `PRIVATE` 切片因超过 $T_{\text{priv\_ttl\_hours}}$ 或主动清理失效，且端侧本地音频缓存亦已淘汰，再次发起收听触发全新云端合成时按新任务正常核销毫点与 $R_{\text{daily}}$；用户修改结构化偏好开关或切换播报语种触发重生成时同理按新任务核销，阻断循环销毁重刷算力的套利路径。
4. **零扣减范围与防伪造离线兜底**：
   * 原视频音轨直播（`NATIVE_TRACK`）与端侧本地微音效（Earcons）不经过云端合成，零毫点扣减。
   * **端侧离线兜底防套利规则**：仅当服务端监控确认主备 TTS 线路全部熔断不可用并由服务端主动签发 `SERVER_TTS_UNAVAILABLE_FALLBACK` 凭证时，豁免未合成段落的毫点核销；严禁开放客户端单方面上报“本地切离线朗读”申请退费或免扣的接口。

---

## 9. 多级对冲容错与全链路可观测性设计

### 9.1 预热连接池对冲切换与无编排离线兜底
为在主线 TTS 异常时兑现超时后 `50 ms` 内无感切换及全链路 $\ge 99.9\%$ 不断流可用性，容错链路消除串行冷启动等待：

```text
               [ PAL 待合成语句请求 (维持主备 TTS 常驻预热连接池) ]
                                       │
                                       ▼ (t = 0 ms: 发起 Primary TTS 流式请求)
                     [ 监听首帧音频字节到达计时器 t_wait ]
                                       │
          ┌────────────────────────────┼────────────────────────────┐
          ▼ (t_wait < T_hedge_ms 返回首帧)                           ▼ (t_wait == T_hedge_ms 仍未回首帧)
   [ 正常流式透传主线音频 ]             │             [ 保持主线等待，同时在预热池并发触发 ]
                                       │             [ Secondary TTS 对冲请求 (Hedged)    ]
                                       │                            │
                                       │         ┌──────────────────┴──────────────────┐
                                       │         ▼ (主线在 T_tts_timeout_ms 前返回)     ▼ (主线超 T_tts_timeout_ms 或 5xx)
                                       │  [ 采纳主线流并取消对冲流 ]          [ <=50ms 无感切入已在途的备用流 ]
                                       │                                               │
                                       └──────────────────────┬────────────────────────┘
                                                              ▼ (若主备云端全线熔断失败 或 客户端本地无网)
                                    [ 下发降级信令/端侧离线检测 -> 客户端先播降级提示微音效 -> 切系统离线 TTS ]
                                    (无云端脚本时：按赞数降序，无赞数/全零赞按原序剔除灌水截取前 N_brief 条；
                                     未译非免译外语帖优先调 iOS 18 TranslationSession 离线翻译，无语言包则播提示音自动跳过顺延)
```

* **客户端离线与跨语种防乱码执行细则**：
  1. **本机无网直读预取库**：当客户端网络监测器判定设备无可用网络连接时，直接读取本地 `SQLCipher` 已预取帖子进入离线播报模式（纯本机执行，不发起网络请求且不涉及云端配额核销）。
  2. **无编排本地确定性截取**：尚未获得云端编排序列时，端侧优先按 `upvotes` 降序排列评论；若目标站点无赞数字段或全帖评论赞数均为 `0`，则按原帖采集正序过滤掉可见字素数过短或重复灌水节点后截取前 $N_{\text{brief}}$ 条播报。
  3. **外语帖离线语音保护**：若本地快照识别语种不等于 `target_lang` 且不在 `passthrough_langs` 内，在无云端译文时客户端优先调用 `iOS 18` 系统原生 `TranslationSession` 离线翻译引擎执行端侧译后朗读（本机离线语音 `AVSpeechSynthesizer.write` 产出的 PCM 汇入同一 `AVAudioEngine` 混音器对齐响度）；若对应离线翻译模型不可用，则播放标准跳过提示语并自动顺延至队列下一篇可读缓存帖，严禁调用不匹配语种离线声线强行朗读外文原文。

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

#### 9.2.1 全栈错误归类与双区域崩溃/错误追踪架构
* **客户端统一故障归类与反误报约束**：客户端所有网络传输与业务调用异常必须先经统一故障分类器归一化，严禁将服务端连接被拒、网关超时或 HTTP `5xx` 统一误报为“网络不可用”。故障分类维度涵盖：本机离线断网（`OFFLINE`）、后端服务不可达或服务端故障（`SERVICE_UNAVAILABLE`）、TLS/证书或安全策略校验失败（`SECURITY_CHECK_FAILED`）、会话鉴权失效（`AUTH_EXPIRED`）、权益或配额不足（`ENTITLEMENT_OR_QUOTA`）、频控限流（`RATE_LIMITED`）、契约解析或完整性校验异常（`CONTRACT_OR_DATA`）及本机加密存储/设备运行异常（`LOCAL_STORAGE_OR_DEVICE`）。
* **客户端本机脱敏诊断缓存与帮助中心自检页**：
  1. 客户端在本地维护定长脱敏诊断环形缓冲（容量上限 `100` 条），仅白名单写入发生时间戳（`ms`）、模块标识、故障分类枚举、标准错误码、HTTP 状态码、`X-Trace-ID` 及应用/系统版本；入库与导出前均执行强脱敏清洗，严禁记录原帖/评论正文、原始外链、邮箱、`user_id`、Cookie 或访问令牌。
  2. 帮助中心提供“连接与故障诊断”自检入口，按需检测本机网络状态、目标区域 BFF `/healthz` 连通性与响应耗时（`ms`）、本机加密存储可用性及当前区域遥测策略，支持一键复制脱敏诊断摘要供排查定位。
* **双区域合规崩溃与错误追踪分工**：
  1. **iOS 客户端（双 Bundle ID 编译期隔离）**：全区通过 Apple 官方 `Xcode Organizer` 与系统级 `MetricKit`（`MXMetricManagerSubscriber`）被动采集崩溃、主线程卡顿、CPU 与磁盘异常诊断，并将脱敏摘要写入本机诊断缓存。国际版安装包（`com.pcr.app`，绑定 `Global-Region`）按条件编译宏接入匿名化 **Firebase Crashlytics**（严禁绑定用户真实身份标识或附加正文/外链上下文）；中国大陆专版安装包（`com.pcr.app.cn`，绑定 `CN-Region`）在编译与链接期物理剔除 Firebase 依赖并通过构建二进制符号扫描门禁确认零境外 SDK 残留，确保不发生遥测数据跨境出境。
  2. **后端统一 TypeScript 服务角色（`bff` / `admin-api`，过渡期含 `backend-orchestrator`）**：`Global-Region` 与 `CN-Region` 各自独立部署轻量开源 **GlitchTip** 实例，统一使用 **Sentry 官方开源 SDK** 接入，并在 `beforeSend` 钩子执行强制白名单清洗（仅上报异常堆栈、服务/模块名、标准错误码、区域标识与 `X-Trace-ID`，剥离请求体、正文、原始外链、Cookie、Authorization 头与真实身份标识）。具体容器配置与环境变量契约归口于 `docs/deployment_and_docker_spec.md`。
