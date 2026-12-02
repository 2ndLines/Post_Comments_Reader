# Post&Comments Reader 全栈架构融合与分阶段工程改造计划

> **2026-12-01 Web UI 决策同步**：本计划为 2026-11-26 制定之收敛计划，具体历史任务步骤保留原貌。Web 端共享组件库（`packages/ui`、`apps/admin-web`、`apps/testbench/web`）已于 2026-12-01 由 `docs/adr/0014-web-ui-antd.md`（D-C）更新为 **`Ant Design 6`（`@pcr/ui` 封装，含内置 `Form` 与 `Table`）+ `Tailwind CSS v4` 布局层**（不引入 Refine、`react-hook-form`，不再新增 shadcn / Radix 原语）。凡与 `docs/arch/07-tech-selection-and-architecture.md` 及已采纳 ADR 冲突之处，以 07 与对应 ADR 为准。
>
> **执行规程声明**：各阶段任务须遵循测试驱动开发（TDD）与目录隔离纪律执行。每项任务均以可勾选复选框（`- [ ]`）追踪，完成代码与测试并通过对应自动化门禁后独立提交本地 Git 记录（严禁使用 `--no-verify`）。

* **计划目标**：在不中断现有自动化回归门禁的前提下，将项目从“TypeScript + Python 双栈及本地磁盘 JSON 存储过渡态”平滑演进至已确认的“全 TypeScript 单仓契约驱动、云原生双域存储与统一额度池结算、纯净生产网关与分层测试台架、签名配置包管理后台、以及 `iOS 18.0+` 国内外双独立安装包”目标架构。
* **核心架构路径**：建立根目录 `pnpm workspaces + Turborepo` 单一代码仓库，以 `Zod` 为唯一契约源自动生成 OpenAPI 与 Swift 接口代码；后端合并为 `Node.js LTS + Hono + Zod + Drizzle ORM` 统一工程，按启动角色分离纯净客户端网关（`bff`）、受限数据库权限管理端（`admin-api`）与预发/本机测试运行器（`testbench-runner`）；客户端升级至 `iOS 18.0+` 并按区域拆分为两个独立 Bundle ID 构建目标。
* **关键技术栈**：`Swift 6`、`SwiftUI`（`iOS 18.0+`）、`GRDB + SQLCipher`、`AVAudioEngine`、`TranslationSession`；`Node.js LTS`、`TypeScript`（strict）、`Hono`、`Zod`、`Drizzle ORM`、`PostgreSQL 16/17`、`Redis 7`、兼容 S3 协议区域对象存储（国内阿里云 OSS / 海外 Cloudflare R2 或 AWS S3）、区域 KMS、`FFmpeg`；`React 19`、`Vite`、`Ant Design 6`（`@pcr/ui` 封装，2026-12-01 `ADR 0014` 替代原 `shadcn/ui` 与 `TanStack Table`）、`Tailwind CSS v4`（仅布局与专用可视化）、`promptfoo`、`Vitest`。
* **关联上位规格**：`docs/sdd.md`、`docs/backend_system_design.md`、`docs/deployment_and_docker_spec.md`、`admin-console/docs/admin_sdd.md`、`docs/prd/prd.md`、`docs/prd/prd-admin-console.md`、`docs/prd/prd-testbench.md`、`docs/prd/prd-ios.md`。

---

## 一、管辖边界、全局固定约束与符号规范

### 1.1 管辖边界声明（In-Scope & Out-of-Scope）

* **主管收录范围（In-Scope）**：
  * 既有权威规格文档的冲突消解清单与废弃过渡代码的清理范围；
  * 单仓（Monorepo）目录重组映射、共享包依赖边界与跨端契约代码自动生成流水线；
  * 核心后端全 TypeScript 收敛、P0/P1 历史缺陷修复、云原生持久化与统一额度池结算改造任务拆解；
  * 正式网关剥离调试路由、研发测试台架分层模式（本机实验态 vs 预发门禁态）与管理后台架构重构任务拆解；
  * `iOS 18.0+` 基线升级、国内外双独立安装包拆分、端侧钥匙串凭证闭环与系统原生离线翻译接入任务拆解；
  * 各阶段文件级接口签名、先行失败测试用例、最小实现边界与准出验收命令。
* **绝对排他范围（Out-of-Scope）**：
  * 订阅档位具体商业定价数值、各档位赠送点数常数与厂商商业采购合同谈判：归口《商业化精算与配额配置表》并通过版本化配置文件注入；
  * 客户端具体像素级视觉排版与动效参数：归口 `docs/ios_ui_freeze.md` 与冻结原型 `prototype/ios-app/`；
  * **全栈绝对禁区（触碰即阻断合入）**：严禁引入手机截图上传与光学字符识别（OCR）；严禁改写同语种免译路径（`SAME_LANG_VERBATIM`）原帖与评论正文；严禁面向正式客户端契约开放自由文本提示词字段；严禁建设热榜或展示点赞、收藏、浏览、排名、楼层顺位文案；严禁第三方平台登录 Cookie 出端或在任何日志、异常与监控中记录正文原文、原始外链、明文密钥或真实用户身份。

### 1.2 全局固定工程约束（Global Constraints）

以下约束贯穿全部实施任务，所有编写者与验证者在每个任务中必须无条件遵守：

* **客户端基线与双包物理隔离**：iOS 最低部署目标锁定为 `iOS 18.0`；构建目标拆分为中国大陆专版（`com.pcr.app.cn`，编译期彻底剔除 Firebase 等境外依赖，固定国内网关域名与算法备案公示）与国际版（`com.pcr.app`，固定海外网关域名）。
* **统一额度池与公共缓存计费规则**：底层模型调用按厂商原始计价口径（输入/输出 Token、万字符、语音 Token、音频毫秒）记录真实用量与微单位成本；用户侧统一以整数毫点（`*_mc`，`1` 点 `= 1000` 毫点）原子核销。本人已结算复听与官方静态样帖零扣点；**跨账号命中有效公共音频缓存（`PUBLIC`）时，免扣未实际执行的文本编排与翻译点数，仅按当前账户档位的语音合成费率扣减点数（底层厂商调用次数与算力成本记为 `0`，受配置项 `charge_shared_cache_hit` 控制）**。
* **纯净生产网关与调用来源硬编码隔离**：正式 `bff` 进程在任何环境下均不再注册 `/v2/ops/*` 研发调试路由；所有进入编排层与模型基座的调用必须由服务端入口硬编码注入封闭枚举 `caller_source`，严禁读取客户端请求头或请求体自报来源。
* **配置即代码与单人多角色安全审批**：共享配置（提示词、路由表、音色增益表、费率表、站点规则、白名单）统一在 Git 仓库 `config/` 维护，经预发测试台架门禁签发加密证明（`JWS`）后打包为 `Ed25519` 签名配置包；管理后台禁止在线编辑配置内容，仅执行按比例灰度发布、回滚与限时运行时应急开关切换；高危操作采用“日常只读角色 + 切换高权限角色及写操作前强制硬件通行密钥（`Passkey`）二次验证 + 必填原因 + 只追加审计 + 独立通道告警”（保留双人异人复核配置开关 `require_maker_checker`）。
* **测试台架双环境权限分层**：`testbench-runner` 在 `APP_ENV=local` 下开放提示词在线修改对比、自动进化与草稿密钥试听（支持导出落盘至 `config/`）；在 `APP_ENV=staging` 下强制锁定只读 Git 配置与样本库、执行三级花费硬熔断并签发门禁证明。
* **命名、物理量纲后缀与静态复杂度铁律**：全栈复用 `contracts` 同名领域术语；数据库列与 JSON 持久化字段按模块契约统一规范，TypeScript 与 Swift 属性使用 `camelCase`；**所有涉及时间、容量、偏移、响度与额度的字段及参数必须携带显式物理单位后缀（`Ms` / `_ms`、`Sec` / `_sec`、`Hours` / `_hours`、`Bytes` / `_bytes`、`Lufs` / `_lufs`、`Dbtp` / `_dbtp`、`Mc` / `_mc`）**；单函数认知复杂度严格控制在 `<= 10`（Biome 上限 `<= 12`），严禁 `any`、非空断言 `!` 与 `@ts-ignore`；自测严禁占用常驻端口 `8787`、`8788`、`5178`、`5179`。

