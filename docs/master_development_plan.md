# Post&Comments Reader 总体研发工程计划书

* **文档版本**：v1.4.0
* **适用阶段**：工程基座初始化、无界面核心层与后端并发实现、交互原型确认后表现层对接及生产发布全周期
* **权威上游基准**：
  * 产品需求基准：`docs/prd.md`（《Post&Comments Reader 产品需求文档 PRD v2.6.0》）
  * 系统设计基准：`docs/sdd.md`（《Post&Comments Reader 系统设计文档 SDD v2.7.0》）
* **交互原型状态说明**：视觉与交互原型尚未确认冻结（仓库内历史原型草案基于早期版本制作，包含已废弃能力，**严禁作为代码开发的上游依据**；客户端界面表现层须待对齐 `docs/prd.md` 的新版交互设计评审确认后再行开发）。

---

## 一、管辖边界声明（Scope & Boundaries）

### 1.1 主管收录范围（In-Scope）
本文档作为研发实施与多智能体（Swarm）协同的顶层工程治理计划，仅主管以下事项：
* 研发方法论与推进切分策略（规约驱动结合测试先行开发模式、无界面核心与后端先行及界面表现层后置的执行顺序）；
* 对齐 `docs/sdd.md` 架构基线并经本机实测确认的开发、静态检查（Lint）、自动化测试、声学/性能剖析、打包发布与持续集成（CI/CD）工具链及本地调试拓扑；
* 跨端产品系统契约、AI 编程规约、项目级轻量工程控制套件（Agent Harness）以及多语言（`Swift`、`TypeScript`、`Python`）编码实现规约的分层组织；
* 仓库物理隔离目录骨架、工作分解结构（WBS）、Swarm 角色编制、跨配额池异构模型分配与看板协作流转协议。

### 1.2 绝对排他范围（Out-of-Scope）
以下事项严禁在本文档越界定义或混编，且已废弃的旧版假设在本计划中彻底剔除：
* **产品排他禁区（严格对齐 `docs/prd.md` 与 `docs/sdd.md` 排他边界）**：
  * **严禁建设**任何本地手机截图上传、光学字符识别（OCR）模块或图片/截图缓存目录；
  * **严禁建设**针对第三方平台已发布原帖及评论正文的个人隐私掩码/脱敏算子（隐私保护严格限定于本 App 用户自身的第三方登录凭证、真实身份标识、收听行为与私有缓存域）；
  * **严禁建设**针对第三方内容平台的反爬对抗、代理轮换或账号限流风控规避机制。
* **外部权威归口领域**：
  * 业务流程、语种策略、区域合规要求与产品验收门禁真值：权威归口为 `docs/prd.md`；
  * 端云分层架构、流式防篡改报文结构、多语种有界重排数学模型、防撞音分配算法、双域缓存与计量防套利状态机设计：权威归口为 `docs/sdd.md`；
  * 客户端像素级视觉与动效交互设计：待新版交互原型与《UI/UX 交互设计规范》确认后归口管理；
  * 订阅档位最终定价与月度时长配额精算真值：归口《商业化精算与配额配置表》并通过参数化配置注入。

---

## 二、符号与外部依赖参数说明（Symbols & Parameter Interfaces）

本文档引用的跨规范工程符号与待标定/待精算参数统一声明如下，严禁在工程实现中将未标定参数早熟硬编码为固定常量：

