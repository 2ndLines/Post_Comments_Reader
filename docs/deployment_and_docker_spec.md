# Post&Comments Reader — 容器化开发联调与云端部署规范

* **文档版本**：v1.1.0
* **适用范围**：本机 Docker 联调环境、预发测试环境（Staging）与云端生产环境（`Global-Region` / `CN-Region`）

---

## 一、管辖边界与单一职责声明

### 1.1 主管收录范围（In-Scope）
本文档仅主管以下基础设施与部署工程约束：
* 本机 Docker 容器拓扑、Compose 分组（Profile）与镜像分层构建规范；
* 生产环境与研发调试入口（`workbench-web`、`/v2/ops/*`）的强制隔离机制；
* 环境变量外置契约、持久化数据卷与本机/云端依赖平替映射；
* 本机容器端口互斥、容器运行时差异与多架构镜像迁云准出核验清单。

### 1.2 绝对排他范围（Out-of-Scope）
本文档严禁越界定义或改写以下内容，相关规范统一归口至对应权威文档：
* 产品需求、商业化档位与用户侧文案：归口于 `docs/prd.md`；
* 跨端数据结构、流式协议字段与接口错误码：归口于 `contracts/` 与 `ios/SharedKit/Protocols/`；
* 业务安全算法、声学参数标定、双区域合规细则：归口于 `docs/sdd.md` 与 `contracts/runtime_params.default.json`；
* 多代理目录白名单与主子 TODO 验收流程：归口于 `AGENTS.md`。

---

## 二、配置参数与符号说明

本文档涉及的环境控制参数均以符号化配置接口表达，严禁在业务代码或镜像层硬编码具体实例地址与密钥：

| 配置符号 / 环境变量 | 工程含义 | 默认 / 约束形态 | 权威归口 |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Node.js 运行环境标识 | `development` / `production`；为 `production` 时默认关闭调试路由 | 本文档 |
| `PCR_ENABLE_OPS_ROUTES` | `/v2/ops/*` 研发调试路由显式开关 | 布尔字符串（`"1"` 开启 / `"0"` 关闭）；生产环境强制 `"0"` | 本文档 |
| `PCR_DEPLOY_REGION` | 网关绑定部署区域 | `Global-Region` 或 `CN-Region`（严格物理隔离） | `docs/sdd.md` |
| `PCR_BFF_HOST` / `PCR_BFF_PORT` | BFF 进程监听地址与端口 | 容器内固定绑定 `0.0.0.0` 与内部端口 `8787` | 本文档 |
| `PCR_ORCHESTRATOR_HOST` / `PCR_ORCHESTRATOR_PORT` | 编排服务监听地址与端口 | 容器内绑定 `0.0.0.0` 与内部端口 `8788`，仅限内网通信 | 本文档 |
| `PCR_ORCHESTRATOR_URL` | BFF 访问编排服务的内部地址 | 容器内网使用服务名（如 `http://backend-orchestrator:8788`） | 本文档 |
| `PCR_BFF_DATA_DIR` / `PCR_ORCHESTRATOR_DATA_DIR` | 本地持久化数据目录 | 容器内挂载命名数据卷（如 `/data/bff`、`/data/orchestrator`） | 本文档 |
| `PCR_OIDC_JWKS_VERIFY` | Apple / Google OIDC 公钥强制验签开关 | 生产环境强制 `"1"`；本地无网单测可为 `"0"` | `docs/sdd.md` |
| `PCR_DOCKER_BFF_PORT` / `PCR_DOCKER_ORCHESTRATOR_PORT` / `PCR_DOCKER_WORKBENCH_PORT` | 宿主机映射端口覆盖变量 | 默认 `8787` / `8788` / `5179`；并发验证时可覆盖为非冲突端口 | 本文档 |
| `PCR_WORKBENCH_HOST` / `PCR_BFF_PROXY_TARGET` | 测试台架 Vite 监听地址与反向代理目标 | 宿主机默认 `127.0.0.1` 与 `http://127.0.0.1:8787`；容器内分别设为 `0.0.0.0` 与 `http://backend-bff:8787` | 本文档 |
| `PCR_SENTRY_DSN_BFF` / `PCR_SENTRY_DSN_ORCHESTRATOR` | BFF 与编排服务对接本区自建 GlitchTip 的 Sentry 协议 DSN | 双区独立配置，严禁跨区混用或硬编码入镜像；未配置时默认静默关闭云端错误上报 | 本文档 / `docs/sdd.md` |
| `PCR_CRASHLYTICS_ENABLED` | iOS 客户端区域构建或运行期 Firebase Crashlytics 采集开关 | 仅 `Global-Region` 允许开启；`CN-Region` 强制关闭（`"0"`） | `docs/sdd.md` |
| 声学与业务阈值参数（如 $L_{\text{target}}$、$T_{\text{hedge}}$、配额额度） | 运行期算法与声学参数 | 不在本规范固化常量，按运行时配置文件加载 | `contracts/runtime_params.default.json` |