### 1.3 自定义符号与未标定参数接口说明

本计划引用的运行期阈值与商业参数均保持参数化配置形态，严禁在业务源码中固化为硬编码常量：

| 符号代号 | 物理或工程含义 | 量纲与约束形态 | 权威归口规范 |
| :--- | :--- | :--- | :--- |
| $H_{\text{unit}}$ | 单个文本单元经确定性清洗后的字节长度前缀完整性指纹 | `SHA-256` 小写十六进制摘要（`lp(unit_id) \|\| lp(author_id) \|\| lp(clean_text)`） | `packages/canonical-spec/SPEC.md` |
| $H_{\text{acct}}$ | 账号单向不可逆作用域隔离哈希（`account_scope_hash`） | `SHA-256` 十六进制摘要，禁止反推明文 `user_id` | `docs/backend_system_design.md` |
| $W_{\text{ahead\_sec}}, N_{\text{ahead\_max}}$ | 单轮 `SSE` 滑动窗口允许超前合成的最大累计音频时长与最大句数 | 正整数秒（`_sec`）/ 正整数句 | `config/runtime.yaml` |
| $W_{\text{low\_water\_sec}}$ | 客户端本地待播缓冲触发续拉下一窗口的低水位时长阈值 | 正整数秒（`_sec`），$0 < W_{\text{low\_water\_sec}} < W_{\text{ahead\_sec}}$ | `config/runtime.yaml` |
| $T_{\text{pause\_abort\_sec}}$ | 客户端进入暂停态后主动断开流连接的超时阈值 | 正整数秒（`_sec`） | `config/runtime.yaml` |
| $T_{\text{hedge\_ms}}, T_{\text{tts\_timeout\_ms}}$ | 主线语音合成触发备用对冲延迟与单次调用超时上限 | 正整数毫秒（`_ms`），$0 < T_{\text{hedge\_ms}} < T_{\text{tts\_timeout\_ms}}$ | `config/routing/` |
| $G_{\text{voice\_db}}, L_{\text{target\_lufs}}, P_{\text{peak\_dbtp}}$ | 音色离线标定固定增益、整篇验收目标响度与在线真峰值上限 | 分贝（`dB`）/ 响度（`LUFS`）/ 真峰值（`dBTP`） | `config/voices/` |
| $T_{\text{pub\_ttl\_hours}}, T_{\text{priv\_ttl\_hours}}$ | 公共共享域与私有加密独享域缓存最大存活时长 | 正整数小时（`_hours`） | `config/privacy.yaml` |
| $Q_{\text{pool\_mc}}, R_{\text{daily}}$ | 账户统一额度池当前可用毫点余额与单日公平使用调用次数上限 | 整数毫点（`_mc`）/ 正整数次 | `config/quotas.yaml` |
| $C_{\text{comp\_max\_mc}}, C_{\text{comp\_daily\_mc}}$ | 管理后台单笔额度补偿毫点上限与单管理员单日累计补偿毫点上限 | 正整数毫点（`_mc`） | `config/quotas.yaml` |
| $T_{\text{reauth\_sec}}, T_{\text{flag\_max\_hours}}$ | 管理后台敏感操作通行密钥重验有效窗口与运行时应急开关最大有效时长 | 正整数秒（`_sec`）/ 正整数小时（`_hours`） | `config/ops.yaml` |
| $T_{\text{flag\_apply\_sec}}, T_{\text{purge\_min}}$ | 运行时应急开关全实例生效时限与违规公共缓存全区禁读下架时限 | 正整数秒（`_sec`）/ 正整数分钟（`_min`） | `config/ops.yaml` |
| $B_{\text{run\_micros}}, B_{\text{suite\_micros}}, B_{\text{day\_micros}}$ | 测试台架单次运行、单次套件与单区单日真实厂商调用微单位预算上限 | 正整数货币微单位（`_micros`） | `evals/suites.yaml` |

### 1.4 重点防御边界与隐蔽故障核验清单（Review Focus）

以下高风险边界场景必须在对应任务的自动化测试中显式构造反例并锁定断言：

* **拼接边界哈希碰撞（归属 `Task 1.3`）**：当 `{unitId: "ab", authorId: "c", cleanText: "x"}` 与 `{unitId: "a", authorId: "bc", cleanText: "x"}` 输入哈希器时，无长度前缀拼接会产生完全相同的摘要；必须断言 `uint32_be` 长度前缀编码在 TypeScript 与 Swift 双端输出互异且双端完全一致的摘要。
* **断线重连与多端并发续拉竞态（归属 `Task 2.4`）**：旧连接尚未完全销毁时客户端发起携带旧 `demandRevision` 或已终态（`quota_exhausted`）游标的续拉请求；必须断言服务端返回 `409 REVISION_CONFLICT` 或仅重发离线接力事件，上游语音合成额外调用次数严格为 `0`。
* **跨账号命中公共缓存的双层记账分离（归属 `Task 2.4`）**：用户 B 命中用户 A 先前触发生成的 `PUBLIC` 音频切片时，必须断言文本编排与翻译扣点为 `0`、语音按用户 B 档位费率扣减 `deltaMc`、且底层 `vendor_usage` 新增真实厂商成本严格为 `0`；当配置 `charge_shared_cache_hit = false` 时用户侧扣点同步变为 `0`。
* **单人多角色后台超时越权与补偿超限（归属 `Task 4.1`）**：管理员切换至 `ops` 角色后等待超过 $T_{\text{reauth\_sec}}$ 再提交补偿，或当日累计补偿超出 $C_{\text{comp\_daily\_mc}}$；必须断言服务端分别阻断并返回 `401 ADMIN_REAUTH_REQUIRED` 与 `422 COMPENSATION_CAP_EXCEEDED`，且 `admin_limited` 数据库账号查询加密正文列直接报错拒绝。
* **国区安装包残留境外组件与网页容器落盘泄漏（归属 `Task 5.1`、`Task 5.2`）**：检查 `com.pcr.app.cn` 编译链接表与符号表，断言零 `FirebaseCrashlytics` 符号残留；模拟 `WKWebView` 登录第三方站点后退入后台，扫描沙盒 `Library/WebKit` 与 `Cookies` 目录断言零持久化凭证残留且内存回落至上限以内。

