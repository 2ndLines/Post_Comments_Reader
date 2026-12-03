# Post&Comments Reader 架构治理 · 08 库与组件规范治理台账

| 项 | 内容 |
| --- | --- |
| 文档版本 | v1.2（2026-12-02） |
| 文档类型 | 架构治理台账（规范偏离登记、风险定级、任务线编排与整改收口跟踪） |
| 读者 | 负责人；参与服务端、Web 前端、iOS 与工程基建研发的工程师及 AI 编码代理 |
| 事实依据 | 仓库全栈源码与配置文件静态实测（截至 2026-12-02）；各第三方库与平台框架官方文档（经 Context7 与 Apple 开发者文档核对）；[07 技术选型与总体架构](../hld.md) 及 [ADR 0003–0014](../adr/) |
| 主管收录范围（In-Scope） | 1. 仓库已引入的第三方库、平台框架、系统组件与工程工具链中，未按官方规范或最佳工程实践实施的偏离项；<br>2. 已在 ADR 或总体架构中采纳但尚未落地、当前由手写代码替代的组件缺口；<br>3. 上述条目的风险定级、代码证据索引、目标修正方向与治理状态跟踪；<br>4. 上述待办条目的开发任务线划分、阶段推进顺序与跨线依赖编排（跨域关联业务缺口、Harness 积压项与真机验收仅作归口引用） |
| 绝对排他范围（Out-of-Scope） | 1. 产品业务需求、合规条款与配额数值定义（归口 [主 PRD](../prd/prd.md)）；<br>2. 技术选型决策过程与新增/变更选型审批（归口 [07 技术选型与总体架构](../hld.md) 与 [docs/adr/](../adr/)）；<br>3. 依赖版本号全量清单（归口 [05 工具链与资源](toolchain-and-resources.md)）；<br>4. 单个整改任务的逐行实现方案、提交记录与未标定性能调优参数 |
| 当前状态 | 生效中。作为全栈规范治理的统一跟踪登记表，随整改合入持续更新状态 |

---

## 1. 代号、分级与状态定义说明

本文档采用统一代号体系标记治理条目，所有代号语义与约束如下表所示：

