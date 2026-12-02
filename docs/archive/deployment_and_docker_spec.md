# Post&Comments Reader — 容器化开发联调与云端部署规范

* **文档版本**：v1.3.0（`2026-11-27` 对齐客户端 `/v3/*` 统一网关接口、每会话 HMAC v3 与认证参数化约束；前序版本：`v1.2.0` 对齐全栈架构融合收敛基线，`v1.1.0` 补充双区 GlitchTip 与 Crashlytics 隔离，`v1.0.0` 确立容器分层与调试隔离基线）
* **适用范围**：本机 Docker 联调环境、预发测试环境（`staging`）与云端生产环境（`Global-Region` / `CN-Region`），以及客户端双独立安装包（`com.pcr.app.cn` / `com.pcr.app`）发布构建门禁

---

## 一、管辖边界与单一职责声明

### 1.1 主管收录范围（In-Scope）
本文档仅主管以下基础设施、进程隔离与部署发布工程约束：
* 统一 TypeScript 后端按角色分离部署拓扑（纯净客户端网关 `bff`、零信任网关后置独立 `admin-api`、仅限 `local`/`staging` 的独立 `testbench-runner`）及过渡期本机 Docker Compose 分组与镜像分层构建规范；
* 生产环境零 `/v2/ops/*` 路由物理隔离、研发测试台架环境阻断与管理端最小数据库角色部署约束；
* 环境变量外置契约、持久化数据卷与本机/云端云原生依赖（`PostgreSQL` + `Redis` + S3/OSS/R2 对象存储 + 区域 KMS）平替映射；
* 本机标准端口互斥、容器 `ffmpeg` 运行时要求、多架构镜像迁云核验清单及 `iOS 18.0+` 中国大陆/国际双独立 Bundle ID（含 `com.pcr.app.cn` 零 Firebase 二进制检查）发布准出清单。

### 1.2 绝对排他范围（Out-of-Scope）
本文档严禁越界定义或改写以下内容，相关规范统一归口至对应权威文档：
* 产品需求、商业化档位与用户侧文案：归口于 `docs/prd/prd.md` 与 `docs/prd.md`；
* 跨端数据结构、流式协议字段与接口错误码：归口于 `contracts/`、`packages/contracts/` 与 `ios/SharedKit/Protocols/`；
* 业务安全算法、声学参数标定、双区域合规细则：归口于 `docs/sdd.md`（v3.0.0）、`docs/backend_system_design.md`（v1.3.0）与 `config/`；
* 管理后台内部权限矩阵与运维流程：归口于 `docs/admin_sdd.md`（v1.2.0）；
* 多代理目录白名单与主子 TODO 验收流程：归口于 `AGENTS.md`。

---

## 二、配置参数与符号说明

本文档涉及的环境控制参数均以符号化配置接口表达，严禁在业务代码或镜像层硬编码具体实例地址与密钥：