---

## 二、目标单仓文件结构映射（Target Monorepo Layout）

在不破坏既有 Git 历史的前提下，分阶段收敛至以下清晰职责边界目录：

```text
Post_Comments_Reader/
├── package.json / pnpm-workspace.yaml / turbo.json / biome.json
├── config/                         # 版本化共享配置源（提示词、路由、音色增益、费率、白名单、站点规则、合规公示）
├── packages/
│   ├── tooling/                    # 共享 tsconfig、biome 与 vitest 预设
│   ├── canonical-spec/             # 清洗规范、uint32_be 长度前缀 SHA-256 与跨端黄金测试向量 JSON
│   ├── contracts/                  # Zod 权威契约源（公共 API、SSE 事件、Admin API、Testbench API）及 OpenAPI 生成器
│   ├── config-schema/              # config/ 目录 YAML/JSON 校验与 Ed25519 配置包签名/验签工具
│   └── ui/                         # 管理后台与测试台架共用的 React 19 + Ant Design 6（@pcr/ui 封装，ADR 0014 替代原 shadcn + TanStack Table）+ Tailwind v4 布局层组件库
├── apps/
│   ├── server/                     # 全 TypeScript 统一服务端（入口按角色分离：bff.ts / admin-api.ts；导出 ./pipeline 纯流水线）
│   ├── admin-web/                  # 区域管理后台 SPA（重构自 admin-console/web，复用 packages/ui 与 contracts）
│   ├── testbench/                  # 分层研发测试台架（runner/ 独立服务进程 + web/ 前端，演进自 tools/workbench 与 eval）
│   └── ios/                        # iOS 18.0+ 双 Bundle ID 原生工程（演进自 ios/，消费生成的 OpenAPI 与黄金向量）
└── evals/                          # promptfoo 配置、必败反例集、站点快照与门禁阈值定义
```

> **平滑迁移原则**：在 `Phase 1` 至 `Phase 3` 期间，保留根 `Makefile` 既有命令别名兼容，待新单仓包完成全量黑盒主线验收后再移除旧目录（`backend-orchestrator/`、`backend-bff/python/`、旧本地 JSON 适配器），确保任意时刻主分支可编译、可测试。

---

## 三、分阶段实施计划与任务拆解

### 阶段一：权威规格对齐、止损清理与单仓契约基座（Phase 1）

#### Task 1.1：权威规格同步修订与废弃 Python BFF 过渡目录清理

**涉及文件：**
- Modify: `docs/sdd.md`
- Modify: `docs/backend_system_design.md`
- Modify: `admin-console/docs/admin_sdd.md`
- Modify: `docs/deployment_and_docker_spec.md`
- Modify: `docs/superpowers/plans/2026-11-25-python-bff-migration.md`（标记废弃归档说明）
- Delete: `backend-bff/python/`、`eval/verify_python_bff_stream.py`

**接口与边界契约：**
- Produces: 消除多份规格文档冲突后的唯一权威设计基线（锁定 `iOS 18.0+`、双 Bundle ID、跨账号公共缓存语音扣点、剥离正式网关 `/v2/ops/*`、单人多角色 `Passkey` 重验及配置包签名机制）。

- [x] **Step 1：编写红线与目录残留校验断言**
  在 `scripts/verify-module-inventory.mjs`（或配套单测）新增断言：`backend-bff/python` 目录不存在，且规格文档中不再包含正式生产环境开放 `/v2/ops/*` 或 `backend-bff` 迁移至 Python 的有效指令。
- [x] **Step 2：运行检查确认当前因存在残留目录而失败**
  Run: `node scripts/verify-module-inventory.mjs`
  Expected: FAIL（检测到 `backend-bff/python/` 仍存在）。
- [x] **Step 3：清理废弃过渡代码并同步刷新规格文档**
  删除 `backend-bff/python/` 与 `eval/verify_python_bff_stream.py`；按第 `1.2` 节全局固定约束更新 `docs/sdd.md`、`docs/backend_system_design.md`、`admin-console/docs/admin_sdd.md` 与 `docs/deployment_and_docker_spec.md`。