| 符号代号 | 物理/工程意义 | 量纲与类型约束 | 参数状态 | 权威归口规范 |
| :--- | :--- | :--- | :--- | :--- |
| $H_i$ | 文本单元经端侧确定性格式清洗后的完整性加密指纹 | 256-bit 十六进制摘要（`SHA-256`） | 架构已锁定 | `docs/prd.md`、`docs/sdd.md` |
| $[N_{\min}, N_{\max}]$ | 标准全景模式下单帖入选播报评论条数区间 | 正整数区间，$1 \le N_{\min} \le N_{\max}$ | 待实验标定（配置注入） | `docs/prd.md`、《AI 采编策略与评测规范》 |
| $N_{\text{brief}}, N_{\text{deep}}$ | 精简速听、深度穷尽模式下单帖入选评论上限 | 正整数，$1 \le N_{\text{brief}} < N_{\min}$，$N_{\max} < N_{\text{deep}}$ | 待实验标定（配置注入） | `docs/sdd.md`、《AI 采编策略与评测规范》 |
| $N_{\text{pre}}, C_{\text{batch}}$ | 主程序亮屏期间向后预取的帖子篇数与单帖预取评论上限 | 正整数（篇 / 条） | 待标定（配置注入） | `docs/prd.md`、《客户端采集与缓存架构规范》 |
| $N_{\text{redir}}, B_{\text{max}}$ | 外链抓取允许的最大重定向跳数与单次响应体字节上限 | 正整数跳数 / 字节（`Bytes`） | 安全阈值配置 | `docs/sdd.md`、《安全工程与运维规范》 |
| $c_{\text{dom}}, \tau_{\text{lineage}}$ | 端侧楼中楼回复关系还原结构置信度与准入阈值 | 无量纲实数，$c_{\text{dom}} \in [0, 1]$，$\tau_{\text{lineage}} \in (0, 1]$ | 待标定（配置注入） | `docs/sdd.md`、《客户端采集与缓存架构规范》 |
| $K_{\text{voice}}$ | 单帖会话除主持人与楼主专享槽外的网友多角色声线池容量 | 正整数，强制约束 $K_{\text{voice}} \ge 4$ | 架构硬约束 | `docs/sdd.md` |
| $\eta_{\text{pub}}$ | 公开免登缓存域（`PUBLIC`）云端音频切片命中率目标 | 百分比，$\eta_{\text{pub}} \in (0, 100\%)$ | SLO 监控目标 | `docs/prd.md`、`docs/sdd.md` |
| $T_{\text{tts\_timeout}}, T_{\text{hedge}}$ | 主线 TTS 首包超时阈值与并发触发备用线路对冲请求的提前量 | 毫秒（`ms`），$0 < T_{\text{hedge}} < T_{\text{tts\_timeout}}$ | 待压测标定（配置注入） | `docs/sdd.md` |
| $T_{\text{utt\_max}}, T_{\text{sil\_max}}$ | 单语句最大允许合成音频时长与单段连续静音硬上限 | 秒（`s`）/ 毫秒（`ms`） | 安全阈值配置 | `docs/sdd.md`、《安全工程与运维规范》 |
| $T_{\text{priv\_ttl}}$ | 私有缓存域（`PRIVATE`）加密音频切片在云端的最长存活时间 | 分钟（`min`），播完即毁且受此上限兜底 | 安全阈值配置 | `docs/prd.md`、`docs/sdd.md` |
| $T_{\text{prev\_guard}}$ | 耳机三击切换“上一章节”与“章节内倒退 `15 s`”的已播时长分界值 | 秒（`s`） | 交互阈值配置 | `docs/prd.md`、`docs/sdd.md` |
| $M_{\text{bg\_ram}}$ | 音频后台播放期间客户端进程常驻运行内存硬上限 | 兆字节（`MB`） | 性能门禁阈值 | `docs/prd.md`、`docs/sdd.md` |
| $D_{\text{total}}, D_{\text{db\_hwm}}$ | 客户端本地全量持久化磁盘总上限与加密数据库触发裁剪高水位阈值 | 兆字节（`MB`），$100\text{ MB} + D_{\text{db\_hwm}} < D_{\text{total}}$ | 性能门禁阈值 | `docs/prd.md`、`docs/sdd.md` |
| $Q_{\text{free}}, Q_{\text{plus}}, Q_{\text{pro}}$ | 免费、标准、旗舰订阅档位月度标准倍速云端合成时长配额 | 标准分钟/月（按 `1.0x` 物理合成时长计） | 待商业精算标定（配置注入） | `docs/prd.md`、《商业化精算与配额配置表》 |
| $P_{\text{plus}}, P_{\text{pro}}$ | 标准、旗舰订阅档位月度订阅定价 | 货币/月 | 待商业精算标定（配置注入） | `docs/prd.md`、《商业化精算与配额配置表》 |
| $R_{\text{daily}}$ | 单账号单日采编与重生成公平使用调用次数上限（FUP） | 次/日 | 待风控标定（配置注入） | `docs/prd.md`、`docs/sdd.md` |
| $C_{\text{file\_loc}}, C_{\text{fn\_loc}}, C_{\text{cc}}$ | 单个源码文件最大行数、单个函数最大行数与最大圈复杂度 | `LOC` / 无量纲正整数 | 静态检查工程参数 | `.swiftlint.yml`、`biome.json`、`pyproject.toml` |

---

## 三、研发模式与分阶段推进策略

### 3.1 研发工程范式：规约驱动与测试先行开发（SDD + TDD）
本项目定案采用适配多智能体并发协作的**规约驱动开发（Spec-Driven Development）结合测试驱动开发（TDD）**：
* **结构化规约锁定**：将 `docs/prd.md` 与 `docs/sdd.md` 的业务及系统设计要求转化为机器可校验的跨端契约（`contracts/`）与 AI 工程执行规约（`AGENTS.md` + `.agents/`），消除多代理并行时的隐性假设。
* **测试与门禁先行**：各编写者在独立工作树中先依据冻结契约编写单元测试、密码学验签断言与故障注入用例，再编写业务实现。
* **编写与验证物理分离**：业务代码编写者与独立验证者（`verifier`）职责硬隔离；所有模块须通过自动化安全、性能、声学与基准评测门禁后方可合入主分支。

### 3.2 核心切分策略：无界面核心层与后端全链路先行，表现层待原型确认后置
鉴于视觉与交互原型尚未确认、商业配额参数（$Q_{\text{free}}, Q_{\text{plus}}, Q_{\text{pro}}$ 等）保持参数化待标定，工程实施按以下解耦边界推进：
* **先行阶段（工程基座初始化 + 无界面客户端核心与后端各服务全量并行实现）**：
  在客户端严格沿**「底层领域服务层（`Actor` / 加密存储 / 网络采集 / 流式混音核验引擎）」与「界面表现层（`ViewModel + SwiftUI View`）」的分界线**切分。先行完成全套跨端契约、iOS 无锁采集与硬件安全存储核心、流式 `SHA-256` 验签与多轨混音播放核心、区域独立 BFF 与 PAL 语音网关服务、AI 安全编排与在线流式门禁服务、以及离线基准评测套件。所有未标定参数统一从配置文件注入，不阻塞代码实现与验收。