---

## 三、核心部署与容器联调强制约束

### 3.1 环境与研发调试入口隔离红线
* **生产环境严禁暴露研发测试台架**：`tools/workbench/web` 仅限通过本机 `docker-compose.yml` 的 `dev` profile 或与生产数据完全隔离的测试环境运行，严禁部署至生产公网入口。
* **生产模式物理关闭 `/v2/ops/*` 路由**：当 `PCR_ENABLE_OPS_ROUTES=0` 或 `NODE_ENV=production`（且未显式开启）时，`backend-bff` 仅挂载客户端正式路由（`/healthz`、`/v2/bootstrap/*`、`/v2/auth/*`、`/v2/account/*`、`/v2/onboarding/*`、`/v2/streams/*`、`/v2/billing/*` 等），严禁挂载任何 `/v2/ops/*` 调试接口。
* **管理后台独立鉴权**：`admin-console` 上云后仅对内部运维/研发开放，前端建议托管至静态边缘平台并前置零信任身份网关（如 Cloudflare Access），配合后端既有 RBAC、MFA 与双人复核（Maker-Checker）机制。

### 3.2 零硬编码与零凭证入镜像约束
* **配置全量外置**：数据库连接、Redis 地址、对象存储端点与密钥、邮件/短信服务商配置、Apple/Google/X OAuth 客户端凭据及区域标识，必须全部通过环境变量或密钥托管服务注入。
* **严禁敏感文件进入构建上下文**：根目录 `.dockerignore` 必须排除 `.env`、`.env.*`（不含 `.env.example`）、`.workbench.secrets.json`、`.runtime-data/`、`*.pem`、`*.p8`、`*.p12`、`.git/`、`ios/`、`node_modules/` 与 `.venv/`。
* **运行期持久化权限**：容器内持久化密钥与状态文件须保持最小权限（`0600`），并挂载至独立 Docker Volume，避免容器重建导致联调数据丢失。

### 3.3 同构镜像与双区域物理隔离原则
* **单一镜像多区复用**：`backend-bff` 与 `backend-orchestrator` 采用同一套 Dockerfile 构建逻辑，通过启动环境变量区分 `Global-Region` 与 `CN-Region`，严禁为不同区域分叉维护不兼容的业务镜像。
* **无共享状态隔离**：`Global-Region`（海外云 + Cloudflare 边缘与 R2）与 `CN-Region`（中国大陆境内云 + 境内对象存储与加密审计库）严禁共享数据库、Redis 实例、对象存储桶或跨区内网互通。
* **本机与云端依赖映射**：本机 Docker 可按需启用 `infra` profile 运行 `PostgreSQL`、`Redis` 与兼容 S3 协议的 `MinIO`（平替 Cloudflare R2 / 云对象存储）；迁移至云端时仅替换连接端点与密钥环境变量，不改写业务路径。
* **双区独立可观测性后端（GlitchTip）**：`Global-Region` 与 `CN-Region` 各自独立部署自建开源 `GlitchTip` 实例，后端通过 Sentry 官方开源 SDK 读取本区 `PCR_SENTRY_DSN_BFF` / `PCR_SENTRY_DSN_ORCHESTRATOR` 上报；`CN-Region` 后端异常与客户端遥测数据严禁流向境外服务节点。

### 3.4 本机标准端口互斥纪律
* 本机 Docker 默认映射端口与宿主机 `make workbench` 共用标准端口（`8787` / `8788` / `5179`），日常使用时须**二选一互斥运行**，禁止同时抢占同一端口。
* 若需在宿主机常驻服务运行期间并行执行 Docker 冒烟验证，必须通过 `PCR_DOCKER_BFF_PORT`、`PCR_DOCKER_ORCHESTRATOR_PORT` 与 `PCR_DOCKER_WORKBENCH_PORT` 指定临时非冲突端口，验证结束后立即 `docker compose down` 回收。
* 自动化单元测试与 CI 门禁仍须严格遵守 `AGENTS.md` 规定，仅允许内存实例或系统动态端口（`:0`）。

