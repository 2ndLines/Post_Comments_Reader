# Unified Server 研发与安全规约（`apps/server`）

> 适用架构决策：D-A、D-B、D-D、D-E、D-H、D-K（见 `.agents/rules/architecture-decisions.md`）；详设见 [docs/lld/backend.md](../../docs/lld/backend.md)；路由与契约步骤见 `.agents/rules/zod-openapi.md`。

## 1. 常用验证命令

- 增量快检：`pnpm --filter @pcr/server run lint && pnpm --filter @pcr/server run typecheck && pnpm --filter @pcr/server run test`
- 模块门禁（含故障注入金丝雀）：`node scripts/harness/run-gate.mjs --suite server`
- 路由对齐与覆盖率：`make verify-api-routes`、`pnpm --filter @pcr/server run test:coverage`

## 2. 进程角色、模块边界与数据一致性

- **同库按角色分离进程**：`src/entry/bff.ts` 仅挂载 `/v3/*` 客户端路由，物理零 `/v2/ops/*`；`src/entry/admin-api.ts` 独立部署并独占列级禁读数据库角色 `admin_limited`；流水线经 `./pipeline` 与 `./ops-ports` 导出供 `apps/testbench/runner` 库级调用。
- **热路径留 `bff` 进程内**：编排、合成与计量保持在 `bff` 进程内，不自行拆分新进程或服务（拆分条件见 [docs/hld.md §8.1](../../docs/hld.md#81-结构性演进触发条件)）；`admin` 仅调用他模块公开接口，不直接读写他模块表。
- **存储与异步归属**：流式会话放 PostgreSQL（`stream_sessions`），不放进程内存（须支持跨实例续传）；Redis 仅存可丢失短期状态（nonce、限流、single-flight），不放账务权威数据；注销擦除、导出、保留期清理与对账归口 BullMQ 异步任务（D-D，未引入前先上报，不自建定时器）。

## 3. 安全、双域加密与双层毫点计量

- **签名与来源标签**：强制签名路由以 `packages/contracts/src/routes.ts` 中 `hmacRequired: true` 为唯一来源，HMAC v3 验签先于 zod 解析；入口层硬编码注入封闭枚举 `callerSource`，`workbench_*` 错误严禁计入生产熔断器。
- **生产 Fail-Closed**：`NODE_ENV === "production"` 下缺失 OIDC/StoreKit 验签、区域签名密钥或 `PCR_EMAIL_HASH_PEPPER` / `PCR_ACCOUNT_SCOPE_PEPPER`，或开启调试开关（`PCR_ENABLE_DEBUG_PASSWORD_LOGIN=1`、`PCR_DEV_SEED_ACCOUNTS=1`）时启动即抛错退出。
- **双域缓存与密码学擦除**：缓存域取端云最严并集（非公开即锁定 `PRIVATE`）；`PRIVATE` 按 `accountScopeHash` 隔离并以每用户 `DEK`（`AES-256-GCM`）加密落盘；注销须在同一闭环吊销会话、销毁 `DEK`、清理私有前缀并假名化账本。
- **事务核销**：
  - 额度核销统一走 `QuotaService.settleCall`（单事务行锁 + 业务幂等键）；底层记厂商原口径与 `*_micros`，用户侧核销 `*_mc`。
  - 容错切备取 `Math.min(actualMc, primaryEquivalentMc)`；跨账号命中 `PUBLIC` 音频缓存时底层成本记 `0`，受 `charge_shared_cache_hit` 控制。
- **管理防线**：`admin_limited` 撤销 `*_enc`、`user_keys` 查询及审计表改删权限；敏感写操作校验 `Passkey` 重验窗口与原因；未登记权限的路由启动即报错。

## 4. 编码防御与服务端测试差异（通用守卫见 `.agents/rules/testing-discipline.md`）

- 数值与时间戳入参须经 `Number.isFinite` / `Number.isSafeInteger` 校验；超时与重验逻辑注入 `nowMs` 时钟；连接断开时 `AbortSignal` 级联中止子进程（如 `ffmpeg`）并清理临时缓冲。
- 测试分层：`tests/*.test.ts`（单元/服务）、`tests/component/*.component.test.ts`（内存替身装配）、`tests/int/*.int.ts`（真实依赖，经 `vitest.config.ts` 收录）、`tests/e2e/`（真实子进程动态端口）。
- 计费、行锁与幂等改动须在 Postgres 运行并发用例，并在提交信息附 `Mutation-Proof`；`verify-anti-false-green` 守卫函数与块覆盖率下限。