* **后置阶段（新版交互原型评审确认 + 界面表现层对接与发布归档）**：
  待严格对齐 `docs/prd.md`（已剔除截图 OCR 等范围外要素）的交互原型完成评审确认后，再编写 `ViewModel`、`SwiftUI` 视图与系统分享扩展轻浮层界面，直接挂载至已通过全量自动化测试的底层领域服务协议，完成端到端 `XCUITest` 验收与发布构建。

---

## 四、实测环境基线、技术架构与工具链定案

### 4.1 本机实测环境基线
经本机只读核验确认，以下工具链均已就绪并满足 `docs/sdd.md` 规定的多语言技术栈构建需求：
* **基础与编排工具**：macOS (`arm64`)、`Git 2.54.0`、`GNU Make 3.81`、`GitHub CLI (gh 2.103.3)`、`jq 1.7.1`、`Docker 29.2.1`；
* **iOS 客户端工具链**：`Xcode 27.2`（含 `iOS Simulator`、`xctrace`、`xccov`、`xcresulttool`、`simctl`、`altool`、`agvtool`）、`Swift 6.4.2`、`xcrun swift-format 6.4.4`、`XcodeGen`、`SwiftLint 0.65.1`；
* **BFF 与 PAL 网关工具链（`TypeScript`）**：`Node.js v25.9.0`、`pnpm 12.18.0`、`wrangler 4.165.0`；
* **AI 安全编排引擎工具链（`Python`）**：`Python 3.15.0`、`uv 0.7.6`（项目级隔离管理 `FastAPI`、`Pydantic`、`grpcio`、`ruff`、`mypy`、`pytest`）；
* **数据与声学检测工具**：`SQLite 3.54.0`、`FFmpeg 8.1`（含 `ebur128` 响度测量与 `silencedetect` 静音检测滤镜）。