| 配置符号 / 环境变量 | 工程含义 | 默认 / 约束形态 | 权威归口 |
| :--- | :--- | :--- | :--- |
| `APP_ENV` | 统一运行环境等级标识 | `local` / `staging` / `production`；`testbench-runner` 仅允许 `local` 或 `staging`，遇 `production` 直接拒绝启动 | 本文档 / `docs/backend_system_design.md` |
| `NODE_ENV` | Node.js 运行环境标识 | `development` / `production`；生产环境强制开启全部 Fail-Closed 启动自检 | 本文档 |
| `PCR_SERVER_ROLE` | 统一 TypeScript 服务端镜像启动角色 | `bff`（纯净客户端网关，物理无 `/v2/ops/*`）或 `admin-api`（受限管理端进程） | 本文档 / `docs/backend_system_design.md` |
| `PCR_ENABLE_OPS_ROUTES` | 过渡期旧 `backend-bff` `/v2/ops/*` 兼容开关 | 布尔字符串（`"0"` / `"1"`）；过渡期生产镜像强制默认 `"0"`；收敛至 `apps/server/src/entry/bff.ts` 后该开关随路由一并物理移除 | 本文档 |
| `PCR_DEPLOY_REGION` | 网关绑定部署区域 | `Global-Region` 或 `CN-Region`（严格物理隔离） | `docs/sdd.md` |
| `PCR_BFF_HOST` / `PCR_BFF_PORT` | BFF 进程监听地址与端口 | 容器内固定绑定 `0.0.0.0` 与内部端口 `8787` | 本文档 |
| `PCR_ADMIN_API_HOST` / `PCR_ADMIN_API_PORT` | 独立 `admin-api` 角色进程监听地址与端口 | 仅内网/零信任网关反代可达，严禁直接暴露公网 | 本文档 / `docs/admin_sdd.md` |
| `PCR_ORCHESTRATOR_HOST` / `PCR_ORCHESTRATOR_PORT` | 过渡期独立编排服务监听地址与端口 | 容器内绑定 `0.0.0.0` 与内部端口 `8788`，仅限内网通信（Phase 2 合并至统一 TypeScript 工程后下线） | 本文档 |
| `PCR_ORCHESTRATOR_URL` | 过渡期 BFF 访问编排服务的内部地址 | 容器内网使用服务名（如 `http://backend-orchestrator:8788`） | 本文档 |
| `DATABASE_URL` / `ADMIN_DATABASE_URL` | 业务库与管理端受限连接串 | `bff` 使用常规业务数据库账号；`admin-api` 强制独占绑定列级禁读角色 `admin_limited` | `docs/backend_system_design.md` / `docs/admin_sdd.md` |
| `REDIS_URL` / `OBJECT_STORAGE_ENDPOINT` / `KMS_KEY_ID` | 区域 Redis、兼容 S3/OSS/R2 对象存储与区域 KMS 密钥端点 | 双区独立配置外置注入，严禁跨区混用 | `docs/backend_system_design.md` |
| `CONFIG_BUNDLE_VERIFY_PUBKEYS` / `PASSKEY_RP_ID` / `ADMIN_ALERT_WEBHOOK_URL` | `admin-api` 验签 `Ed25519` 配置包公钥、硬件 `Passkey` 依赖方域名与独立告警通道 | 生产与预发经密钥托管服务注入，严禁入镜像 | `docs/admin_sdd.md` |
| `PCR_OIDC_JWKS_VERIFY` | Apple / Google OIDC 公钥强制验签开关 | 生产环境强制 `"1"`；本地无网单测可为 `"0"` | `docs/sdd.md` |
| `PCR_SESSION_TTL_HOURS` | 客户端会话令牌有效期参数 | 正整数小时（`_hours`），未设置时取网关默认值 | `docs/backend_system_design.md` |
| `PCR_EMAIL_CODE_TTL_SEC` / `PCR_EMAIL_CODE_MAX_ATTEMPTS` | 邮箱验证码有效期及最大重试次数参数 | 正整数秒（`_sec`） / 正整数次 | `docs/backend_system_design.md` |
| `PCR_EMAIL_HASH_PEPPER` / `PCR_ACCOUNT_SCOPE_PEPPER` | 邮箱索引摘要与账号隔离哈希服务端盐值 | 生产环境启动必填密钥；仅非生产允许本地开发兜底 | `docs/backend_system_design.md` |
| `PCR_ENABLE_DEBUG_PASSWORD_LOGIN` / `PCR_DEV_SEED_ACCOUNTS` / `PCR_DEV_EXPOSE_EMAIL_CODE` | 本机调试密码登录、开发测试种子账号与验证码回显开关 | 仅限 `local` 联调；列入 `FORBIDDEN_PRODUCTION_FLAGS`，生产开启立即阻断启动 | 本文档 / `docs/backend_system_design.md` |
| `PCR_DOCKER_BFF_PORT` / `PCR_DOCKER_ORCHESTRATOR_PORT` / `PCR_DOCKER_WORKBENCH_PORT` | 宿主机映射端口覆盖变量 | 默认 `8787` / `8788` / `5179`；并发验证时可覆盖为非冲突端口 | 本文档 |
| `PCR_WORKBENCH_HOST` / `PCR_BFF_PROXY_TARGET` | 测试台架前端监听地址与反向代理目标 | 宿主机默认 `127.0.0.1` 与 `http://127.0.0.1:8787`；容器内分别设为 `0.0.0.0` 与 `http://backend-bff:8787` | 本文档 |
| `PCR_SENTRY_DSN_BFF` / `PCR_SENTRY_DSN_ORCHESTRATOR` | 后端对接本区自建 GlitchTip 的 Sentry 协议 DSN | 双区独立配置，严禁跨区混用或硬编码入镜像；未配置时默认静默关闭云端错误上报 | 本文档 / `docs/sdd.md` |
| `PRODUCT_BUNDLE_IDENTIFIER` | iOS 双独立安装包编译期目标标识 | 中国大陆专版 `com.pcr.app.cn`（编译期零 Firebase）；国际版 `com.pcr.app`（`iOS 18.0+`） | `docs/sdd.md` |
| 声学与业务阈值参数（$L_{\text{target\_lufs}}$、$P_{\text{peak\_dbtp}}$、$T_{\text{hedge\_ms}}$、$Q_{\text{pool\_mc}}$） | 运行期算法、声学与额度参数 | 不在本规范固化常量，按 Git 版本化配置 `config/` 或签名配置包加载 | `config/` / `contracts/runtime_params.default.json` |