### 3.5 容器运行时差异显式约束
* **`ffmpeg` 预装要求**：`backend-orchestrator` 容器镜像必须预装 `ffmpeg`，以保障离线响度归一化慢轨与音频处理在 Linux 环境下可用。
* **无 macOS `say` 语音底座**：Linux 容器不包含 macOS 原生 `say` 命令。容器内需试听真实人声时，须在配置中提供可用的云端 TTS 供应商密钥；未配置时自动回退至内置确定性音频兜底路径，仅用于接口与播放链路验证。
* **真机公网联调通道**：本机 Docker 阶段如需使用 iPhone 真机在移动网络下联调，可通过临时 Cloudflare Tunnel（`cloudflared`）暴露测试入口；该隧道仅限研发测试使用，严禁作为正式生产服务接入方式。

---

## 四、本机容器编排与日常操作命令

项目根目录提供统一编排文件 [docker-compose.yml](file:///Users/shi/workspace/Post_Comments_Reader/docker-compose.yml)、受版本控制的环境变量模板 [.env.example](file:///Users/shi/workspace/Post_Comments_Reader/.env.example) 与 [Makefile](file:///Users/shi/workspace/Post_Comments_Reader/Makefile) 快捷切换入口；本机运行配置统一维护在根目录 `.env`（已被 `.gitignore` 忽略、严禁入库），由 Docker Compose 通过 `env_file` 自动透传至 `backend-bff` 与 `backend-orchestrator` 容器（容器内部监听地址与卷路径由 `environment` 覆盖保护，不与宿主机冲突）：

* **一键环境切换（自动优雅停止旧环境，不删数据卷、不影响其他项目容器）**：
  ```bash
  make workbench               # 宿主机模式（默认；若本项目 Docker 容器运行中则先自动停止）
  make workbench-docker        # Docker 联调模式（若宿主机 workbench 运行中则先自动停止）
  make workbench-stop          # 仅停止宿主机 8787/8788/5179 进程
  make workbench-docker-stop   # 仅停止本项目 Docker 容器（保留命名数据卷）
  ```
* **按需细粒度调用 Docker Compose**：
  ```bash
  # 仅启动核心后端（贴近生产拓扑：BFF + Orchestrator）
  docker compose up --build

  # 启动全套本机仿云底座（核心后端 + PostgreSQL + Redis + MinIO，`infra` profile）
  docker compose --profile infra up --build

  # 验证生产模式禁用 `/v2/ops/*` 路由
  NODE_ENV=production PCR_ENABLE_OPS_ROUTES=0 docker compose up --build
  ```

---

## 五、迁移上云与正式发布准出核验清单

本机 Docker 全栈联调通过后，迁移至云端生产环境前须逐项核验以下事项：

* **镜像架构对齐**：Apple Silicon 本机默认构建 `linux/arm64` 镜像；若目标云平台为 x86 架构（如 Google Cloud Run 默认运行环境），须通过 `docker buildx build --platform linux/amd64`（或多架构清单）构建并推送镜像。
* **调试入口关闭验证**：生产部署后请求 `GET /v2/ops/users` 与 `GET /v2/ops/reports/dashboard` 必须返回 `404`，同时 `GET /healthz` 与 `GET /v2/bootstrap/auth-config` 返回 `200`。
* **OIDC 强制验签开启**：确认生产环境变量已配置 `PCR_OIDC_JWKS_VERIFY=1` 及对应正式 `appleAudiences` / `googleAudiences` / X `client_id` 与回调地址。
* **真实发信域名认证**：自有域名已在目标邮件/短信服务商（如 Resend / AWS SES）完成 SPF、DKIM、DMARC 解析校验，并实测向外部邮箱发送验证码成功。
* **真机端到端与支付沙盒验收**：在绑定正式域名的 TestFlight 真机环境下，完成 Sign in with Apple / Google / X 登录、StoreKit 2 沙盒订阅购买与服务端验签、真实音频流播报与账号彻底擦除验收。
* **分区域崩溃与错误追踪验收**：核验 `CN-Region` 客户端未向境外 Firebase Crashlytics 发送任何遥测请求，且 `Global-Region` 与 `CN-Region` 后端异常分别上报至本区独立 `GlitchTip` 实例，并确认 `beforeSend` 脱敏钩子未泄漏原帖正文、原始外链、邮箱或登录凭证。