- [x] **Step 4：运行全量静态红线与既有 TypeScript BFF 测试验证零回归**
  Run: `make lint-redlines && make lint-bff && make test-bff`
  Expected: PASS（退出码 `0`）。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add -A docs/ admin-console/docs/ backend-bff/ eval/ scripts/
  git commit -m "chore(arch): archive python-bff experiment and align specs with converged baseline"
  ```

---

#### Task 1.2：根目录 `pnpm workspaces + Turborepo` 单仓初始化与共享工具链收口

**涉及文件：**
- Create: `package.json`、`pnpm-workspace.yaml`、`turbo.json`、`biome.json`
- Create: `packages/tooling/tsconfig.base.json`、`packages/tooling/vitest.shared.ts`
- Modify: `backend-bff/package.json`、`admin-console/package.json`、`admin-console/server/package.json`、`admin-console/web/package.json`、`tools/workbench/web/package.json`、`Makefile`

**接口与边界契约：**
- Produces: 根目录统一包管理工作区（锁定同一套 `typescript`、`vite`、`@biomejs/biome`、`vitest`、`zod` 版本），暴露根级 `pnpm verify`（串联 lint + typecheck + unit test）。

- [x] **Step 1：编写工作区依赖版本一致性校验测试**
  创建 `scripts/check-workspace-deps.test.mjs`，断言所有工作区子包的 `typescript`、`zod`、`@biomejs/biome` 版本完全一致且只存在根目录唯一 `pnpm-lock.yaml`。
- [x] **Step 2：运行测试确认当前多锁文件与版本分裂失败**
  Run: `node --test scripts/check-workspace-deps.test.mjs`
  Expected: FAIL（子目录存在独立 `pnpm-lock.yaml` 且 TS/Vite 版本不一致）。
- [x] **Step 3：配置根工作区、抽取 `packages/tooling` 并合并锁文件**
  建立 `pnpm-workspace.yaml` 纳入 `packages/*`、`backend-bff`、`admin-console/*`、`tools/workbench/web`（及后续 `apps/*`）；统一依赖版本，移除子目录冗余锁文件，配置 `turbo.json` 任务拓扑。
- [x] **Step 4：执行工作区依赖测试与全仓既有校验**
  Run: `node --test scripts/check-workspace-deps.test.mjs && pnpm verify`
  Expected: PASS（全子包 lint、typecheck、单测全部通过）。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json biome.json packages/tooling/ backend-bff/ admin-console/ tools/workbench/web/ Makefile scripts/
  git commit -m "build(monorepo): unify pnpm workspace, lockfile, and shared typescript tooling"
  ```

---

#### Task 1.3：`packages/canonical-spec` 长度前缀指纹向量与 `packages/contracts` 单一契约生成流水线

**涉及文件：**
- Create: `packages/canonical-spec/SPEC.md`、`packages/canonical-spec/vectors/golden-vectors.json`
- Create: `packages/canonical-spec/src/clean.ts`、`packages/canonical-spec/src/hash.ts`、`packages/canonical-spec/tests/vectors.test.ts`
- Create: `packages/contracts/src/index.ts`、`packages/contracts/src/streams.ts`、`packages/contracts/src/admin.ts`、`packages/contracts/src/testbench.ts`、`packages/contracts/src/codegen.ts`、`packages/contracts/tests/codegen-sync.test.ts`
- Create: `packages/config-schema/src/bundle-sign.ts`、`packages/config-schema/tests/bundle-sign.test.ts`
- Modify: `ios/SharedKit/Security/`（新增读取 `golden-vectors.json` 的 Swift 侧一致性单测 `ios/Tests/SharedKitTests/CanonicalSpecVectorTests.swift`）

**接口与边界契约：**
- Produces:
  - `cleanCanonicalText(rawText: string): string`（HTML 实体解码、NFC 归一化、剔除控制符与双向覆盖符、保留合法 Emoji ZWJ 序列）；
  - `computeUnitHashV2(input: { unitId: string; authorId: string; cleanText: string }): string`（采用 `SHA256(uint32_be(len) || utf8_bytes)` 编码）；
  - `signConfigBundle(payload: ConfigBundlePayload, privateKeyPem: string): SignedBundle` 与 `verifyConfigBundle(bundle: SignedBundle, publicKeysPem: string[]): ConfigBundlePayload`；
  - `pnpm contracts:gen` 自动生成 OpenAPI 规范与 Swift 契约模型并支持 CI 零差异检查。

- [x] **Step 1：编写长度前缀防碰撞测试、配置包签名篡改测试与双端黄金向量失败测试**
  在 `packages/canonical-spec/tests/vectors.test.ts` 与 `ios/Tests/SharedKitTests/CanonicalSpecVectorTests.swift` 中加入 `{unitId: "ab", authorId: "c", cleanText: "x"}` vs `{unitId: "a", authorId: "bc", cleanText: "x"}` 不碰撞断言，以及 CJK、Emoji ZWJ、Bidi 控制符、零宽字符向量断言。
- [x] **Step 2：运行 TS 与 iOS 单测确认失败**
  Run: `pnpm --filter @pcr/canonical-spec test && make test-ios`
  Expected: FAIL（`computeUnitHashV2` 尚未实现）。
- [x] **Step 3：实现双端确定性清洗与长度前缀哈希、`Zod` 契约生成器及 `Ed25519` 配置包验签器**
  按单一职责编写纯函数实现（每个函数复杂度 `<= 10`），输出 `contracts/` 生成产物并确保 `pnpm contracts:check` 可校验工作区无未同步手改。
- [x] **Step 4：运行双端黄金向量、契约同步检查与配置包验签测试**
  Run: `pnpm --filter @pcr/canonical-spec test && pnpm --filter @pcr/contracts test && pnpm --filter @pcr/config-schema test && make test-ios`
  Expected: PASS（TS 与 Swift 对全部黄金测试向量产出 100% 相同摘要）。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add packages/canonical-spec/ packages/contracts/ packages/config-schema/ contracts/ ios/
  git commit -m "feat(contracts): add length-prefixed canonical hash vectors, zod codegen, and config bundle signing"
  ```

---

### 阶段二：核心后端全 TypeScript 合并、历史缺陷清零与云原生数据账本底座（Phase 2）

#### Task 2.1：既有后端代码评审 P0/P1 安全与一致性缺陷闭环

**涉及文件：**
- Modify: `backend-bff/src/server.ts`、`backend-bff/src/index.ts`、`backend-bff/src/adapters/local/oidc-jwks.ts`
- Modify: `backend-bff/src/pipeline/stream-session.ts`、`backend-bff/src/adapters/local/persistent-user-workspace-store.ts`、`backend-bff/src/adapters/local/persistent-quota-ledger.ts`
- Modify: `docker-compose.yml`
- Test: `backend-bff/tests/security-fail-closed.test.ts`、`backend-bff/tests/stream-consistency-fixes.test.ts`

**接口与边界契约：**
- Consumes: `@pcr/contracts` 流式协议与错误码定义。
- Produces:
  - `validateProductionStartupEnv(env: NodeJS.ProcessEnv): ValidatedServerConfig`（当 `NODE_ENV === "production"` 且开启调试开关、关闭 `OIDC` 验签或缺失区域主密钥时直接抛出启动阻断异常）；
  - 私有域音频禁入明文工作区、配额耗尽终态锁死防续传重入、免费与付费账期跨月自动幂等重置、暖缓存 `startUnitId` 精确裁剪（保留 `session_meta` 与所属 `chapter_open`）、公共音频缓存键前置绑定真实 `providerId` 与 `resolvedVoiceId`、样帖接口强制 `Bearer` 与 `homeRegion` 鉴权对齐。

- [x] **Step 1：针对每项 P0/P1 缺陷编写复现失败测试**
  在 `security-fail-closed.test.ts` 与 `stream-consistency-fixes.test.ts` 中分别构造：① 生产模式关闭 OIDC 验签启动；② `PRIVATE` 会话完成后扫描工作区目录；③ `quota_exhausted_handover` 后携带 `resume_cursor` 重连；④ 编排远端异常触发降级时的合规门禁核验；⑤ 暖缓存携带 `start_unit_id` 跳播；⑥ 更换槽位绑定音色后的缓存重新合成。
- [x] **Step 2：运行新增测试确认全部复现失败**
  Run: `pnpm --filter @pcr/backend-bff test tests/security-fail-closed.test.ts tests/stream-consistency-fixes.test.ts`
  Expected: FAIL。
- [x] **Step 3：逐项修复启动自检、工作区隔离、续传终态锁、账期刷新、跳播裁剪与真实音色缓存键**
  遵循 `MISTAKE_LEDGER.md` 中 `CACHE_HIT_VOICE_META_FALLBACK` 与 `WAV_STREAM_HEADER_OVERFLOW` 预防措施，将复杂分支拆分为独立纯函数。
- [x] **Step 4：运行全量 BFF 单测、反门禁失效覆盖率检查与红线扫描**
  Run: `make lint-bff && make test-bff && make verify-anti-false-green`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add backend-bff/ docker-compose.yml
  git commit -m "fix(backend): resolve P0/P1 fail-closed startup, private cache isolation, and stream resume defects"
  ```

---

#### Task 2.2：Python `backend-orchestrator` 全量平移至 TypeScript 统一工程并下线跨语言容器

**涉及文件：**
- Create: `apps/server/package.json`、`apps/server/tsconfig.json`、`apps/server/Dockerfile`
- Create: `apps/server/src/modules/editorial/`（`reranker.ts`、`language-router.ts`、`security-boundary.ts`、`sanity-guard.ts`、`director-engine.ts`）
- Create: `apps/server/src/modules/llm-substrate/`（`gateway.ts`、`circuit-breaker.ts`、`adapters/openai-compatible.ts`、`adapters/anthropic.ts`、`adapters/gemini.ts`）
- Create: `apps/server/tests/editorial-parity.test.ts`、`apps/server/tests/sanity-guard-adversarial.test.ts`
- Modify: `scripts/lint-redlines.mjs`（新增静态规则：`apps/server/src/modules/llm-substrate/` 与 `editorial/` 严禁出现 `userId` / `user_id` 标识符）
- Delete（在本任务全量回归通过后）：`backend-orchestrator/`（同步更新 `docker-compose.yml` 与 `Makefile`）

**接口与边界契约：**
- Consumes: `@pcr/canonical-spec`、`@pcr/contracts`。
- Produces:
  - `computePriorityScores(units: CanonicalUnit[], prefs: DirectorPrefs, params: RerankerParams): ScoredUnit[]`（基于 Unicode 字素簇香农熵、全零赞防除零、MMR 异质度与时间半衰期 `halfLifeHours`）；
  - `runEditorialPipeline(ctx: EditorialContext): Promise<VerifiedScriptPlan>`（主帖优先并发通道、128 位随机边界包裹、同语种禁正文输出 Schema、独立低温度精译与异构模型极性/实体/引流回检、在线确定性安全门禁、全云端故障时经合规门禁回退服务端确定性直读脚本）；
  - `LlmSubstrate.generateStructured<T>(req: LlmCallRequest): Promise<LlmCallResult<T>>`（按 `callerSource` 隔离熔断器，输出 `{ providerId, modelId, inputTokens, outputTokens, cachedInputTokens, latencyMs, failoverFrom }`）。

- [x] **Step 1：从既有 Python 编排服务全量测试套件提取等价黄金输入输出测试集写入 TypeScript 测试**
  覆盖全零赞评论、无空格 CJK 文本熵计算、楼中楼低置信平铺、排序操纵注入、串场词投毒、翻译极性翻转、SSML 注入及主帖违规整帖拦截。
- [x] **Step 2：运行 `apps/server` 测试确认未实现前失败**
  Run: `pnpm --filter @pcr/server test`
  Expected: FAIL。
- [x] **Step 3：在 `apps/server` 实现确定性采编预处理、重排算子、在线安全门禁与文本模型基座，并建立纯净 `apps/server/src/entry/bff.ts` 入口（历史 `backend-orchestrator/` 目录留待阶段三完成全链路切流后统一移除以保持主分支持续可测）**
  进程内直接调用编排管线，消除原跨容器 HTTP 序列化开销；更新 `scripts/lint-redlines.mjs` 强制校验模型层零用户身份引用。
- [x] **Step 4：运行全量单测、静态红线与黑盒流式集成验证**
  Run: `pnpm --filter @pcr/server test && make lint-redlines`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/ scripts/ docker-compose.yml Makefile backend-orchestrator/
  git commit -m "feat(server): consolidate python orchestrator into unified typescript server"
  ```

---

#### Task 2.3：`PostgreSQL + Drizzle ORM + Redis + 区域对象存储 + 每用户 DEK` 替换本地磁盘文件存储

**涉及文件：**
- Create: `apps/server/drizzle.config.ts`、`apps/server/drizzle/`（初始 SQL 迁移与权限角色脚本 `roles.sql`）
- Create: `apps/server/src/platform/db/`（`schema.ts`、`client.ts`、`uow.ts`）
- Create: `apps/server/src/platform/redis/`（`client.ts`、`rate-limit.ts`、`nonce-store.ts`、`single-flight.ts`）
- Create: `apps/server/src/platform/kms/`（`envelope-kms.ts`：阿里云 KMS / AWS KMS / 本地开发内存信封适配）
- Create: `apps/server/src/platform/storage/`（`dual-domain-object-store.ts`：`PUBLIC` 明文共享桶与 `PRIVATE` 绑定 `accountScopeHash` + 用户 `DEK` `AES-256-GCM` 加密桶）
- Create: `apps/server/tests/int/storage-and-erasure.int.test.ts`

**接口与边界契约：**
- Produces:
  - `DualDomainCacheRepo`（统一托管 `PUBLIC` 与 `PRIVATE` 文本译文、导播脚本与音频切片；跨账号读取 `PRIVATE` 物理返回 `403 PRIVATE_CACHE_FORBIDDEN`；并发冷启动回源经 Redis `SingleFlight` 合并防重复计费）；
  - `AccountErasureService.eraseAccount(userId: string): Promise<ErasureReceipt>`（吊销全部会话令牌 → 销毁 `user_keys` 中的用户 `DEK` 实现密码学擦除 → 清理 `PRIVATE` 对象前缀 → 假名化账本关联键 → 写入只留哈希摘要的擦除回执）。

- [x] **Step 1：编写数据库事务、跨账号私有缓存隔离、并发重复回源合并与账号密码学擦除集成测试**
  使用本地容器化 PostgreSQL、Redis 与兼容 S3 存储（或内存等价契约测试桩）断言：① 用户 A 注销销毁 `DEK` 后，残留密文无法解密且原令牌立即返回 `401 AUTH_REVOKED`；② 10 个并发请求同篇未缓存公开帖仅触发 `1` 次上游模型调用；③ 跨账号读取私有缓存 `100%` 返回 `403`。
- [x] **Step 2：运行集成测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/int/storage-and-erasure.int.test.ts`
  Expected: FAIL。
- [x] **Step 3：实现 Drizzle 表结构、Redis 限流/防重放/并发锁、KMS 信封加密与双域对象存储仓储（旧 `persistent-*.ts` 留待阶段三完成全链路切流后统一移除）**
  数据库迁移脚本单独由迁移入口执行，禁止业务实例启动时自动改表。
- [x] **Step 4：运行集成测试与类型检查**
  Run: `pnpm --filter @pcr/server typecheck && pnpm --filter @pcr/server test`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/
  git commit -m "feat(storage): implement postgres drizzle schema, redis locks, kms user dek, and dual-domain object cache"
  ```

---

#### Task 2.4：统一额度池双层账本（含公共缓存语音扣点）、滑动窗口版本锁与声学水印管线

**涉及文件：**
- Create: `apps/server/src/modules/quota/`（`ledger-service.ts`、`rate-calculator.ts`、`period-scheduler.ts`）
- Create: `apps/server/src/modules/tts-substrate/`（`sanitizer.ts`、`hedged-gateway.ts`、`audio-postproc.ts`、`watermark.ts`）
- Create: `apps/server/src/modules/stream-coordinator/`（`window-session.ts`：含 `controllerEpoch`、`demandRevision` CAS 校验、$W_{\text{ahead\_sec}}$ / $N_{\text{ahead\_max}}$ 滑动窗口停流与 `AbortSignal` 级联中止）
- Create: `config/credit-rates/cn.yaml`、`config/credit-rates/intl.yaml`、`config/vendors/pricing/cn.yaml`、`config/vendors/pricing/intl.yaml`、`config/voices/cn.yaml`、`config/voices/intl.yaml`
- Test: `apps/server/tests/quota-unified-pool.test.ts`、`apps/server/tests/stream-window-backpressure.test.ts`、`apps/server/tests/audio-postproc-ffmpeg.test.ts`

**接口与边界契约：**
- Produces:
  - `QuotaService.settleCall(tx: DbTx, input: SettleCallInput): Promise<SettleCallOutput>`（同一数据库事务内写入 `vendor_usage` 原始用量与微单位成本、在 `quota_balances` 行锁下折算扣减毫点 `deltaMc`；容错切备时取 `Math.min(actualMc, primaryEquivalentMc)` 保障容错不加价；`stage === "cache_hit"` 时底层成本记 `0`，按 `charge_shared_cache_hit` 策略核销语音毫点）；
  - `AudioPostProcessor.processSegment(inputStream: Readable, opts: { gainDb: number; peakLimitDbtp: number; region: RegionCode }): Promise<ProcessedAudioSegment>`（调用 `ffmpeg` 执行离线标定固定增益 `volume=<gainDb>dB`、真峰值限幅 `<= -1 dBTP`、嵌入双区隐式元数据标识与水印、输出 `AAC .m4a` 字节流与实测 `audioDurationMs`、`audioSha256`；同时返回实际送入 TTS 文本重算的 `serverTextSha256`）。

- [x] **Step 1：编写双层计量、公共缓存语音扣点、容错不加价、滑动窗口自动停流及并发重连 `epoch` 冲突测试**
  覆盖 `1.4` 节 Review Focus 中的跨账号命中公共缓存断言、中途余额耗尽切换本机语音终态锁断言、客户端断开连接 `AbortSignal` 立即中止后续句子合成断言，以及 `FFmpeg` 输出音频真峰值 `<= -1 dBTP` 实测断言。
- [x] **Step 2：运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/quota-unified-pool.test.ts tests/stream-window-backpressure.test.ts tests/audio-postproc-ffmpeg.test.ts`
  Expected: FAIL。
- [x] **Step 3：实现双层原子账本、滑动窗口流控协调器、TTS 前置清洗重算摘要与 `FFmpeg` 单遍限幅水印编码器**
  严格通过参数数组调用 `spawn('ffmpeg', [...])`（禁用 shell 拼接，连接取消时立即终止子进程并清理临时缓冲）。
- [x] **Step 4：运行全部服务端单元与声学集成测试**
  Run: `pnpm --filter @pcr/server test && make lint-redlines`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/ config/
  git commit -m "feat(billing-audio): add unified millicredit ledger, shared-cache speech debit, sliding window SSE, and aac postproc"
  ```

---

### 阶段三：纯净生产网关收口与分层研发测试台架升级（Phase 3）

#### Task 3.1：彻底剥离正式 `bff` 调试路由并建立独立 `apps/testbench/runner` 服务

**涉及文件：**
- Modify: `apps/server/src/entry/bff.ts`（物理移除全部 `/v2/ops/*` 路由注册，仅保留正式客户端与 Webhook 接口，绑定 `ProductionOrchestrationPort`）
- Modify: `apps/server/package.json`（导出 `./pipeline` 与 `./ops-ports` 供 `testbench/runner` 库级引用）
- Create: `apps/testbench/runner/package.json`、`apps/testbench/runner/src/main.ts`
- Create: `apps/testbench/runner/src/modes/inspect.ts`（基于 `PipelineHooks` 逐步白盒捕获输入输出与耗时，支持 `stopAt`）、`apps/testbench/runner/src/modes/e2e-client.ts`（模拟客户端登录、HMAC 签名、SSE 窗口续拉与订阅通知序列）
- Test: `apps/server/tests/bff-zero-ops-routes.test.ts`、`apps/testbench/runner/tests/runner-modes.test.ts`

**接口与边界契约：**
- Produces:
  - 正式 `bff` 无论环境变量如何配置，访问任意 `/v2/ops/*` 均返回 `404`；
  - `testbench-runner` 独立监听开发/预发测试端口，通过服务端硬编码 `callerSource`（`workbench_*`）驱动同一核心流水线，错误绝不计入生产熔断器。

- [x] **Step 1：编写正式 `bff` 零调试路由断言测试与 `runner` 白盒 `stopAt` / 黑盒 `e2e` 测试**
  断言即使在 `NODE_ENV=development` 下请求 `bff` 的 `/v2/ops/users` 也返回 `404`；断言 `runner` 在 `stopAt: "moderation"` 时对违规样本执行完机审即停，下游 TTS 调用次数为 `0`。
- [x] **Step 2：运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/bff-zero-ops-routes.test.ts`
  Expected: FAIL。
- [x] **Step 3：净空 `bff` 入口并实现 `apps/testbench/runner` 双运行模式与环境策略守卫**
  当 `APP_ENV === "local"` 时开放提示词在线覆盖、对比进化与草稿厂商探测（并提供 `POST /local/export-to-config` 将调优定稿写回本地 `config/`）；当 `APP_ENV === "staging"` 时拒绝任何未入库提示词或临时密钥覆盖。
- [x] **Step 4：运行 `server` 与 `testbench-runner` 测试**
  Run: `pnpm --filter @pcr/server test && pnpm --filter @pcr/testbench-runner test`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/ apps/testbench/runner/
  git commit -m "refactor(testbench): strip ops routes from bff and extract standalone testbench-runner with local/staging guard"
  ```

---

#### Task 3.2：测试台架三级预算熔断、`promptfoo` 对抗评测、`ASR` 语音回识别、必败反例与 `JWS` 门禁证明签发

**涉及文件：**
- Create: `apps/testbench/runner/src/budget-guard.ts`、`apps/testbench/runner/src/analyzers/loudness-calibrator.ts`、`apps/testbench/runner/src/analyzers/asr-backcheck.ts`、`apps/testbench/runner/src/attestation-signer.ts`
- Create: `evals/gates.yaml`、`evals/suites.yaml`、`evals/promptfoo/`、`evals/fixtures/must-fail/`（故意构造摘要篡改、注入漏逸、相邻撞音的必败反例样本）
- Move & Upgrade: `tools/workbench/web/` → `apps/testbench/web/`（新增步骤耗时甘特图 `JobTimeline`、`ASR` 字错率对比视图 `AsrDiffView`、音色增益标定页与 `MOCK / REPLAY / LIVE / DEVICE` 四级证据徽标）
- Test: `apps/testbench/runner/tests/gates-and-attestation.test.ts`

**接口与边界契约：**
- Produces:
  - `BudgetGuard.reserveOrReject(costMicros: number)`（强制校验单次运行 $B_{\text{run\_micros}}$、单套件 $B_{\text{suite\_micros}}$ 与单日 $B_{\text{day\_micros}}$ 上限）；
  - `issueGateAttestation(suiteRun: SuiteRunResult, signingKeyPem: string): string`（仅当全部必选门禁通过且必败反例 `100%` 触发拦截时，签发绑定 `gitSha`、`configVersion`、`region` 与 `reportSha256` 的 `JWS` 门禁证明）。

- [x] **Step 1：编写预算超限阻断、必败反例拦截率 `100%` 与门禁未过拒绝签发 `JWS` 测试**
  构造篡改单字样本、相邻同槽位样本与超单次预算样本，断言门禁准确识别失败且拒绝签发通过证明。
- [x] **Step 2：运行测试确认失败**
  Run: `pnpm --filter @pcr/testbench-runner test tests/gates-and-attestation.test.ts`
  Expected: FAIL。
- [x] **Step 3：实现预算守卫、响度标定补丁生成器、`ASR` 回识别字错率分析器、`promptfoo` 运行桥接、`JWS` 签发器与前端升级视图**
  同步更新 `Makefile` 中 `make workbench` 启动指向 `bff + testbench-runner(local) + testbench-web`。
- [x] **Step 4：运行台架全量测试、前端构建与主线集成回归**
  Run: `pnpm --filter @pcr/testbench-runner test && pnpm --filter @pcr/testbench-web build && make lint-redlines`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/testbench/ evals/ tools/ Makefile
  git commit -m "feat(testbench): add 3-tier budget guard, promptfoo/asr gates, must-fail canaries, and jws attestation"
  ```

---

### 阶段四：管理后台架构重构、签名配置发布与运营故障闭环（Phase 4）

#### Task 4.1：`admin-api` 角色进程、数据库列级物理禁读与“单人多角色 + Passkey 重验”安全防线

**涉及文件：**
- Create: `apps/server/src/entry/admin-api.ts`、`apps/server/src/modules/admin/`（`permissions.ts`、`passkey-auth.ts`、`recovery-codes.ts`、`audit-logger.ts`、`alert-notifier.ts`）
- Create: `apps/server/drizzle/admin-role-grants.sql`（定义 `admin_limited` 数据库角色，`REVOKE SELECT` 所有密文列 `*_enc` 与 `user_keys`，`REVOKE UPDATE, DELETE` 审计表 `admin_audit_log`）
- Test: `apps/server/tests/int/admin-rbac-and-passkey.int.test.ts`

**接口与边界契约：**
- Produces:
  - 表驱动路由权限拦截器（未登记路由启动即失败；`compliance` 与 `owner` 职责分离，`owner` 无 `compliance` 角色时不可读国内机审拦截记录）；
  - `Passkey` 登录、角色显式切换（日常默认 `viewer`）、敏感写操作前校验近 $T_{\text{reauth\_sec}}$ 内重验记录、10 个 `argon2id` 哈希离线恢复码（仅限绑定新 `Passkey` 并触发全员告警）、可选双人审批配置开关 `require_maker_checker`。

- [x] **Step 1：编写权限矩阵遍历测试、重验超时阻断测试、补偿超限测试与数据库 `admin_limited` 越权读密文列失败测试**
  完整覆盖 `1.4` 节 Review Focus 中的管理端安全边界断言。
- [x] **Step 2：运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/int/admin-rbac-and-passkey.int.test.ts`
  Expected: FAIL。
- [x] **Step 3：实现 `admin-api` 入口、Passkey 与恢复码认证、角色切换重验守卫、只追加审计中间件及独立通道告警器**
  所有审计记录对用户标识统一写入 `HMAC` 假名引用，支持用户注销后脱钩而无需修改只追加审计表。
- [x] **Step 4：运行 `admin-api` 集成测试与类型检查**
  Run: `pnpm --filter @pcr/server typecheck && pnpm --filter @pcr/server test tests/int/admin-rbac-and-passkey.int.test.ts`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/
  git commit -m "feat(admin-api): implement passkey multi-role reauth, column-restricted db role, and append-only audit"
  ```

---

#### Task 4.2：抽取共享 `packages/ui` 组件库并重构 `apps/admin-web` 视图（保留推荐贴文策展与对冲成本拆分）

**涉及文件：**
- Create: `packages/ui/package.json`、`packages/ui/src/`（从测试台架提取通用 `shadcn/ui` 基础组件，新增基于 `TanStack Table` 的 `ResourceTable`、`DetailDrawer`、`ConfirmAction`、`RegionBadge`、`RoleSwitcher`、`CreditText`、`UsageBreakdown`、`ConfigDiffViewer`）
- Create: `apps/admin-web/`（迁移并拆分原 `admin-console/web` 超大单文件视图为模块化页面：`dashboard/`、`accounts/`、`quota/`、`recommended-feed/`、`config-releases/`、`flags/`、`alerts/`、`incidents/`、`cache-denylist/`、`compliance/`、`audit/`）
- Test: `packages/ui/tests/components.test.tsx`、`apps/admin-web/tests/views-masking.test.tsx`

**接口与边界契约：**
- Consumes: `@pcr/contracts/admin`、`@pcr/ui`。
- Produces: 模块化管理后台前端（单文件规模受控，遵循 `MISTAKE_LEDGER.md` 中 `SHADCN_HALLMARK_DATA_SLOT_COLLISION` 与 `GRID_1FR_TABLE_OVERFLOW` 防溢出规范；顶栏常驻不可隐藏的区域色条与角色切换器；保留公开推荐贴文策展与音频预热面板及语音对冲冗余成本展示）。

- [x] **Step 1：编写共享组件脱敏渲染、必填原因二次确认弹窗与深浅色对比度单测**
  断言 `JsonViewer` 自动遮蔽敏感路径、`ConfirmAction` 未填原因或未过重验禁止提交、仅技术角色隐藏金额列。
- [x] **Step 2：运行前端测试确认失败**
  Run: `pnpm --filter @pcr/ui test && pnpm --filter @pcr/admin-web test`
  Expected: FAIL。
- [x] **Step 3：构建 `packages/ui` 并按业务域模块化实现 `apps/admin-web` 视图**
  迁移推荐流面板与成本指标面板，对接强类型生成客户端，清理旧 `admin-console/` 独立工程目录。
- [x] **Step 4：运行 `ui`、`admin-web`、`testbench-web` 全量测试与生产静态构建检查**
  Run: `pnpm --filter @pcr/ui test && pnpm --filter @pcr/admin-web test && pnpm --filter @pcr/admin-web build && pnpm --filter @pcr/testbench-web build`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add packages/ui/ apps/admin-web/ apps/testbench/web/ admin-console/ Makefile
  git commit -m "refactor(admin-web): extract shared shadcn ui package and modularize admin console views"
  ```

---

#### Task 4.3：签名配置包灰度发布、限时应急开关、事件关联批量补偿与公共缓存下架闭环

**涉及文件：**
- Create: `apps/server/src/modules/config-release/`（验签配置包与台架 `JWS` 门禁证明、按 `hash(userId) mod 100` 灰度分桶、每级最短观察时间校验、一键回滚）
- Create: `apps/server/src/modules/runtime-flags/`（白名单应急开关、最长有效期 $T_{\text{flag\_max\_hours}}$、Redis Pub/Sub 在 $T_{\text{flag\_apply\_sec}}$ 内全实例热加载确认）
- Create: `apps/server/src/modules/ops-closure/`（支持码精确查账、告警超时升级、故障事件单关联开关/回滚/批量补偿、公共缓存 `denylist` 同步下架、国内用户投诉队列）
- Test: `apps/server/tests/int/ops-closure-and-release.int.test.ts`

**接口与边界契约：**
- Produces: 完整的“发现告警 → 开启限时应急开关隔离故障 → 关联事件单圈定受影响用户批量补偿（由 `owner` 重验确认，单用户受 $C_{\text{comp\_max\_mc}}$ 约束）→ 验证门禁证明灰度发布修复配置或一键回滚 → 违规公共缓存在 $T_{\text{purge\_min}}$ 内全区禁读下架”服务端与后台闭环。

- [x] **Step 1：编写无门禁签名配置包拒绝发布、应急开关跨实例生效确认、批量补偿幂等防重发及公共缓存下架立即禁命中的集成测试**
- [x] **Step 2：运行集成测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/int/ops-closure-and-release.int.test.ts`
  Expected: FAIL。
- [x] **Step 3：实现配置灰度发布服务、运行时开关广播、事件批量补偿工作器与公共缓存禁止名单**
- [x] **Step 4：运行后端与管理端全量测试及端到端回归**
  Run: `pnpm --filter @pcr/server test && pnpm --filter @pcr/admin-web test && make lint-redlines`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add apps/server/ apps/admin-web/
  git commit -m "feat(ops): complete signed config canary rollout, runtime flags, incident batch compensation, and cache takedown"
  ```

---

### 阶段五：iOS 客户端 `iOS 18.0+` 升级与国内外双独立安装包交付（Phase 5）

#### Task 5.1：`iOS 18.0+` 部署基线升级与中国大陆 / 国际双独立安装包（双 Bundle ID）工程拆分

**涉及文件：**
- Modify: `ios/project.yml`（或迁移至 `apps/ios/project.yml`，同步更新 `Makefile` 路径变量）
- Create: `ios/Config/Base.xcconfig`、`ios/Config/CN.xcconfig`（`PRODUCT_BUNDLE_IDENTIFIER = com.pcr.app.cn`，`HOME_REGION = CN-Region`，无 Firebase 依赖）、`ios/Config/Intl.xcconfig`（`PRODUCT_BUNDLE_IDENTIFIER = com.pcr.app`，`HOME_REGION = Global-Region`）
- Modify: `ios/App/AppShell/`（按编译宏条件隔离 Crashlytics 初始化，国区专版仅启用系统原生 `MetricKit` 并注册“模型与算法备案公示”设置页）
- Test: `ios/Tests/FeaturesTests/RegionBundleIsolationTests.swift`、`scripts/verify-ios-cn-binary.sh`

**接口与边界契约：**
- Produces:
  - 两个共享业务源码但编译期物理隔离的 Application Target：`PostCommentsReaderCN`（`com.pcr.app.cn` + 对应 `ShareExtensionCN`）与 `PostCommentsReaderIntl`（`com.pcr.app` + 对应 `ShareExtensionIntl`），最低系统版本均为 `iOS 18.0`。

- [x] **Step 1：编写双 Scheme 编译验证与国区二进制零 Firebase 符号扫描脚本**
  在 `scripts/verify-ios-cn-binary.sh` 中使用 `nm` / `otool -L` 扫描 `PostCommentsReaderCN.app` 可执行文件，断言零 `Firebase` / `Crashlytics` 符号且 `MinimumOSVersion == "18.0"`。
- [x] **Step 2：运行构建与扫描脚本确认当前单 Target 及 `iOS 16.0` 配置失败**
  Run: `bash scripts/verify-ios-cn-binary.sh`
  Expected: FAIL。
- [x] **Step 3：重构 `project.yml` 与 `.xcconfig`，拆分国内外双 Target 并升级部署目标至 `iOS 18.0`**
  清理代码库内不再需要的 `@available(iOS 18.0, *)` 低版本兼容分支。
- [x] **Step 4：生成 Xcode 工程，构建双 Scheme 并执行二进制合规扫描与单元测试**
  Run: `make generate-ios && bash scripts/verify-ios-cn-binary.sh && make lint-ios && make test-ios`
  Expected: PASS。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add ios/ scripts/verify-ios-cn-binary.sh Makefile
  git commit -m "build(ios): upgrade deployment target to iOS 18.0 and split CN/Intl dual bundle ID targets"
  ```

---

#### Task 5.2：客户端契约同步、内存态 `WKWebView` 钥匙串凭证闭环、`iOS 18` 离线翻译与滑动窗口续拉

**涉及文件：**
- Modify: `ios/SharedKit/Protocols/`（对接 `@pcr/contracts` 生成的统一额度池毫点字段 `remainingMc`、支持码 `supportCode`、窗口收束事件与 `controllerEpoch / demandRevision`）
- Modify: `ios/IngestKit/`（`OnDemandWebKitExtractor.swift`：强制使用 `WKWebsiteDataStore.nonPersistent()`，登录完成后提取 Cookie 加密存入主程序独占 Keychain `AfterFirstUnlockThisDeviceOnly`，下次抓取前动态注入，退后台立即销毁实例与内存态存储）
- Modify: `ios/App/AudioEngine/`（接入 `iOS 18` `TranslationSession` 离线外语译制兜底；实现本地缓冲跌至 $W_{\text{low\_water\_sec}}$ 自动携带 `resumeCursor` 续拉下一窗口、暂停超过 $T_{\text{pause\_abort\_sec}}$ 主动断流；将 `AVSpeechSynthesizer.write` PCM 汇入同一 `AVAudioEngine` 混音器对齐响度）
- Modify: `ios/App/Features/`（新增“额度消耗参考说明”视图与国内版“模型与备案公示”视图）
- Test: `ios/Tests/IngestKitTests/EphemeralWebKitCookieVaultTests.swift`、`ios/Tests/AudioEngineTests/SlidingWindowAndOfflineTranslationTests.swift`

**接口与边界契约：**
- Consumes: `packages/contracts` 生成的端云接口协议、`packages/canonical-spec` 黄金向量。
- Produces: 满足 `< 15 MB` 扩展峰值、`<= 80 MB` 后台常驻内存、零沙盒明文 Cookie 残留、支持无缝离线翻译与本机语音混音接力、支持按需滑动窗口续拉的完整 `iOS 18.0+` 客户端。

- [x] **Step 1：编写网页容器退后台沙盒扫描测试、低水位续拉状态机测试、暂停超时主动断流测试与中途配额耗尽混音切换测试**
- [x] **Step 2：运行 iOS 测试套件确认新增用例失败**
  Run: `make test-ios`
  Expected: FAIL。
- [x] **Step 3：实现非持久 `WKWebView` + Keychain 凭证库、`TranslationSession` 离线翻译器、低水位续拉/暂停断流协调器及额度说明/备案界面**
- [x] **Step 4：运行全栈最终验收门禁（iOS 双包单测 + UI 测试 + 后端/管理端/测试台架全套件 + 静态红线）**
  Run: `make lint && make test && pnpm testbench gates --region cn --suite smoke && pnpm testbench gates --region intl --suite smoke`
  Expected: PASS（全仓退出码 `0`，门禁证明验签通过）。
- [x] **Step 5：提交本地 Git 记录**
  ```bash
  git add ios/
  git commit -m "feat(ios): complete non-persistent webkit keychain vault, iOS 18 offline translation, and sliding-window playback"
  ```