---

## 三、核心部署与容器联调强制约束

### 3.1 环境、纯净网关与角色进程隔离红线
* **生产 `bff` 物理零 `/v2/ops/*` 路由**：收敛后的正式客户端网关角色进程（`bff`）在入口代码中**物理不包含任何 `/v2/ops/*` 路由注册**，仅挂载客户端正式接口（`/healthz`、`/v3/auth/*`、`/v3/account/*`、`/v3/feed/*`、`/v3/onboarding/*`、`/v3/streams/*`、`/v3/billing/*` 等），任意环境下请求 `/v2/ops/*` 恒返回 `404`。过渡期尚未完成切流前，既有 `backend-bff/Dockerfile` 必须维持 `NODE_ENV=production` 与 `PCR_ENABLE_OPS_ROUTES=0` 默认门禁（受 `scripts/lint-redlines.mjs` 静态拦截保护）。
* **独立 `testbench-runner` 严格限于 `local` 与 `staging`**：研发测试台架运行器 `testbench-runner` 与前端 `testbench-web`（及过渡期 `tools/workbench/web`）仅允许运行于 `APP_ENV=local`（本机实验态，通过 `docker-compose.yml` 的 `dev` profile 或宿主机开发启动）或与生产数据完全物理隔离的 `APP_ENV=staging`（预发只读门禁态，签发 `JWS` 门禁证明），**严禁部署至生产环境或访问生产数据库/对象存储**；若在 `APP_ENV=production` 下误启动 `testbench-runner`，进程必须在初始化阶段立即拒绝退出。
* **独立 `admin-api` 前置零信任网关与受限数据库角色**：管理端作为同仓独立角色进程 `admin-api` 单独部署，不与面向公网客户端的 `bff` 共享入口路由或数据库连接池；前端 `admin-web` 托管于受控内部静态入口并强制前置企业零信任身份网关（Zero Trust Access），后端 `admin-api` 独占使用 PostgreSQL 列级受限角色 `admin_limited`（物理禁读加密正文列 `*_enc` 与每用户密钥表 `user_keys`），配合单人多角色显式切换、硬件 `Passkey` 重验与独立告警通道运行。

### 3.2 零硬编码与零凭证入镜像约束
* **配置全量外置**：数据库连接串（分 `bff` 与 `admin_limited`）、Redis 地址、对象存储端点与密钥、区域 KMS 密钥 ID、`Ed25519` 配置包验签公钥、邮件/短信服务商配置、Apple/Google/X OAuth 凭据及区域标识，必须全部通过环境变量或云端密钥托管服务注入。
* **严禁敏感文件进入构建上下文**：根目录 `.dockerignore` 必须排除 `.env`、`.env.*`（不含 `.env.example`）、`.workbench.secrets.json`、`.runtime-data/`、`*.pem`、`*.p8`、`*.p12`、`.git/`、`ios/`、`node_modules/` 与 `.venv/`。
* **运行期持久化权限**：本机或容器内持久化密钥与状态文件须保持最小权限（`0600`），并挂载至独立 Docker Volume，避免容器重建导致联调数据丢失。

