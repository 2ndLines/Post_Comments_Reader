# Unified Server 编码与安全规约（`apps/server`）

## 1. 角色入口物理分离与架构边界
* **多入口同库隔离**：正式客户端网关（`src/entry/bff.ts`）统一挂载 `/v3/*` 客户端契约路由（含 `DELETE /v3/account/erasure`），物理禁止注册或引用任何 `/v2/ops/*` 路由；管理端入口（`src/entry/admin-api.ts`）独立进程运行并强制使用列级受限数据库角色；流水线核心经 `./pipeline` 与 `./ops-ports` 导出供 `apps/testbench/runner` 进程内调用。
* **每会话请求签名（HMAC v3）**：强制签名路由（`DELETE /v3/account/erasure`、`POST /v3/streams/orchestrate`）使用与 iOS 端一致的每会话区域绑定 HMAC v3 规范串（`UPPER(METHOD)\nPATH\nREGION\nTIMESTAMP_SEC\nNONCE\n` 拼接原始体 UTF-8 字节，密钥为解密后的 `requestSigningKey`）。
* **服务端硬编码来源标签**：进入编排、模型基座与熔断器的请求必须由入口层硬编码注入封闭枚举 `callerSource`，严禁信任客户端请求头或请求体自报来源；测试台架流量（`workbench_*`）的错误严禁计入生产熔断器。
* **生产启动默认阻断（Fail-Closed）**：当 `NODE_ENV === "production"` 时，若未开启 `OIDC` / `StoreKit` 验签、缺失区域签名密钥或 `PCR_EMAIL_HASH_PEPPER` / `PCR_ACCOUNT_SCOPE_PEPPER`、或混入开发默认密钥与调试开关（`PCR_ENABLE_DEBUG_PASSWORD_LOGIN=1`、`PCR_DEV_SEED_ACCOUNTS=1`），服务启动阶段必须立即抛错终止。

## 2. 身份剥离、双域加密存储与双层毫点账本
* **编排与模型层零用户身份**：`src/modules/{editorial,llm-substrate,tts-substrate}/` 内严禁出现 `userId` 或 `user_id` 标识符，仅允许传递 `ephemeralTaskId`。
* **公私双域缓存与密码学擦除**：缓存域取客户端声明与服务端非免登公开源判定的最严值（任一非公开即锁定 `PRIVATE`）；`PRIVATE` 产物按 `accountScopeHash` 隔离并以每用户独立 `DEK`（`AES-256-GCM` 信封加密）落盘，严禁写入明文目录；注销擦除须在同一闭环内吊销会话、销毁用户 `DEK`、清理私有前缀并假名化账本关联。
* **双层计量与公共缓存扣点**：底层模型调用按厂商原口径记录真实用量与货币微单位（`*_micros`）；用户侧在同一数据库事务行锁下以整数毫点（`*_mc`）核销，主备容错切流取 `Math.min(actualMc, primaryEquivalentMc)` 确保容错不加价；跨账号命中有效 `PUBLIC` 音频缓存时底层厂商成本记 `0`，按 `charge_shared_cache_hit` 策略仅核销语音合成毫点。
* **管理端权限防线**：数据库 `admin_limited` 角色物理撤销密文列（`*_enc`）与 `user_keys` 查询权限及审计表改删权限；日常默认 `viewer` 只读角色，提权及敏感写操作强制校验有效窗口内的 `Passkey` 重验记录与必填原因，未登记路由在表驱动权限拦截器启动期直接报错。

## 3. 提交前强制防御自检项
* 所有数值参数与时间戳入参必须先经 `Number.isFinite` / `Number.isSafeInteger` 校验（阻断 `NaN`、`Infinity` 绕过比较运算符）；过期、防重放与重验窗口逻辑必须支持注入时钟函数 `nowMs` 以便确定性测试；连接中断时 `AbortSignal` 须级联终止子进程（如 `ffmpeg`）并清理临时缓冲。