| 类别 | 代号 | 含义说明 | 约束与归口 |
| --- | --- | --- | --- |
| 分域编号前缀 | `S-*` | 服务端运行时、数据存储、安全鉴权、子进程与上游适配层条目 | 归口 `apps/server`、`apps/testbench/runner` |
| 分域编号前缀 | `C-*` | 跨端结构化契约与 Schema 生成层条目 | 归口 `packages/contracts`、`packages/config-schema` |
| 分域编号前缀 | `W-*` | Web 前端应用与共享 UI 组件层条目 | 归口 `packages/ui`、`apps/admin-web`、`apps/testbench/web` |
| 分域编号前缀 | `I-*` | iOS 客户端第三方库、Apple 系统框架与构建工程层条目 | 归口 `ios/` |
| 分域编号前缀 | `T-*` | 工程工具链、测试基建、容器运行时与 CI/CD 流水线条目 | 归口根目录工具配置、`Dockerfile`、`.github/workflows/`、`eval/` |
| 分域编号前缀 | `G-*` | 已在 ADR 或总体架构中采纳但尚未安装落地的组件缺口 | 归口对应 ADR 与 [07 §8](../hld.md#8-演进触发条件未验证假设与实现差距) |
| 优先级分级 | `P0` | 上线阻断级：直接引发进程崩溃、付费丢单、认证/防护失守、核心功能空壳或发版流水线失败 | 须在正式发版前全部清零 |
| 优先级分级 | `P1` | 高风险级：引发跨云兼容故障、凭证丢失、并发打满、迁移失控或跨端测试盲区 | 须在阶段收口前完成治理 |
| 优先级分级 | `P2` | 中风险级：影响性能表现、并发健壮性、协议演进或工程一致性 | 按迭代计划有序收口 |
| 优先级分级 | `P3` | 低风险优化级：局部工程整洁度与扩展性改进 | 随邻近改动顺带收口 |
| 治理状态 | `待治理` | 尚未开始实施整改 | 初始登记默认状态 |
| 治理状态 | `部分完成` | 核心子项已落地，仍有明确残余项未收口 | 须在备注或现状中标注已完成与未完成边界 |
| 治理状态 | `已收口` | 已按官方规范重构完毕并通过对应自动化测试与门禁验证 | 变更状态前须留存验证证据 |
| 任务线代号 | `L1`–`L6` | 按写路径隔离与端云耦合度划分的开发任务线编号 | 归口本文档 §4.1，用于拆分并发与串行任务卡 |
| 里程碑阶段 | `M1` / `M2` / `M3` | 分阶段推进里程碑：`M1` 上线阻断清零、`M2` 契约升级与全栈生产化、`M3` 架构终态与发版验收 | 归口本文档 §4.2，约束跨线先后依赖 |

---

## 2. 已引入库与组件规范偏离登记表

### 2.1 服务端与数据基础设施层（`S-*`）

| 编号 | 库 / 组件 | 优先级 | 状态 | 项目现状（代码证据） | 偏离官方规范与实际风险 | 修正方向 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **S-01** | `pg`（node-postgres） | `P0` | `待治理` | [postgres-db.ts](../../apps/server/src/platform/db/postgres-db.ts#L886-L894)、[pg.ts](../../apps/testbench/runner/src/store/pg.ts#L1603-L1610) 创建 `new Pool(...)` 后均未注册 `error` 事件监听，未透传 `ssl`、`statement_timeout` 等生产参数 | 官方文档明确要求监听 `Pool` 的 `error` 事件：空闲连接因网络波动或数据库重启断开时会抛出后台错误，未监听将导致 Node.js 进程直接崩溃；缺少语句超时与 TLS 配置会放大慢查询耗尽连接池的风险 | 为全部 `Pool` 实例绑定 `pool.on("error", ...)` 结构化日志监听；透传 `ssl`、`statement_timeout`、`application_name` 参数 |
| **S-02** | `ioredis` | `P0` | `待治理` | [client.ts](../../apps/server/src/platform/redis/client.ts#L166-L207) 主客户端及 `duplicate()` 生成的订阅客户端均未监听 `error` 事件；Lua 脚本每次调用 `eval(...)`；`close()` 仅调用 `quit()` | 未监听 `error` 事件在 Redis 瞬断或认证异常时会触发未捕获事件导致进程退出；每次 `eval` 重复传输完整 Lua 源码，未采用官方 `defineCommand`（内部自动走 `EVALSHA` 缓存脚本）；断连状态下 `quit()` 可能挂起且缺 `disconnect()` 兜底 | 为主连接与订阅连接均绑定 `error` 事件监听；使用 `defineCommand` 注册全部 Lua 脚本；透传 `tls`、`retryStrategy` 并在 `close()` 中为 `quit()` 增加超时与 `disconnect()` 兜底 |
| **S-03** | `hono` + `@hono/node-server` | `P0` | `部分完成` | 2026-12-03 已完成 `@pcr/server`（[bff.ts](../../apps/server/src/entry/bff.ts)、[admin-api.ts](../../apps/server/src/entry/admin-api.ts)、[admin-ops-routes.ts](../../apps/server/src/entry/admin-ops-routes.ts) 与 `client-gateway`）向 `@hono/zod-openapi` 的全量迁移，清除了 `admin-api.ts` 手写路径字面量并在 [openapi-router.ts](../../apps/server/src/platform/http/openapi-router.ts) 区分 `HTTPException(400/401/403/415)`；残余项：`bff.ts` 仍手写 `ReadableStream` 拼装 SSE，未捕获非预期异常无结构化日志，且 `bff.ts` 与 `admin-api.ts` 裸调 `serve()` 无信号优雅停机 | 官方提供 `hono/streaming` 的 `streamSSE` 管理帧格式、响应头与客户端断连回调；非预期 `onError` 需记录脱敏错误日志；Node 适配层要求自行处理 `SIGINT`/`SIGTERM` 优雅关闭，否则滚动发布将强行掐断在途流式会话与事务 | 剩余项：改用 `streamSSE`；非预期异常补充脱敏结构化日志；统一实现 `SIGINT`/`SIGTERM` 优雅停机（关闭 HTTP 监听、DB Pool、Redis） |
| **S-04** | `@aws-sdk/client-s3` + `s3-request-presigner` | `P1` | `待治理` | [dual-domain-object-store.ts](../../apps/server/src/platform/storage/dual-domain-object-store.ts#L74-L191) 构造 `S3Client` 未设校验和策略、超时与重试，无 `destroy()`；手动读取 `err.name` / `$metadata` 判 404；手写 `do...while` 分页循环 | SDK `v3.729+`（当前依赖 `^3.1178.0`）默认启用 `requestChecksumCalculation: "WHEN_SUPPORTED"`，会在上传与预签名请求中自动附加默认 CRC32 校验和或 `aws-chunked` 编码，对阿里云 OSS、Cloudflare R2、SeaweedFS、MinIO 等第三方 S3 兼容存储存在已知兼容性故障；未采用官方 `NoSuchKey` 类型与 `paginateListObjectsV2` 分页器 | 显式配置 `requestChecksumCalculation: "WHEN_REQUIRED"` 与 `responseChecksumValidation: "WHEN_REQUIRED"`；改用 `NoSuchKey` / `S3ServiceException` 判错与 `paginateListObjectsV2`；补充超时重试与 `destroy()` 生命周期释放 |
| **S-05** | `drizzle-orm` + `drizzle-kit` | `P1` | `待治理` | [apps/server/drizzle/](../../apps/server/drizzle) 缺少 `meta/` 目录，SQL 为手工编号编写；[database-port-contract.int.ts](../../apps/server/tests/int/database-port-contract.int.ts#L63-L81) 手写 `readdirSync` + `client.query` 逐个执行 | 脱离了 `drizzle-kit generate` 的快照与变更账本管理（直接运行 `drizzle-kit generate` 会重复生成全量建表 SQL）；缺少官方 `drizzle-orm/node-postgres/migrator` 的 `migrate()` 版本表追踪，生产迁移无法幂等记录已执行历史 | 对齐 `drizzle-kit` 官方迁移目录结构与快照，改用 `drizzle-kit generate` 生成迁移并通过 `migrate()` 执行与校验 |
| **S-06** | `@noble/hashes`（`argon2idAsync`） | `P2` | `待治理` | [recovery-codes.ts](../../apps/server/src/modules/admin/recovery-codes.ts#L16-L20) 在 Node.js 主线程以 `m=64MiB, t=3` 参数串行循环执行多轮纯 JS 版 Argon2id（且恢复码记录仅存于内存 `Map`） | `@noble/hashes` 的 `argon2idAsync` 仍在主线程事件循环上分段同步计算，高成本参数连续执行会引发秒级 CPU 与内存尖峰并阻塞同进程 HTTP 请求；内存存储会导致进程重启后恢复码失效 | 将高成本 Argon2id 计算卸载至 `worker_threads` 或改用原生绑定 / Node 内置密码哈希原语，并将恢复码哈希元数据持久化至数据库 |
| **S-07** | `js-yaml` | `P2` | `待治理` | [config-loader.ts](../../apps/server/src/platform/config/config-loader.ts#L55-L59) 及 `apps/testbench/runner` 多处裸调 `parseYaml(raw)`；[apps/server/package.json](../../apps/server/package.json) 运行时为 `js-yaml@^5.5.0` 而类型包为 `@types/js-yaml@^4.0.9` | 默认 `DEFAULT_SCHEMA` 会将未加引号的日期字面量静默转为 JS `Date` 对象，易引发 Zod 字符串校验意外失败；未传 `filename` 上下文不利于报错定位；运行时与类型包跨大版本失配 | 统一传入 `{ schema: JSON_SCHEMA, filename }`；对齐 `js-yaml` 与类型定义版本 |
| **S-08** | Apple 内购服务端验签与 OIDC JWKS | `P0` | `待治理` | [subscription-sync-service.ts](../../apps/server/src/modules/client-gateway/subscription-sync-service.ts#L68-L173) 与 [bff.ts](../../apps/server/src/entry/bff.ts#L172-L180) 仅有本地 HS256 对称密钥假验签；[session-auth.ts](../../apps/server/src/modules/client-gateway/session-auth.ts#L36-L42) 仅声明 `AppleIdentityVerifierPort` 接口而全仓无生产实现 | 未引入 Apple 官方服务端库 `@apple/app-store-server-library`（校验 Apple Root CA 证书链与 OCSP 状态），也未引入标准 JWT/JWKS 库（如 `jose`）校验 Apple 登录 `id_token`（含 `iss`、`aud`、`exp`、`nonce`），导致生产环境苹果登录与内购验签均不可用 | 引入 `@apple/app-store-server-library` 实现 StoreKit JWS 与 App Store Server Notifications Webhook 验签；引入 `jose` 实现 Apple OIDC JWKS 验签（含公钥缓存刷新与 `nonce` 校验） |
| **S-09** | `hono` 安全与防滥用中间件 | `P0` | `待治理` | [bff.ts](../../apps/server/src/entry/bff.ts#L1084-L1211) 与 [admin-api.ts](../../apps/server/src/entry/admin-api.ts#L1794-L1844) 未挂载 `hono/body-limit`、`hono/secure-headers`、`hono/request-id` | 全部写接口直接 `c.req.text()`/`c.req.json()` 且无字节上限，恶意超大载荷可直接打爆 Node.js 内存（OOM）；缺少标准安全响应头；缺少贯穿正常与错误响应的统一 Request ID | 按路由层级挂载 Hono 官方 `bodyLimit`、`secureHeaders` 与 `requestId` 中间件 |
| **S-10** | Node.js `child_process` + `ffmpeg` / `ffprobe` | `P1` | `待治理` | [audio-postproc.ts](../../apps/server/src/modules/tts-substrate/audio-postproc.ts#L80-L185) 未限制并发子进程数；`stdout`/`stderr` 缓冲无字节上限；`readAudioProbeInfo` 每次将音频写入 `/tmp` 临时文件再读取 | 高并发流式合成时无上限拉起 `ffmpeg` 会瞬间耗尽 CPU 与内存；异常输出会撑爆缓冲；私有音频落盘 `/tmp` 后若进程异常终止会在宿主机残留明文音频文件，触碰私有音频播完即删合规红线 | 增加子进程并发信号量与输出缓冲上限；改用内存管道（`pipe:0` / `stdin`）向 `ffmpeg`/`ffprobe` 输流，避免私有音频落盘 |
| **S-11** | 云 KMS 信封加密（`KmsWrapperPort`） | `P1` | `待治理` | [envelope-kms.ts](../../apps/server/src/platform/kms/envelope-kms.ts#L114-L160) 仅有进程内存静态密钥实现 `LocalAesMasterKeyWrapper`，未集成云 KMS SDK | 生产环境无法依赖内存明文主密钥托管每用户 DEK，缺乏硬件安全模块（HSM）隔离、密钥轮换与访问审计能力 | 集成 `@aws-sdk/client-kms`（海外区）与阿里云 KMS SDK（国内区）实现生产 `KmsWrapperPort` |
| **S-12** | 多供应商 LLM 原生 `fetch` 适配器 | `P2` | `部分完成` | 2026-12-03 已将 [shared.ts](../../apps/server/src/modules/llm-substrate/adapters/shared.ts)、[hedged-gateway.ts](../../apps/server/src/modules/tts-substrate/hedged-gateway.ts)、[audio-postproc.ts](../../apps/server/src/modules/tts-substrate/audio-postproc.ts) 与 [local-tts-synthesizer.ts](../../apps/server/src/modules/client-gateway/local-tts-synthesizer.ts) 的超时与取消桥接统一迁至 Node 26 原生 `AbortSignal.timeout` + `AbortSignal.any`；残余项：[anthropic.ts](../../apps/server/src/modules/llm-substrate/adapters/anthropic.ts#L73-L95) 与 [gemini.ts](../../apps/server/src/modules/llm-substrate/adapters/gemini.ts#L15-L145) 中 `compileMessages` 仍将多轮 `assistant` 消息拼入单条 `user` 文本，且 `gemini.ts` 手写 `/v1/interactions` 与自定义 revision 头 | 定时器句柄泄漏风险已消除；扁平拼接多轮消息仍破坏原生角色语义与提示词缓存，手写非标协议在供应商升级字段时易静默失效 | 保持多供应商网关抽象边界不变，底层适配器改用官方 SDK（`@anthropic-ai/sdk`、`@google/genai`、`openai`）或按官方多轮协议规范重构 |

---

### 2.2 跨端契约层（`C-*`）

| 编号 | 库 / 组件 | 优先级 | 状态 | 项目现状（代码证据） | 偏离官方规范与实际风险 | 修正方向 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **C-01** | `@asteasolutions/zod-to-openapi` | `P1` | `待治理` | [codegen.ts](../../packages/contracts/src/codegen.ts#L300-L384) 绕过官方 API，直接向内部标为 `@deprecated`（慎用）的 `zodToOpenAPIRegistry` 写入 `_internal: { refId }`，被迫锁定 `~9.1.0` 并手写 `fixNullableRefs`；所有路由硬编码只输出 `400`/`401`/`403` 错误响应，未建模 `query` 参数 | 直接操作内部私有元数据易随版本更新失效；缺少按路由错误状态（如 `402`/`404`/`409`）与查询参数使生成的 OpenAPI 不完整，迫使各端手写补丁 | 改用官方 `extendZodWithOpenApi(z)` + `registry.register()` / `.openapi()`（或 Zod 4 `.meta({ id })` 官方互操作）；在路由注册表补全 `query` 参数与按路由错误状态 |
| **C-02** | `zod`（v4） | `P2` | `待治理` | [zod-introspection.ts](../../packages/contracts/src/zod-introspection.ts#L12-L16) 读取内部私有结构 `schema._zod.def.checks` 支撑自研 [swift-emitter.ts](../../packages/contracts/src/swift-emitter.ts) | 依赖 Zod 内部实现细节（面向底层库作者，非稳定业务接口），维护自研 Swift 代码生成器长期成本高 | 随 iOS 全量迁完 `swift-openapi-generator` 后，按 [07 §8](../hld.md#8-演进路线中的结构变化) 退役 `swift-emitter.ts` 与 `zod-introspection.ts` |

---

### 2.3 Web 前端与共享 UI 组件层（`W-*`）

| 编号 | 库 / 组件 | 优先级 | 状态 | 项目现状（代码证据） | 偏离官方规范与实际风险 | 修正方向 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **W-01** | `shadcn/ui` + `radix-ui` + `tw-animate-css` + `cn`（迁至 `antd@6`） | `P1` | `已收口` | 2026-12-02 已完成底座与双端接入（合入 `8891dbf`、`ae1a3bd`、`4736328`）：[packages/ui/package.json](../../packages/ui/package.json) 已将 `react`/`react-dom`/`antd`/`@ant-design/*`/`dayjs` 移入 `peerDependencies`；冗余依赖 `shadcn`/`cn`/`radix-ui`/`tw-animate-css`/`class-variance-authority` 已清理；[packages/ui/src/index.ts](../../packages/ui/src/index.ts) 导出 `PcrUiProvider`、`ErrorBoundary` 与 `createZodAntdRule`，[DetailDrawer.tsx](../../packages/ui/src/components/DetailDrawer.tsx) 等基础与复合组件已迁至 `antd@6`（真模态 `Drawer` + `destroyOnHidden`）并通过 `check-workspace-deps.test.mjs` 与 `jsdom` 测试 | 原风险（非真模态抽屉、CLI 污染生产依赖、多 React 实例冲突）已消除 | 已按 [ADR 0014](../adr/0014-web-ui-antd.md) 完成收口 |
| **W-02** | `tailwindcss` v4 + `@tailwindcss/vite` | `P2` | `已收口` | 2026-12-02 已完成双端样式入口对齐（合入 `8891dbf`）：[apps/admin-web/src/index.css](../../apps/admin-web/src/index.css) 与 [apps/testbench/web/src/index.css](../../apps/testbench/web/src/index.css) 顶部均统一声明 `@layer theme, base, antd, components, utilities;`，已移除 `shadcn/tailwind.css` 与 `@theme inline` 同名自引用变量，底层语义令牌收口至 [tokens.css](../../packages/ui/src/styles/tokens.css) | 原风险（循环变量引用、样式漂移与 `antd` 层级覆盖冲突）已消除 | 已按 [ADR 0014](../adr/0014-web-ui-antd.md) 完成收口 |
| **W-03** | `react`（19）渲染纯度与前端组件测试 | `P1` | `已收口` | 2026-12-02 已完成整改（合入 `8891dbf`、`ae1a3bd`、`4736328`）：[ConfirmAction.tsx](../../packages/ui/src/components/ConfirmAction.tsx) 已消除渲染函数体直接调用 `Date.now()`（改为受控时钟/状态定时器与提交回调实时读取）；`packages/ui`、[apps/admin-web/vitest.config.ts](../../apps/admin-web/vitest.config.ts) 与 [apps/testbench/web/vitest.config.ts](../../apps/testbench/web/vitest.config.ts) 均已切换至 `jsdom` + `@testing-library/react` 并拦截拒绝 `[antd:` 弃用告警（注：`packages/ui` 保留少量 `renderToStaticMarkup` 纯静态文案断言，交互测均走 `jsdom`） | 原风险（渲染期非纯调用、静态字符串测试盲区）已消除 | 已完成渲染纯度修复与三端 `jsdom` 交互测试基建落地 |
| **W-04** | `@tanstack/react-table`（随 `antd@6` `Table` 替代） | `P3` | `部分完成` | 2026-12-02 [ResourceTable.tsx](../../packages/ui/src/components/ResourceTable.tsx) 内部渲染已迁至 `antd@6` `Table` 并支持响应外部 `pageSize` 变更（合入 `8891dbf`）；为保持未迁移 `admin-web` 视图的 `ColumnDef` 类型兼容，[packages/ui/package.json](../../packages/ui/package.json) 与 [apps/admin-web/package.json](../../apps/admin-web/package.json) 暂留 `@tanstack/react-table` | 动态 `pageSize` 失效已修复；残留 `ColumnDef` 适配层与额外依赖待清理 | 待 `admin-web` 业务视图迁完 `antd` 列定义与服务端分页后卸载 `@tanstack/react-table` |
| **W-05** | `React` 应用级容错（`ErrorBoundary`）与接口接线 | `P1` | `部分完成` | 2026-12-02 已收口 `ErrorBoundary`（合入 `8891dbf`、`ae1a3bd`、`4736328`）：[ErrorBoundary.tsx](../../packages/ui/src/components/ErrorBoundary.tsx) 已落地并接入 [apps/admin-web/src/App.tsx](../../apps/admin-web/src/App.tsx) 与 [apps/testbench/web/src/App.tsx](../../apps/testbench/web/src/App.tsx) 顶层及视图层；但 [admin-api-client.ts](../../apps/admin-web/src/lib/admin-api-client.ts#L560) 的 `createAdminApiClient` 在前端视图中仍零调用，管理后台仍运行在静态样例数据上 | 整页白屏容错已补齐；管理后台未与真实 `admin-api` 联调打通，前后端契约差异在上线前仍无法暴露 | 剩余项：按 [ADR 0014](../adr/0014-web-ui-antd.md) 以 `callRoute` + TanStack Query 替换假数据接入真实 `admin-api` |

---

### 2.4 iOS 客户端与 Apple / 第三方框架层（`I-*`）

| 编号 | 框架 / 组件 | 优先级 | 状态 | 项目现状（代码证据） | 偏离官方规范与实际风险 | 修正方向 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **I-01** | `swift-openapi-generator` + `swift-openapi-runtime` + `swift-openapi-urlsession` | `P1` | `部分完成` | 生产传输层已于 2026-12-01 切换为官方 `URLSessionTransport`；但 [ConvergedAPIClientFactory.swift](../../ios/ConvergedAPI/ConvergedAPIClientFactory.swift#L13-L221) 中仍有：① `SessionHeadersMiddleware` 第 66 行无条件硬编码覆盖 `Accept: application/json`；② `HTTPErrorMiddleware` 将全部非 2xx 转为异常绕过生成 `Output` 枚举；③ 业务服务每次请求新建 `Client` 未注入 `any APIProtocol`，测试仍残留 `DataFetchClientTransport`；④ SSE 与二进制下载仍手写，未迁入生成客户端与 `asDecodedServerSentEventsWithJSONData`（对照 [ADR 0011](../adr/0011-ios-network-swift-openapi-generator.md)） | 硬编码 `Accept: application/json` 会破坏 SSE（`text/event-stream`）与二进制音频下载（`application/octet-stream`）的内容协商；绕过 `Output` 枚举削弱类型安全；不注入 `APIProtocol` 导致业务单测与传输层强耦合 | 移除无条件 `Accept` 覆盖（由生成器按契约设置）；契约补全错误状态后按 `Output` 枚举处理；服务改依赖 `any APIProtocol` 并删除 `DataFetchClientTransport`；将 SSE 与二进制下载迁入生成客户端 |
| **I-02** | `Firebase`（`FirebaseCore` / `FirebaseCrashlytics`） | `P0` | `待治理` | [ios/project.yml](../../ios/project.yml#L24-L26) 对 Firebase 使用 `from: 13.2.0` 浮动版本且仓库未提交 `Package.resolved`；[PostCommentsReaderApp.swift](../../ios/App/AppShell/PostCommentsReaderApp.swift#L8-L9) 在 SwiftUI `App.init()` 直接调 `FirebaseApp.configure()`；[ios/project.yml](../../ios/project.yml#L277-L298) 的 Crashlytics dSYM 上传脚本漏配官方要求的 `$(TARGET_BUILD_DIR)/$(EXECUTABLE_PATH)` 等输入文件，且将整个 `PostCommentsReaderIntl` target 的 `ENABLE_USER_SCRIPT_SANDBOXING` 设为 `NO` | 浮动版本叠加无锁文件会破坏本地与 CI 构建可复现性；官方 SwiftUI 指南推荐经 `@UIApplicationDelegateAdaptor` 在 `didFinishLaunchingWithOptions` 初始化以确保生命周期与代理钩子稳定；Xcode 15+ 缺失完整 `Input Files` 易致 dSYM 上传失败、崩溃堆栈无法符号化，关闭整个 target 脚本沙盒降低构建安全基线 | 改为 `exactVersion` 并提交 `Package.resolved`；改由 `@UIApplicationDelegateAdaptor` 初始化 Firebase；按官方文档补齐 dSYM 脚本全部 `inputFiles` 并恢复 `ENABLE_USER_SCRIPT_SANDBOXING: YES` |
| **I-03** | `SwiftUI` + `Observation` / `Combine` | `P2` | `待治理` | [.swiftlint.yml](../../ios/.swiftlint.yml#L47-L51) 已强制禁用 `ObservableObject` 并采用 `@Observable`，但 [EmailSignInView.swift](../../ios/App/Features/SignIn/EmailSignInView.swift#L7)、[AppRootView.swift](../../ios/App/AppShell/AppRootView.swift#L9)、[AppRootModel+Wiring.swift](../../ios/App/AppShell/AppRootModel+Wiring.swift#L133)、[SiteGatedCaptureCoordinator.swift](../../ios/App/Features/AddLink/SiteGatedCaptureCoordinator.swift#L16) 等多处仍混用 `Combine` 的 `Timer.publish`、`CurrentValueSubject`、`AnyCancellable` | 在 Swift 6 严格并发与 iOS 18 `@Observable` 体系中混用 Combine 轮询与订阅会增加主线程定时唤醒负担及取消生命周期维护复杂度 | 视图层定时轮询改用 SwiftUI `.task` + `Task.sleep` 或事件驱动；跨组件状态订阅统一迁至 `Observation` / `AsyncStream` |
| **I-04** | `XcodeGen` + `SwiftLint` | `P2` | `待治理` | [ios/project.yml](../../ios/project.yml) 尚未验证重新生成工程时保留 `Package.resolved` 的机制；[.swiftlint.yml](../../ios/.swiftlint.yml#L1-L5) 排除了整个 `Tests` 目录 | `Tests/` 下的测试源码绕过了 SwiftLint 对强制解包、`@unchecked Sendable` 等并发与安全红线的静态检查 | 验证并固化 XcodeGen 保留 `Package.resolved` 流程；为 `Tests/` 启用适配规则集的 SwiftLint 检查（仅放宽文件/函数长度等非红线项） |
| **I-05** | `StoreKit 2`（内购与订阅） | `P0` | `待治理` | [StoreKitSubscriptionManager.swift](../../ios/App/AppShell/Services/StoreKitSubscriptionManager.swift#L74-L103) 中 `purchase(tier:)` 与 `transactionUpdates()` 均在本地验证通过后**立即调用 `transaction.finish()`**，未等待服务端记账与权益交付；启动时未遍历 `Transaction.unfinished`；`extractVerified` 未检查 `transaction.revocationDate != nil` | Apple StoreKit 2 规范铁律要求在确认权益交付成功后才能调用 `finish()`。提前 `finish()` 意味着一旦网络中断或服务端报错，用户已扣款而 Apple 认为交易已完结不再重投，直接导致付费丢单；未拦截 `revocationDate` 会使退款交易仍被当作有效订阅 | 将 `finish()` 延后至 BFF `syncTransaction` 成功落账后执行；App 启动时扫描 `Transaction.unfinished` 补单；显式处理已撤销交易 |
| **I-06** | `AuthenticationServices`（Sign in with Apple） | `P0` | `待治理` | [WelcomeView.swift](../../ios/App/Features/SignIn/WelcomeView.swift#L37-L87) 中 `SignInWithAppleButton` 的 `onRequest` 仅设 `requestedScopes = [.email]`，未设置防重放 `request.nonce`；全仓未调用 `getCredentialState(forUserID:)`，也未监听 `credentialRevokedNotification` | 缺少 SHA-256 `nonce` 绑定会使 `id_token` 无法防范重放攻击；未监测系统授权撤销状态会导致用户在 iOS 系统设置撤销授权后，客户端无法及时清理登录态 | 每次登录生成随机 `nonce`（SHA-256 传入 Apple 请求，原值交服务端核验）；启动时校验 `getCredentialState` 并监听 `credentialRevokedNotification` 清理会话 |
| **I-07** | Apple `Translation`（离线翻译） | `P0` | `待治理` | [SystemLocalTextTranslator.swift](../../ios/App/AudioEngine/SystemLocalTextTranslator.swift#L57-L103) 将系统翻译硬锁在 `if #available(iOS 26.0, *)` 分支调用 `TranslationSession(installedSource:target:)` | 项目部署基线为 `iOS 18.0`。在 iOS 18–25 真机上（无测试替身时），即使用户已安装系统语言包，离线翻译仍恒定返回不可用并报错，跨语种离线兜底实际为空壳；iOS 18 官方规范是通过 SwiftUI `.translationTask(configuration)` 取得 `TranslationSession` | 在根视图层按官方 `.translationTask` 托管 iOS 18 翻译会话并桥接给播放引擎，iOS 26+ 再走直接构造快速路径 |
| **I-08** | `Security`（Keychain） | `P1` | `待治理` | [KeychainVault.swift](../../ios/SharedKit/Security/KeychainVault.swift#L28-L39) 中 `saveSecret` 采用先 `SecItemDelete` 再 `SecItemAdd` | 非原子覆盖：若删除成功而写入失败（如进程被系统强杀或锁屏访问受限），原有会话密钥或第三方登录凭证会永久丢失且无法回滚 | 按 Apple 官方范式改为“先 `SecItemAdd`，遇 `errSecDuplicateItem` 时改调 `SecItemUpdate`” |
| **I-09** | Apple String Catalogs（`.xcstrings`） | `P1` | `待治理` | [ios/project.yml](../../ios/project.yml#L16-L17) 开启了 `LOCALIZATION_PREFERS_STRING_CATALOGS: YES`，但主 App 缺失 `Localizable.xcstrings`（仅 `ShareExtension` 存在）；[String+AppLocalized.swift](../../ios/App/AppShell/Localization/String+AppLocalized.swift#L4-L72) 维护硬编码英文兜底表，[AppLocalization.swift](../../ios/App/AppShell/Localization/AppLocalization.swift#L8-L20) 以 `nonisolated(unsafe)` 缓存 `.lproj` Bundle | 破坏 Xcode String Catalogs 自动文案提取、未译校验与多语言复数支持，并绕开 SwiftUI `Environment(\.locale)` 的标准响应式更新 | 为主 App 建立唯一 `Localizable.xcstrings`，移除硬编码英文兜底字典与手写 `.lproj` 加载逻辑 |
| **I-10** | App Groups 共享文件存储（`FileManager`） | `P2` | `待治理` | [SharedPendingShareIntentStorage.swift](../../ios/ShareExtension/Core/SharedPendingShareIntentStorage.swift#L37-L64) 跨进程读写同一 App Group 文件未使用 `NSFileCoordinator`；第 48-50 行在带数据保护属性写入失败时静默降级为无保护写入 | Share Extension 与主 App 并发读写及 `load()`/`clear()` 分步执行存在竞态覆盖或丢链接风险；静默降级移除文件保护违背设备锁屏加密基线 | 使用 `NSFileCoordinator` 协调跨进程读写与消费删除；移除无文件保护的静默降级分支 |

---

### 2.5 工程工具链与容器 / CI 基座层（`T-*`）

| 编号 | 工具 / 组件 | 优先级 | 状态 | 项目现状（代码证据） | 偏离官方规范与实际风险 | 修正方向 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **T-01** | `Docker` + `Node.js` 运行时镜像 | `P0` | `待治理` | [apps/server/Dockerfile](../../apps/server/Dockerfile#L1-L53) 与 [docker-compose.yml](../../docker-compose.yml#L33-L110)：① 生产镜像以 `node --experimental-transform-types --no-warnings` 直跑 TS 源码并静音全部警告；② `runtime` 阶段冗余全局安装 `pnpm`；③ 直接以 `node` 为 PID 1 且无 `tini` / `--init`；④ `minio/minio:latest` 使用浮动标签；⑤ `docker-compose.yml` 传 `PCR_ADMIN_API_PORT` 而代码读取 `PCR_ADMIN_PORT` | 生产运行实验性开关并静音警告会掩盖安全与弃用告警；PID 1 的 `node` 进程默认忽略 `SIGTERM` 且不回收僵尸子进程（含 `ffmpeg`），停机时将被强杀；`:latest` 标签破坏可复现性；环境变量名错配导致端口配置失效 | 生产镜像运行构建产物（或待 Node 26 LTS 稳定验证后再评估）；移除 `runtime` 阶段 `pnpm`；引入 `tini` / `init: true` 配合优雅停机；固定全部基础镜像版本并修正环境变量名 |
| **T-02** | `Vitest` + `@vitest/coverage-v8` | `P1` | `已收口` | 2026-12-03 已完成版本锁齐与根级多项目编排收口：[pnpm-workspace.yaml](../../pnpm-workspace.yaml) 已将 `vitest` 与 `@vitest/coverage-v8` 严格锁齐为同版本 `3.2.7`；[vitest.shared.ts](../../packages/tooling/vitest.shared.ts) 已统一封装全仓子包测试基座并导出 `WORKSPACE_VITEST_PROJECTS`，根级 [vitest.config.ts](../../vitest.config.ts) 已接入单进程 `projects` 共享工作池（配套 `pnpm test:projects` / `pnpm test:watch`）并由 `check-workspace-deps.test.mjs` 与 `G7` 双重机器守卫 | 原风险（版本错配引发覆盖率源码映射偏移、多子包重复冷启动开销）已消除 | 已按 Vitest `3.2` 官方 `projects` 规范完成收口 |
| **T-03** | `Turborepo` + `pnpm` | `P2` | `已收口` | 2026-12-03 已完成重构与增量图收口（合入 `18db380` 及后续提交）：[pnpm-workspace.yaml](../../pnpm-workspace.yaml) 已统一收敛 `catalog`；[turbo.json](../../turbo.json) 与各子包 `turbo.json` 已接入 `transit`、分层 `boundaries.tags`、`futureFlags.affectedUsingTaskInputs`、跨目录 `$TURBO_ROOT$` 精确输入、实库 `test:int`（`cache: false`）与本地淘汰阈值，配套 `verify:affected` / `make verify-affected` 并由 `check-workspace-deps.test.mjs` 守卫 | 原风险（漏算输入致脏缓存、无效 `^build` 依赖、公共工具版本漂移、门禁绕过缓存）已消除 | 已按 `turbo@2.11` 与 `pnpm` 官方规范完成收口 |
| **T-04** | `Biome` | `P3` | `已收口` | 2026-12-03 已升级至 `@biomejs/biome@2.6.9` 并重构 [biome.json](../../biome.json)：已启用 `vcs: { enabled: true, clientKind: "git", useIgnoreFile: true }` 联动 `.gitignore`，开启 `css.parser.tailwindDirectives: true` 并移除 `**/*.css` 全局忽略，修复双端 `index.css` `@import` 顺序与 `RegionBadge` 语义无障碍标签，简化全部子包 `lint` 脚本并由 `check-workspace-deps.test.mjs` 机器守卫 | 原风险（样式文件脱离检查、手写重复维护忽略目录）已消除 | 已按 Biome v2 与 Tailwind CSS v4 官方规范完成收口 |
| **T-05** | `GitHub Actions`（CI 与发布流水线） | `P0` | `部分完成` | 2026-12-02 已通过 `.node-version` 统一收口全仓与工作流 Node 26 LTS 版本；但 [.github/workflows/ci.yml](../../.github/workflows/ci.yml#L3-L7) **仍未声明 `workflow_call`**（[.github/workflows/release.yml](../../.github/workflows/release.yml#L8-L10) 调用它），缺少最小 `permissions` 与 Action SHA 锁定，CI 未启用 `PCR_REQUIRE_REAL_DB=1`，iOS 任务仍无缓存裸装工具 | 打 `v*.*.*` 标签发版时 `release.yml` 仍因缺少 `workflow_call` 解析失败；未锁 SHA 存在供应链风险；真库测试在 CI 中未强制兜底 | 为 `ci.yml` 补充 `workflow_call`；补齐最小 `permissions` 与 Action SHA 锁定；CI 强制运行 Postgres 真库契约测试并缓存 iOS 构建工具 |
| **T-06** | `TypeScript` 编译基线配置 | `P1` | `已收口` | 2026-12-03 已收口：[packages/tooling/tsconfig.base.json](../../packages/tooling/tsconfig.base.json) 已全局开启 `erasableSyntaxOnly: true`、`verbatimModuleSyntax: true`、`moduleDetection: "force"` 以及隔离式单包增量类型检查（`incremental: true`，`tsBuildInfoFile` 指向 `node_modules/.tmp/`），全仓子包均继承并由 `check-workspace-deps.test.mjs` 机器拦截 | 原风险（Node 原生直跑 `.ts` 放行非擦除语法导致运行期崩溃、单文件改动全包冷重检）已消除 | 已在 Node 26 LTS 原生无标志模式下全量验证通过 |
| **T-07** | `JSON Schema`（Draft 2020-12）黑盒评测校验器 | `P2` | `待治理` | [eval/run_eval.mjs](../../eval/run_eval.mjs#L47-L127) 未采用标准 JSON Schema 校验库（如 `ajv` / `Ajv2020`），而是手写逻辑只抽查部分顶层键与枚举，且仍以旧版 `||` 拼接的 `computeLegacyFixtureUnitSha256` 校验 fixture | 手写校验漏检 `$ref`、嵌套对象、数值范围与正则约束，削弱 `contracts/*.schema.json` 的黑盒约束效力；旧版摘要算法与生产 `canonical-spec` V2 脱节 | 引入 `ajv`（Draft 2020-12）加载全部 `contracts/*.schema.json` 执行完整校验，并将 golden fixtures 摘要统一迁至 `canonical-spec` V2 |

---

## 3. 已采纳架构规范但尚未落地的组件缺口登记表（`G-*`）

以下组件已在项目 ADR 或 [07 技术选型与总体架构](../hld.md) 中确定选型，当前尚未安装或接入，生产与前端仍以手写代码临时替代：

| 编号 | 规划库 / 组件 | 归口规范 | 状态 | 当前手写替代位置 | 风险与差距 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **G-01** | `@hono/zod-openapi` | ADR 0010 (D-H) | `部分完成` | 2026-12-03 已完成 `@pcr/server`（[bff.ts](../../apps/server/src/entry/bff.ts)、[admin-api.ts](../../apps/server/src/entry/admin-api.ts)、[admin-ops-routes.ts](../../apps/server/src/entry/admin-ops-routes.ts)、[routes.ts](../../apps/server/src/modules/client-gateway/routes.ts) 与 [v14-routes.ts](../../apps/server/src/modules/client-gateway/v14-routes.ts)）全量接入 `OpenAPIHono` + `createContractRoute` + `jsonContractOk`；剩余本地调优台架 `apps/testbench/runner` 待补齐契约 schema 后迁入 | 生产服务端已实现契约即路由实现与编译期入参/出参双向约束；本地 `testbench-runner` 仍保留传统 Hono 路由注册 |
| **G-02** | `antd@6`、`@tanstack/react-query`、`@tanstack/react-router` + `callRoute` | ADR 0014 (D-C) | `部分完成` | `antd@6` 底座与双端根包装已落地（合入 `8891dbf`、`ae1a3bd`、`4736328`）；剩余 [admin-api-client.ts](../../apps/admin-web/src/lib/admin-api-client.ts)、[router.ts](../../apps/testbench/web/src/lib/router.ts) 及各视图手写 `useEffect`/`useState` 待迁移 | 仍缺少统一的请求取消、缓存失效、URL 参数校验与真实接口接线；`testbench-web` 尚未依赖 `@pcr/contracts` |
| **G-03** | `BullMQ` | ADR 0006 (D-D) | `待治理` | 暂无调度器（擦除、保留期清理、对账、账期滚动尚未异步化） | 异步与定时工作缺少可靠投递、重试上限与死信处理机制 |
| **G-04** | WebAuthn / Passkey 标准库（如 `@simplewebauthn/server`） | 管理端安全实践 | `待治理` | [passkey-auth.ts](../../apps/server/src/modules/admin/passkey-auth.ts)（自研协议实现） | 自研 WebAuthn 验证维护成本高，易遗漏认证器扩展格式与安全边缘情况 |
| **G-05** | `OpenTelemetry` | [07 高层架构](../hld.md) | `待治理` | 未接入 | 线上 TTFA、TTS 切换耗时与错误率缺乏标准化指标与链路追踪 |
| **G-06** | 基础运行时基线（Node 26 LTS / PostgreSQL 18 / SeaweedFS） | ADR 0007 (D-E) | `部分完成` | Node 26 LTS 已于 2026-12-02 落地并完成全量门禁验证；[docker-compose.yml](../../docker-compose.yml) 与 Testcontainers 仍待切换 PostgreSQL 18 与 SeaweedFS | PostgreSQL 仍为 16，本地对象存储仍为 MinIO | 待两区 RDS 支持核实后切换 PostgreSQL 18 与本地 SeaweedFS |

---

## 4. 治理任务线、推进顺序与准出纪律

### 4.1 开发任务线划分（按写路径隔离与端云耦合度切分）

为避免多任务并发修改同一入口文件及上游契约变动引发下游返工，当前未收口事项（含已登记条目与跨域协同引用项）按以下开发任务线推进；各线写域边界对齐 [engineering_plan.md](../../.agents/specs/engineering_plan.md)：

| 任务线 | 管辖写域（主要路径） | `M1`（上线阻断 `P0` 清零） | `M2`（契约升级、生产化与联调 `P1` 清零） | `M3`（架构终态、优化与验收） | 跨域关联归口（仅引用） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1：服务端稳态与云基建线** | `apps/server/`、`apps/testbench/runner/`、`Dockerfile`、`docker-compose.yml`、`.github/workflows/` | `S-01`、`S-02`、`S-03`（稳态、SSE 与停机部分）、`S-09`、`T-01`、`T-05` | `S-04`、`S-05`、`S-10`、`S-11` | `G-03`、`G-04`、`G-05`、`S-06`、`S-07`、`S-12` | `M2` 同窗补齐 [hld.md §8.3](../hld.md#8-演进触发条件未验证假设与实现差距) 中的 `R_daily` 频控接入与文本阶段 `settleCall` 核销 |
| **L2：支付与认证端云闭环线** | `apps/server/src/modules/client-gateway/` → `ios/App/AppShell/Services/`、`ios/App/Features/SignIn/` | `S-08` → `I-05`、`I-06`（按“服务端真验签 → 客户端防丢单与 `nonce`/撤销监听”串行闭环） | — | — | 发版前执行 [manual-checklist.md](../testing/manual-checklist.md) StoreKit 沙盒验收项 |
| **L3：iOS 核心能力与工程线** | `ios/`（除支付与登录外其余模块）与 `ios/project.yml` | `I-07`、`I-02` | `I-08`、`I-09`、`I-10`；待 `L4` 完成 `C-01` 后收口 `I-01` | `I-03`、`I-04` | 发版前执行 [manual-checklist.md](../testing/manual-checklist.md) 音频、离线语言包与弱网真机项 |
| **L4：契约升级与路由统一线** | `packages/contracts/`、`contracts/` 及服务端路由注册层 | — | 阶段起始独立窗口：`C-01` → `G-01`（含 `S-03` 剩余的路由契约化与路径去字面量） | 待 `L3` 收口 `I-01` 后执行 `C-02`（退役 `swift-emitter`） | — |
| **L5：Web 后台联调与数据层线** | `packages/ui/`、`apps/admin-web/`、`apps/testbench/web/` | 可选与 `M1` 并行启动：`G-02`（数据层与路由底座：`callRoute` + TanStack Query/Router、`testbench-web` 接入契约） | `W-05` 剩余项（`admin-web` 全视图去样例数据接真实 `admin-api`）、`W-04`（剩余卸载 `@tanstack/react-table`） | — | 已完成前置：`W-01`、`W-02`、`W-03` 及 `W-05` `ErrorBoundary`、`G-02` `antd@6` 底座（2026-12-02 已收口） |
| **L6：工具链、Harness 与发版验收线** | 根目录配置、`eval/`、`.agents/`、`docs/` | — | 横切工具链收口窗口：`T-07` | `G-06`（待云厂商验证后升级 Postgres / SeaweedFS 运行基线） | 已完成前置：`T-02`、`T-03`、`T-04`、`T-06`（及 Node 26 LTS 基线）已收口；协同推进 [BACKLOG.md](../../.agents/harness/BACKLOG.md)（如 `B-VER-03` iOS 真后端夜间冒烟）、[hld.md §8.2](../hld.md#8-演进触发条件未验证假设与实现差距) `V1`–`V6` 假设验证与 [manual-checklist.md](../testing/manual-checklist.md) |

### 4.2 阶段推进顺序与关键约束

1. **阶段 `M1`（上线阻断级 `P0` 清零）**：
   - 优先完成 `L1-M1`（`S-01`、`S-02`、`S-03` 稳态部分、`S-09`、`T-01`、`T-05`），消除进程崩溃、OOM 与发版流水线解析失败；
   - `L2`（`S-08` → `I-05`、`I-06`）在 `L1-M1` 落地 `bff.ts` 装配底座后紧随接入，避免并发修改 `apps/server/src/entry/bff.ts`；内部严格先完成服务端 `S-08` 真验签与幂等接口，再落地 iOS 侧延后 `finish()` 与 `nonce`；
   - `L3-M1`（`I-07`、`I-02`）与 `L5`（`G-02` 数据层底座）写路径完全独立，可与 `L1-M1` 同步并行。
2. **阶段 `M2`（契约升级、生产化与全栈联调 `P1` 清零）**：
   - 在阶段起始开设短平快独立窗口先清出 `L4` 上游 `C-01`（重构 `codegen.ts` 补齐 `query` 与按路由错误状态码），随后再放行下游 `L4`（`G-01` `@hono/zod-openapi` 逐域迁移）与 `L3-M2`（`I-01` 生成客户端及 SSE 迁移），防止跨端重复返工；
   - `L1-M2`（`S-04`、`S-05`、`S-10`、`S-11` 及服务端业务核销/频控闭环）、`L3-M2`（`I-08`、`I-09`、`I-10`）与 `L5-M2`（`W-05` 真实联调与 `W-04` 卸载 `@tanstack/react-table`）按各自写域并行推进；
   - 阶段末统一开设 `L6-M2` 横切窗口收口全局编译与测试基线（`T-02`、`T-06`、`T-03`、`T-07` 及 `B-VER-03`），避免在业务高并发改动期调整全仓 `tsconfig` 与 Vitest 版本。
3. **阶段 `M3`（架构终态、工程优化与发版验收）**：
   - 待 `L3-M2` 完成 `I-01` 后由 `L4-M3` 退役 `swift-emitter`（`C-02`）；
   - 按 [hld.md §8.2](../hld.md#8-演进触发条件未验证假设与实现差距) `V1`–`V6` 实测结论推进 `L1-M3`（`G-03`/`G-04`/`G-05` 及 `S-06`/`S-07`/`S-12`）与 `L6-M3`（`G-06` 基线升级与 `T-04`），并在发版前逐项完成 [manual-checklist.md](../testing/manual-checklist.md) 真机验收。

### 4.3 跨线依赖关系图

```mermaid
flowchart LR
  subgraph M1["M1: 上线阻断清零（P0）"]
    L1_M1["L1-M1: 服务端稳态与容器/CI（S-01/02/03稳态/09, T-01/05）"]
    L2_S["L2-服务端: Apple内购与OIDC真验签（S-08）"]
    L2_I["L2-iOS: StoreKit防丢单与SIWA防重放（I-05/06）"]
    L3_M1["L3-M1: iOS18离线翻译与Firebase基线（I-07/02）"]
    L5_M1["L5-M1（可并行）: Web数据层与路由底座（G-02）"]
  end

  subgraph M2["M2: 契约升级、生产化与联调（P1）"]
    L4_C01["L4-上游窗口: 契约生成器升级（C-01）"]
    L4_G01["L4-服务端: 路由迁至zod-openapi（G-01, S-03收尾）"]
    L1_M2["L1-M2: 存储/迁移/KMS/ffmpeg与核销闭环（S-04/05/10/11）"]
    L3_M2A["L3-M2存储多语言: Keychain/xcstrings/文件锁（I-08/09/10）"]
    L3_M2B["L3-M2网络收口: 生成客户端与SSE迁移（I-01）"]
    L5_M2["L5-M2: 管理台真实联调与卸react-table（W-05/04）"]
    L6_M2["L6-M2横切: TS/Vitest/Turbo/eval与真后端冒烟（T-02/03/06/07）"]
  end

  subgraph M3["M3: 架构终态与发版验收"]
    L4_M3["L4-M3: 退役自研swift-emitter（C-02）"]
    L1_M3["L1-M3: BullMQ/WebAuthn/OTel与中低优整改（G-03/04/05, S-06/07/12）"]
    L3_M3["L3-M3: 清理Combine与测试Lint（I-03/04）"]
    L6_M3["L6-M3: V1-V6验证/基线升级评估与真机清单验收（G-06, T-04）"]
  end

  L1_M1 --> L2_S
  L2_S --> L2_I
  L1_M1 --> L4_C01
  L2_S --> L4_C01
  L3_M1 --> L3_M2A
  L3_M1 --> L3_M2B
  L4_C01 --> L4_G01
  L4_C01 --> L3_M2B
  L4_C01 --> L1_M2
  L5_M1 --> L5_M2
  L1_M2 --> L6_M2
  L4_G01 --> L6_M2
  L3_M2A --> L6_M2
  L3_M2B --> L6_M2
  L5_M2 --> L6_M2
  L3_M2B --> L4_M3
  L6_M2 --> L1_M3
  L6_M2 --> L3_M3
  L6_M2 --> L6_M3
```

### 4.4 准出与台账更新规则

- **状态变更须有实测证据**：任一条目由 `待治理` 或 `部分完成` 变更为 `已收口` 时，必须同步附带通过的自动化单测、真库/真实进程集成测试或门禁命令结果（涉及高风险防线变更须在提交信息中提供 `Mutation-Proof`）。
- **并发发卡写域互斥**：通过无人值守队列或多代理并行派发任务卡时，同一批次并发卡的 `allowed_write_paths` 原则上不重叠；触及共同入口文件（如 `apps/server/src/entry/bff.ts`）或上游契约包（`packages/contracts/`）的卡片须显式声明 `depends_on` 串行收敛。
- **防止回退**：能转化为机器检查的规范（如禁止手写 `ClientTransport`、禁止生产依赖混入 CLI、禁止未绑 `error` 监听等），收口时优先补充进 `scripts/lint-redlines.mjs` 或 `scripts/verify-test-guardrails.mjs`。
- **与 ADR 的联动**：若某条目整改过程中发现原选型或官方规范与业务硬约束存在冲突，须停止实现并按 `.agents/rules/architecture-decisions.md` 提交决策变更请求，经负责人确认后同步更新对应 ADR 与本台账。