### 3.3 同构镜像、双区域物理隔离与 iOS 双独立安装包隔离
* **单一服务端镜像多区多角色复用**：统一 TypeScript 后端（及过渡期 `backend-bff` 与 `backend-orchestrator`）采用同构 Dockerfile 构建逻辑，通过启动环境变量 `PCR_DEPLOY_REGION` 区分 `Global-Region` 与 `CN-Region`、通过 `PCR_SERVER_ROLE` 区分 `bff` 与 `admin-api` 进程角色，严禁为不同区域分叉维护不兼容的业务镜像。
* **无共享状态隔离**：`Global-Region`（海外云 + Cloudflare R2 / AWS S3 + 海外 KMS）与 `CN-Region`（中国大陆境内云 + 阿里云 OSS + 境内 KMS 与加密合规审计库）严禁共享数据库、Redis 实例、对象存储桶或跨区内网互通。
* **本机与云端依赖映射**：本机 Docker 可按需启用 `infra` profile 运行 `PostgreSQL`、`Redis` 与兼容 S3 协议的 `MinIO`（平替区域对象存储）；迁移至云端时仅替换连接端点与密钥环境变量，不改写业务路径。
* **双区独立可观测性后端（GlitchTip）**：`Global-Region` 与 `CN-Region` 各自独立部署自建开源 `GlitchTip` 实例，后端通过 Sentry 官方开源 SDK 读取本区 DSN 上报；`CN-Region` 后端异常与客户端遥测数据严禁流向境外服务节点。
* **iOS 18.0+ 中国大陆与国际双独立 Bundle ID 编译期隔离**：iOS 客户端在构建阶段按区域拆分为物理隔离的双独立安装包：中国大陆专版 **`com.pcr.app.cn`**（绑定 `CN-Region` 境内域名，编译期彻底剔除 Firebase / Crashlytics 依赖，仅启用系统原生 `MetricKit` 与备案公示）与国际版 **`com.pcr.app`**（绑定 `Global-Region` 海外域名），最低系统版本统一锁定为 `iOS 18.0+`。

### 3.4 本机标准端口互斥纪律
* 本机 Docker 默认映射端口与宿主机 `make workbench` 共用标准端口（`8787` / `8788` / `5179`），日常使用时须**二选一互斥运行**，禁止同时抢占同一端口；管理端独立开发端口（`8791` / `5178`）同理不得在自动化测试中常驻占用。
* 若需在宿主机常驻服务运行期间并行执行 Docker 冒烟验证，必须通过 `PCR_DOCKER_BFF_PORT`、`PCR_DOCKER_ORCHESTRATOR_PORT` 与 `PCR_DOCKER_WORKBENCH_PORT` 指定临时非冲突端口，验证结束后立即 `docker compose down` 回收。
* 自动化单元测试与 CI 门禁仍须严格遵守 `AGENTS.md` 规定，仅允许内存实例或系统动态端口（`:0`）。

### 3.5 容器运行时差异显式约束
* **`ffmpeg` 预装要求**：统一 TypeScript 后端容器镜像（以及过渡期 `backend-bff` 与 `backend-orchestrator` 镜像）必须预装 `ffmpeg`，以保障在线单遍音色增益、`-1 dBTP` 真峰值限幅、双区域隐式数字水印与 `AAC (.m4a)` 编码在 Linux 环境下可用（服务端须通过无 Shell 参数数组直接调用 `ffmpeg`）。
* **无 macOS `say` 语音底座**：Linux 容器不包含 macOS 原生 `say` 命令。容器内需试听真实人声时，须在配置中提供可用的云端 TTS 供应商密钥；未配置时自动回退至内置确定性音频兜底路径，仅用于接口与播放链路验证。
* **真机公网联调通道**：本机 Docker 阶段如需使用 iPhone 真机在移动网络下联调，可通过临时 Cloudflare Tunnel（`cloudflared`）暴露测试入口；该隧道仅限研发测试使用，严禁作为正式生产服务接入方式。

---

## 四、本机容器编排与日常操作命令