### 4.2 客户端与服务端架构模式定案（严格对齐 `docs/sdd.md`）
1. **iOS 客户端架构（强制前置登录门禁 + 模块化分层 MVVM + Actor 领域服务 + 非对称公钥信封无锁协同）**：
   * **全端前置强制登录与跨进程无锁投递**：iOS 客户端**严禁未登录状态进入主界面或试听样帖**（首屏强制完成注册或登录，集成一键 `Sign in with Apple`、账户配额账本依赖说明及设置内自助账号注销入口）；主程序将私钥、数据库主密钥、用户令牌与第三方平台登录 Cookie 锁入**主程序独占钥匙串访问组**（扩展进程无访问权限），**仅在本 App 账号已登录态下**导出收件箱公钥与就绪标记至 `App Groups`。未登录态触发 `ShareExtension` 时立即阻断网络抓取与 `Inbox` 信封落盘，引导唤起主程序完成完整注册登录后再执行抓取并写入正式播放队列；已登录态下 `ShareExtension`（内存硬上限 $\le 15\text{ MB}$，超时 $\le 2.5\text{ s}$，严禁加载 `WKWebView`）执行外链已校验公网 IP 绑定防重绑 SSRF 与第三方公开源直抓，读取收件箱公钥单向密封信封（`tmp_<uuid>.env` → `fsync` → 原子 `rename`），**严禁连接或打开主库 SQLite**，彻底消除后台播放期间跨进程文件锁引发的系统 `0xdead10cc` 强杀风险。
   * **硬件凭证隔离与按需单实例预取**：第三方平台登录凭证仅存本机系统 `Keychain`（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` 硬件绑定、禁止云同步、严禁出端或写入数据库）；`OnDemandWebKitExtractor` 仅在前台亮屏按需单实例预取后续 $N_{\text{pre}}$ 篇帖子（单帖上限 $C_{\text{batch}}$ 条评论），**收到退后台通知即刻销毁网页实例并清理网页缓存**，确保后台播放常驻运行内存 $\le M_{\text{bg\_ram}}$；外语口播视频由端侧本地语音识别提取 `VIDEO_TRANSCRIPT` 清洗单元随报文上行。
   * **全库静态加密、本地 LRU 复听缓存与密码学擦除**：本地持久化采用 `AES-256` 全库静态加密（`SQLCipher` 架构语义），由 `SecureStorageGovernor` 清理异常中断残片、在 `100 MB` 配额上限内按 LRU 留存已核销加密音频以支撑本机零成本复听、执行超期未收藏快照精简与 $D_{\text{db\_hwm}}$ 高水位增量页回收（总磁盘 $\le D_{\text{total}}$），并在登出/清数时执行密钥销毁擦除（`performCryptoShredding`）。
2. **服务端解耦与双区域物理隔离架构（`CN-Region` / `Global-Region`）**：
   * **区域独立 BFF 接入与 PAL 合成网关（`Node.js / TypeScript` + `Hono` + `Zod`）**：采用端口与适配器模式，负责 TLS 1.3 接入、设备证明与 Redis 时间窗 Nonce + `X-Payload-HMAC` 防重放校验、基于 `resume_cursor` 的弱网闪断无损续传、公私缓存域强制裁决、真实用户 UID 剥离映射一次性随机 `ephemeral_task_id`、$R_{\text{daily}}$ 频控与流式按 `1.0x` 物理时长分段核销状态机（复听免扣严格锚定既有存活音频缓存命中，销毁后重合成正常核销配额）、`SessionVoiceAssigner` 会话级整帖冲突图着色声线分配器（$K_{\text{voice}} \ge 4$，锁定同一作者全帖同音色且相邻零撞音）、`PUBLIC` 内容寻址共享缓存与 `PRIVATE` 会话派生密钥（`HKDF-SHA256` + `AES-256-GCM`，TTL $\le T_{\text{priv\_ttl}}$ 播完即毁）物理隔离、实时流式快轨（含 $T_{\text{hedge}}$ 预热连接池对冲切换）与 `PUBLIC` 域后台异步 `-16 LUFS` 归档慢轨、以及下行 SSE 流推送。
   * **AI 安全编排与在线门禁引擎（`Python / FastAPI`）**：采用强类型管道过滤器模式，通过内部双向认证接口（仅接收匿名 `ephemeral_task_id`）与 BFF 通信，**实施主帖 `POST_BODY` 前置并发快轨先行出声**（解除评论编排对首包延迟的串行阻塞），后台并发执行 128-bit 随机密码学边界封装、基于归一化字素簇香农熵的 `PriorityScore` 多语种有界重排、Tier 1/2/3 语种路由与 Tier 2 情绪收敛、同语种免译 Schema 禁正文输出与旁路原文绑定、跨语种独立低温度 `VerbatimTranslator` 与语义极性/反谐音引流回检、以及 `OnlineStreamingSanityGuard` 在线流式门禁（血缘断言、串场词实体溯源回退静态模板、区域出声前合规机审——主帖违规直接中止整帖、SSML 白名单声学清洗）。

### 4.3 开发调试阶段本地运行拓扑
开发与并发验收阶段**不依赖部署至远端云环境，不将业务代码打包进重量级容器反复重建**：
* **多代理并发单测与门禁验收（进程内免端口直调）**：`TypeScript` BFF（`Hono app.request()`）与 `Python` 编排引擎（`FastAPI TestClient` / 本地内存传输适配器）及内存态 Redis/存储模拟适配器直接在进程内串联调用，毫秒级完成全链路验证，多个 Swarm 工作树同时运行零端口冲突。
* **iOS 模拟器端到端流式联调**：本机原生直接启动 BFF（`wrangler dev --local` / 本地 Node 服务）与 `uv run` Python 编排进程（如需测试分布式 Redis 锁与 Nonce 防重放，可按需一键拉起本机轻量 Redis 实例）；iOS 模拟器通过宿主机回环地址 `127.0.0.1` 直连验证 SSE 流式接收、端侧 `SHA-256` 原文与音频摘要核验及多轨混音播放。

### 4.4 静态检查、全维度测试、打包与 CI 工具链矩阵

| 工程环节 | 定案工具组合 | 核心验证目标 |
| :--- | :--- | :--- |
| **代码静态检查与架构红线扫描** | iOS：`SwiftLint` + `xcrun swift-format` + Swift 6 严格并发<br>BFF：`Biome` + `tsc --noEmit`<br>AI 引擎：`uv run ruff` + `mypy --strict`<br>全仓：`scripts/lint-redlines.ts` | 阻断强制解包、`any` 与超复杂度代码；**静态拦截以下架构违规**：任何 OCR/截图缓存引入、`ShareExtension` 引入 `WebKit` 或连接 SQLite、Cookie 写入非 Keychain 存储、AI 引擎接收真实 UID、日志打印帖评正文 |
| **单元、密码学验签与模糊对抗测试** | iOS：`Swift Testing` + `XCTest`<br>BFF：`Vitest` + `Ajv` + `fast-check`<br>AI 引擎：`pytest` + `hypothesis` | 验证 `SHA-256` 原文/音频摘要硬断言、`PriorityScore` 边界数值稳定性（全零赞/无空格语种/老帖衰减）、防撞音分配器、防套利计量状态机及随机提示词注入/SSML 攻击拦截 |
| **端侧内存、性能与网络容错测试** | `XCTMemoryMetric` + `XCTClockMetric` + `xcrun xctrace` + 自定义 `URLProtocol` 故障桩 | 实测断言 `ShareExtension` 内存峰值 $\le 15\text{ MB}$、后台播放常驻内存 $\le M_{\text{bg\_ram}}$、DOM 清洗 $\le 120\text{ ms}$、外链防 SSRF 私有 IP 阻断、主备 TTS 对冲切换 $\le 50\text{ ms}$ 及无编排离线语音兜底 |
| **容量压测与声学信号物理实测** | `autocannon` + 系统 `ab` + `FFmpeg 8.1`（`ebur128` / `silencedetect`） | 验证 `100 QPS` 基线与分场景 TTFA P95 指标；对音频帧实测断言稳态响度 `-16 LUFS`、真峰值 $\le -1\text{ dBTP}$ 与 `200 / 350 / 550 ms` 停顿标尺 |
| **上线前门禁评测与打包持续集成** | `Golden Eval Runner` + `xccov` + `@vitest/coverage-v8`<br>打包：`agvtool` + `xcodebuild` + `altool` + `wrangler` + `Dockerfile`<br>流水线：`Makefile` + `.githooks/pre-commit` + `GitHub Actions` | 跑通 `docs/prd.md` 第 12 节全部上线前硬性验收门禁与 `docs/sdd.md` 第 9.2 节 P0 计数器零触发断言；未过门禁自动阻断提交与合入 |

---

## 五、规约体系与项目级轻量 Harness 设计

### 5.1 产品系统层结构化契约分层（存放于 `contracts/`）
严格对齐 `docs/sdd.md` 协议设计，按自底向上单向引用组织：
* **基础与参数策略层**：`domain_enums.schema.json`（语种分级、封闭情绪集、播报模式、缓存域、视频分流模式枚举）、`canonical_unit.schema.json`（主帖、评论与端侧视频口播转写单元、`clean_text`、`text_sha256`、回复置信度降级标记）、`runtime_params.schema.json`（集中声明第 2 节全部可调超参数与商业配额参数接口）；
* **端侧跨进程与安全存储层**：`inbox_envelope.schema.json`（`App Groups Inbox` 非对称公钥密封信封格式）、`encrypted_db_schema.sql`（主程序专属加密 SQLite 表结构，不含任何 Cookie 或截图表）；
* **端云流式通信与内部服务层**：`bff_streams_v2.openapi.yaml`（`GET /v2/onboarding/samples` 与 `POST /v2/streams/orchestrate` 统一强制 `Bearer` 登录令牌与 `home_region` 鉴权、上行请求与 `resume_cursor` 续传游标、HMAC 防重放请求头契约及下行 SSE `session_meta` / `video_chapter_directive` / `chapter_open` / `utterance_ready`（含 `MEDIA_NOTICE`）/ `metering_checkpoint` / `quota_exhausted_handover` 联合事件结构）、`internal_orchestrator.proto`（BFF 网关与 Python AI 编排引擎之间的匿名内部通信契约）；
* **领域服务协议层**：`ios/SharedKit/Protocols/*.swift`（先行核心层向后置界面层暴露的只读状态流与控制接口，确保后期挂载 UI 零返工）；
* **验收与监控门禁层**：`golden_eval_suite.schema.json` 与 `slo_gates_config.json`（对齐 `docs/prd.md` 第 12 节与 `docs/sdd.md` 第 9.2 节硬门禁阈值）。

### 5.2 AI 编程层规约与项目级轻量 Harness（存放于 `AGENTS.md`、`.agents/`、`scripts/harness/`）
遵循**「语法细节交由 Linter 强制执行，通用编程常识一律剔除，文字规约仅写架构边界、量纲后缀与反直觉高频陷阱」**原则，不重复开发底层调度框架，仅构建确定性门禁闭环：
* **分层认知边界规约（`AGENTS.md`）**：根目录 `/AGENTS.md` 规定权威文档优先级（`contracts/` & `docs/sdd.md` & `docs/prd.md`）、排他禁区、角色目录归属、跨端统一命名与**物理单位强制后缀规则**（凡涉及时间、字节、响度、偏移量的字段与变量必须以 `Ms`、`Sec`、`Hours`、`Bytes`、`Lufs`、`Dbtp` 结尾，杜绝单位换算缺陷）；各语言子目录 `AGENTS.md` 仅放置本模块反直觉避坑清单：
  * *iOS 避坑红线*：严禁 `ShareExtension` 打开 SQLite 防 `0xdead10cc`；严禁后台保留 `WKWebView` 防突破 $M_{\text{bg\_ram}}$；严禁后台静默轮询系统剪贴板；严禁跳过 `text_sha256` 与 `audio_sha256` 校验解码播放；严禁使用 `@unchecked Sendable` 绕过 Swift 6 并发检查或使用强制解包 `!`。
  * *BFF / PAL 避坑红线*：严禁信任客户端上报的 `client_cache_domain` 或离线免扣请求；严禁将真实用户 UID 传入内部编排请求或外部日志；严禁跨会话复用 `PRIVATE` 域音频切片。
  * *Python AI 编排避坑红线*：严禁在同语种 LLM 输出 Schema 中开放任何评论正文字段；严禁将未包裹随机密码学边界的帖评拼入提示词；严禁在无空格语种重排中使用空格分词计长或对零赞帖产生除零异常。
* **运行时生命周期物理拦截（`.agents/hooks.json` + `scripts/harness/`）**：
  * `PreToolUse` 事前阻断（`guard-pre-tool.mjs`）：依据 `.agents/specs/task_manifest.json` 校验每次文件写入路径与命令参数；业务编写者一旦尝试修改 `contracts/`、`ios/SharedKit/`、`eval/` 或非本人负责目录，或尝试执行 `--no-verify` 跳过钩子，直接返回 `{"decision": "deny"}` 硬阻断；
  * `PostToolUse` 即时检查（`check-post-edit.mjs`）：文件落盘后毫秒级检测排他禁区违规（如误引入 OCR、扩展误引 `WebKit`/`SQLite`、日志误打正文）并即时回传精确定位；
  * 精简诊断门禁（`run-gate.mjs`）：对 `xcodebuild`、`vitest`、`pytest` 的冗长输出执行降噪提炼，仅保留失败断言、文件行号与指标偏差供 AI 快速定位，并绑定 `.githooks/pre-commit` 阻止未通过测试的代码提交。

---

## 六、仓库物理目录骨架与独占写权限矩阵

```text
Post_Comments_Reader/
├── AGENTS.md                       # [初始化锁定] 全局规则、排他禁区、命名与物理单位后缀契约
├── Makefile                        # [初始化锁定] 统一构建、静态检查、测试与评测入口
├── docs/                           # [只读基准] prd.md (v2.6)、sdd.md (v2.7) 与本工程计划书
├── prototype/                      # [冻结挂起] 旧版未确认草案（严禁作为开发依据，待新版设计替换）
├── contracts/                      # [初始化锁定] 跨端 Schema、OpenAPI、内部 gRPC Proto 与加密库表契约
├── .agents/                        # [初始化锁定] hooks.json、specs 任务白名单清单与 skills 作业规程
├── scripts/
│   ├── lint-redlines.ts            # [初始化锁定] 架构禁区（禁OCR/禁扩展锁库/禁正文日志）静态扫描器
│   └── harness/                    # [初始化锁定] PreToolUse 阻断、PostToolUse 检查与构建日志降噪器
├── .github/workflows/              # [初始化锁定] ci.yml 与 release.yml 自动化流水线
├── ios/
│   ├── AGENTS.md                   # [初始化锁定] Swift 6 编码红线与端侧反直觉避坑规约
│   ├── project.yml                 # [初始化锁定] XcodeGen 工程声明文件
│   ├── .swiftlint.yml              # [初始化锁定] Swift 静态规则与复杂度阈值
│   ├── SharedKit/                  # [初始化锁定] 跨进程加密信封协议、全库加密存储、Keychain、SecureStorageGovernor 与服务协议
│   ├── IngestKit/                  # [独占写：ios-ingest] 防 SSRF 拦截器、按需单实例 WebKit 预取、确定性清洗与 SHA-256、血缘置信度、Chapter 0 VAD
│   ├── ShareExtension/             # [前阶段核心：ios-ingest / 后阶段界面：ios-ui] 零凭证抢抓与 Inbox 原子加密信封投递管道
│   └── App/
│       ├── AudioEngine/            # [独占写：ios-audio] SPKI/HMAC 流式客户端、双重 SHA-256 断言、AGC/限幅混音、硬件按键、无编排离线兜底、锁屏防窥网关
│       ├── Features/               # [后置阶段独占写：ios-ui] 待新版交互原型确认后实现的 ViewModel 与 SwiftUI 视图
│       └── AppShell/               # [后置阶段独占写：ios-ui] 应用生命周期与依赖装配入口
├── backend-bff/                    # [独占写：backend-bff] TypeScript Hono 区域网关、防重放鉴权、身份解耦、防套利计量状态机、PAL 防撞音与公私双域流式缓存
├── backend-orchestrator/           # [独占写：backend-ai] Python FastAPI 安全编排、PriorityScore 重排算子、Tier 路由、精译回检与 OnlineStreamingSanityGuard
└── eval/                           # [独占写：verifier] 对抗注入样本集、声学响度/停顿检测、公私隔离与 SHA-256 完整性硬门禁运行器
```

---

## 七、WBS 工作分解结构与阶段门禁清单

### 阶段 A：工程基座、分层契约与项目级 Harness 初始化（主工作区串行完成）
* **WBS-A1 版本控制与统一流水线基座**：初始化 Git 仓库、`.gitignore`、`.githooks/pre-commit`、`Makefile` 与 `.github/workflows/`。
* **WBS-A2 跨端契约与参数配置基座**：依据 `docs/prd.md` 与 `docs/sdd.md` 落盘 `contracts/` 全部 Schema、`POST /v2/streams/orchestrate` OpenAPI 契约、内部通信协议及参数化运行配置文件。
* **WBS-A3 项目级 Harness 与分层编码规约**：落盘根目录与各模块 `AGENTS.md`、`.agents/specs/task_manifest.json`、`.agents/skills/`、`.agents/hooks.json` 及 `scripts/harness/`、`scripts/lint-redlines.ts`。
* **WBS-A4 客户端 `SharedKit` 与服务端各工程骨架初始化**：完成 `ios/project.yml`、`.swiftlint.yml`、`ios/SharedKit/`（加密信封编解码、全库加密存储与密码学擦除 `SecureStorageGovernor`、Keychain 硬件隔离仓、上层调用 `Protocol`）、`backend-bff/` 与 `backend-orchestrator/`（`uv` 环境与端口抽象接口）初始化。
* **阶段放行门禁**：`PreToolUse` 路径越界硬阻断实测生效；`xcodegen` 模拟器工程构建、`SharedKit` 加密存储与擦除单测、`backend-bff` 与 `backend-orchestrator` 静态类型检查全部返回退出码 `0`，完成首个 Git 基准提交。

### 阶段 B：无界面核心业务层、后端各服务与独立门禁并发实现（Swarm 并行执行）
* **WBS-B1 iOS 安全采集与无锁预处理包（负责角色：`ios-ingest`）**：实现外链 DNS 解析校验后绑定连接端点防重绑 SSRF 与体积熔断拦截器、`ShareExtension` 本 App 登录态前置门禁（未登录阻断抓取与入队，引导回主程序完整完成注册登录后再入播放队列；已登录态零钥匙串凭证权限抢抓并向 `App Groups Inbox` 投递非对称公钥密封信封）、主程序 Inbox 单进程私钥解密消费器、前台按需单实例 `OnDemandWebKitExtractor`（退后台即刻销毁并清缓存）、端侧确定性控制符清洗与 $H_i$ `SHA-256` 生成、楼中楼置信度 $c_{\text{dom}} < \tau_{\text{lineage}}$ 降级平铺与纯图标记、视频 Chapter 0 纯音轨提取与端侧 VAD 及本地语音识别（`VIDEO_TRANSCRIPT`）分流。
  * *完成门禁*：扩展内存峰值 $\le 15\text{ MB}$ 且零 `WebKit` / 零 SQLite / 零主程序钥匙串组权限，未登录态触发分享零入队；后台内存受控于 $\le M_{\text{bg\_ram}}$；DOM 清洗耗时 $\le 120\text{ ms}$；防重绑 SSRF 阻断与公钥信封投递单测全绿。
* **WBS-B2 iOS 流式核验、多轨混音与盲操隐私核心包（负责角色：`ios-audio`）**：实现按账户归属区（`home_region`）固定绑定的 TLS 1.3 SPKI 证书固定与 HMAC 请求签名器、已登录态预置样帖鉴权直读验证（携带 `Bearer` 令牌与 `home_region`，零配额扣减）、带 `resume_cursor` 的 SSE 流式闪断续传客户端、播放前 `text_sha256` / `audio_sha256` 双重硬断言（失配即刻阻断并累加告警计数）、`10s` 动态预加载缓冲、Chapter 0 原声与提示音实时单遍 AGC + `-1 dBTP` 峰值限幅混音、精确停顿帧插入、硬件线控映射（含 $T_{\text{prev\_guard}}$ 三击分流与 `bookmarkCommand` 书签记录）、`quota_exhausted_handover` 中途配额耗尽无缝切离线语音软着陆、端侧离线与无编排兜底逻辑（含客户端无网直读预取库、无赞数/全零赞原序过滤截取前 $N_{\text{brief}}$ 条、未译非免译外语帖调用系统离线翻译或自动跳过顺延）及 `Lock-Screen Privacy Guard` 元数据脱敏网关。
  * *完成门禁*：篡改哈希样本阻断率 `100%`；弱网闪断续传、中途配额耗尽软着陆及外语帖离线防乱码跳过测试零崩溃不断流；锁屏隐私开启时敏感元数据零漏出。
* **WBS-B3 区域独立 BFF、防套利计量与 PAL 双域合成网关包（负责角色：`backend-bff`）**：实现 `CN-Region` / `Global-Region` 隔离配置与全业务端点（含 `GET /v2/onboarding/samples` 与 `POST /v2/streams/orchestrate`）强制 `Bearer` 及 `home_region` 令牌签名强校验、分档位偏好权限控制（全档位放行 `BRIEF / STANDARD`，仅 `Pro` 放行 `DEEP`）、HMAC + Nonce 防重放鉴权与 `resume_cursor` 续推恢复、公私缓存域强制裁决器、真实 UID 剥离与 `ephemeral_task_id` 映射、$R_{\text{daily}}$ 频控与流式按 `1.0x` 分段核销状态机（含中途配额归零下发 `quota_exhausted_handover` 软着陆信令、复听免扣严格绑定既有存活音频命中、销毁后重合成正常核销配额）、`SessionVoiceAssigner` 整帖冲突图着色声线分配器、`PUBLIC` 内容寻址缓存与 `PRIVATE` 会话派生密钥加密限时即毁缓存、流式快轨（含 $T_{\text{hedge}}$ 对冲切换）与后台 `-16 LUFS` 归档慢轨、深度合成标识与 GDPR 级联擦除编排器。
  * *完成门禁*：`Vitest` 单测、`Ajv` 流式事件契约校验、跨账号访问 `PRIVATE` 域阻断测试（跨用户命中 `= 0`）、同一作者全帖音色一致率 `= 100%` 且相邻发言人撞音率 `= 0%`、销毁后重合成防套利测试及 `100 QPS` 压测全绿。
* **WBS-B4 AI 安全编排、主帖并发快轨与在线流式门禁包（负责角色：`backend-ai`）**：实现匿名内部编排服务、**主帖 `POST_BODY` 前置并发快轨先行出声**、128-bit 动态随机密码学边界封装、基于归一化字素簇香农熵的多语种有界确定性重排算子 `PriorityScore`（防全零赞除零、消除压缩头与 UTF-8 前缀偏差、MMR 异质度、有界时间半衰及结构化偏好映射）、Tier 1/2/3 语种路由（Tier 3 强制拦截原音覆盖、Tier 2 情绪强制收敛 `NEUTRAL`）、同语种禁正文 Schema 与旁路绑定、跨语种独立低温度 `VerbatimTranslator` 与极性/反谐音引流回检、以及 `OnlineStreamingSanityGuard` 在线流式门禁（血缘断言、串场词溯源回退安全模板、区域出声前合规机审——主帖违规直接中止整帖、SSML 与超长静音/时长截断保护）。
  * *完成门禁*：`pytest` 严苛模式、`mypy --strict`、`hypothesis` 数值边界与间接提示词注入攻击测试（排序操纵、串场词投毒、翻译翻转、SSML 注入拦截率 `100%`）全绿。
* **WBS-B5 基准评测门禁与独立跨模块审计包（负责角色：`verifier`）**：构建覆盖公开源、登录源、跨语种、无空格语种、老帖与对抗注入攻击的基准评测集与运行器，调用 `FFmpeg` 验证 `-16 LUFS` / $\le -1\text{ dBTP}$ 与停顿标尺，审计全部编写者分支并执行端云集成回归。
  * *完成门禁*：`docs/prd.md` 第 12 节全部上线前硬性验收门禁与 `docs/sdd.md` 第 9.2 节 P0 安全计数器（指纹失配、私有缓存越权、真实身份泄漏、凭证落盘普通库）全量通过。

### 阶段 C：新版交互原型评审确认、表现层对接与发布交付（后置阶段）
* **WBS-C1 交互原型重构与商业配额参数标定**：依据 `docs/prd.md` 重构并评审确认交互原型（移除旧版截图 OCR、平台风控提示与免登开箱模式；确立 iOS 严禁未登录进入的首屏强制登录门禁、账户配额账本说明、一键 `Sign in with Apple`、设置内自助账号注销入口、未登录触发分享先认证后入队引导、原文/译文对照、书签、Tier 3 置灰兜底、锁屏隐私模式及深度合成标识），注入精算确认的商业配额参数。
* **WBS-C2 客户端界面表现层与分享扩展浮层实现（负责角色：`ios-ui`）**：基于确认冻结的新版原型与 `SharedKit` 服务协议，实现首屏强制认证页、主界面 `ViewModel`、`SwiftUI` 视图与系统分享面板轻浮层（含未登录态引导唤起主程序完成完整注册登录后再入播放队列闭环），完成与本地后端各服务的模拟器全链路联调。
* **WBS-C3 界面自动化验收与生产构建归档**：执行 `XCUITest` 全路径回归，完成 iOS 签名归档与后端双区域部署包构建验证。

---

## 八、Swarm 多智能体分发、模型配置与看板协作协议

### 8.1 角色编制与跨配额池异构模型分配
阶段 B 启动并发实现时，按物理目录严格隔离拉起以下专职代理：

| 角色标识 | 工作区模式 | 独占可写目录 | 推荐模型配置 | 配置依据 |
| :--- | :--- | :--- | :--- | :--- |
| `coordinator` | 主工作区 | 仅维护契约基座与执行分支合入（不直接编写业务模块） | `Orchestrator (Carbon)` 或 `Gemini 4 Carbon (High)` | 专职调度派单、契约变更裁决与主分支集成，保持短回合高响应 |
| `ios-ingest` | `share` 独立工作树 | `ios/IngestKit/`、`ios/ShareExtension/` | `Gemini 4 Carbon (High)` | 处理防 SSRF Socket 校验、原子加密信封与按需 WebKit 内存边界 |
| `ios-audio` | `share` 独立工作树 | `ios/App/AudioEngine/` | `Gemini 4 Carbon (High)` | 处理 Swift 6 严格并发、双重哈希硬断言与实时多轨混音状态机 |
| `backend-bff` | `share` 独立工作树 | `backend-bff/` | `Claude Sonnet 5.5 (High)` 或 `Gemini 4 Carbon (High)` | 处理防重放鉴权、公私双域加密缓存、对冲切换与防套利计量状态机 |
| `backend-ai` | `share` 独立工作树 | `backend-orchestrator/` | `Gemini 4 Carbon (High)` 或 `Claude Sonnet 5.5 (High)` | 处理 `PriorityScore` 数学边界、抗间接注入封装与在线流式门禁 |
| `verifier` | `inherit`（业务只读） | `eval/`（对 `ios/`、`backend-*`、`contracts/` 严禁写入） | `Claude Opus 5.5 (High)` | **异构模型交叉审计 + 独立配额池分流**，严格对照 `prd.md` 与 `sdd.md` 执行黑盒与白盒双重验收 |
| `monitor` | `inherit`（只读） | 无文件写权限 | `Gemini 3.8 Flash (Low)` | 巡检看板异常停滞并唤醒对应责任方，单轮消耗最低 |

### 8.2 看板通信与合入流转状态机
1. **点对点精准唤醒与序号引用**：休眠代理仅响应 `@角色名` 点名；引用历史讨论或提审记录一律使用看板消息序号（如 `#序号`），严禁粘贴冗长源码或原始构建日志。
2. **标准闭环流转标签**：
   * 编写者在自身 `share` 工作树内完成测试先行实现、通过本地 `make harness-verify` 并执行 `git commit` 后，发帖：`@verifier [ready-for-review] 任务号 | 分支提交哈希 | 自检实测摘要`；
   * `verifier` 拉取审查并执行门禁：若存在违规或未过用例，发帖 `@对应编写者 [changes-requested] 失败项定位与复现摘要`（严禁验证者直接修改业务目录）；若全部门禁通过，发帖 `@coordinator [verified] 引用 #序号 | 门禁指标实测报告`；
   * 若编写者发现 `contracts/` 或 `SharedKit` 协议需调整，严禁越权修改，须发帖 `@coordinator [contract-request] 原因与建议结构` 并等待协调者统一更新基座。
3. **安全合并与资源回收**：协调者收到 `[verified]` 后，先在主工作区将已验证分支合并入 `main` 分支并运行跨服务集成回归；确认全部代码已安全落入主分支后，方可在阶段收尾时回收临时工作树。