项目根目录提供统一编排文件 [docker-compose.yml](file:///Users/shi/workspace/Post_Comments_Reader/docker-compose.yml)、受版本控制的环境变量模板 [.env.example](file:///Users/shi/workspace/Post_Comments_Reader/.env.example) 与 [Makefile](file:///Users/shi/workspace/Post_Comments_Reader/Makefile) 快捷切换入口；本机运行配置统一维护在根目录 `.env`（已被 `.gitignore` 忽略、严禁入库），由 Docker Compose 通过 `env_file` 自动透传至后端容器（容器内部监听地址与卷路径由 `environment` 覆盖保护，不与宿主机冲突）：

* **一键环境切换（自动优雅停止旧环境，不删数据卷、不影响其他项目容器）**：
  ```bash
  make workbench               # 宿主机模式（默认；若本项目 Docker 容器运行中则先自动停止）
  make workbench-docker        # Docker 联调模式（若宿主机 workbench 运行中则先自动停止）
  make workbench-stop          # 仅停止宿主机 8787/8788/5179 进程
  make workbench-docker-stop   # 仅停止本项目 Docker 容器（保留命名数据卷）
  ```
* **按需细粒度调用 Docker Compose**：
  ```bash
  # 仅启动核心后端（贴近生产拓扑：纯净 BFF；过渡期含内网 Orchestrator）
  docker compose up --build

  # 启动全套本机仿云底座（核心后端 + PostgreSQL + Redis + MinIO，`infra` profile）
  docker compose --profile infra up --build

  # 验证生产模式零 `/v2/ops/*` 路由暴露
  NODE_ENV=production PCR_ENABLE_OPS_ROUTES=0 docker compose up --build
  ```

---

## 五、迁移上云与正式发布准出核验清单

本机 Docker 全栈联调通过后，迁移至云端生产环境与提交应用商店发布前须逐项核验以下事项：

* **镜像架构对齐**：Apple Silicon 本机默认构建 `linux/arm64` 镜像；若目标云平台为 x86 架构，须通过 `docker buildx build --platform linux/amd64`（或多架构清单）构建并推送镜像。
* **纯净 `bff` 零调试路由与 `testbench-runner` 环境阻断验证**：生产部署后对 `bff` 请求 `GET /v2/ops/users` 与 `GET /v2/ops/reports/dashboard` 必须返回 `404`，同时 `GET /healthz` 返回 `200`（已认证请求 `GET /v3/onboarding/samples` 返回 `200`、未认证返回 `401`）；确认生产集群未部署 `testbench-runner` 与 `testbench-web`。
* **`admin-api` 零信任接入与 `admin_limited` 权限核验**：确认 `admin-api` 仅经零信任网关可达、公网直连被拒；验证 `admin_limited` 数据库账号查询加密列 `*_enc` 与 `user_keys` 被 PostgreSQL 引擎直接拒绝，且已注入有效的 `Ed25519` 配置包验签公钥与独立告警通道。
* **OIDC 强制验签与云原生密钥就绪**：确认生产环境变量已配置 `PCR_OIDC_JWKS_VERIFY=1`、正式 `appleAudiences` / `googleAudiences` / X `client_id`、区域 KMS 密钥 ID 与独立数据库迁移已完成执行。
* **真实发信域名认证**：自有域名已在目标邮件/短信服务商完成 SPF、DKIM、DMARC 解析校验，并实测向外部邮箱发送验证码成功。
* **`iOS 18.0+` 双独立安装包与国区零 Firebase 二进制门禁**：针对中国大陆专版 `com.pcr.app.cn` 产出的应用二进制执行静态符号与动态库扫描（`nm` / `otool -L`），强制确认**零 `Firebase` / `Crashlytics` 符号残留**且 `MinimumOSVersion == "18.0"`；确认 `com.pcr.app.cn` 与 `com.pcr.app` 分别绑定各自区域域名并完成 TestFlight 真机端到端、StoreKit 2 沙盒订阅验签、音频流播报与每用户 `DEK` 账号擦除验收。
* **分区域崩溃与错误追踪验收**：核验 `Global-Region` 与 `CN-Region` 后端异常分别上报至本区独立 `GlitchTip` 实例，并确认 `beforeSend` 脱敏钩子未泄漏原帖正文、原始外链、邮箱、明文 `user_id` 或登录凭证。
