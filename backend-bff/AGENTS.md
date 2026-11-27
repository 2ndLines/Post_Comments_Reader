# Regional BFF & PAL 语音网关编码与安全规约（遗留过渡目录参考）

> **[过渡提示]**：新功能开发已迁移至统一单仓服务端 `apps/server/`，权威规约见 `apps/server/AGENTS.md`。本文件仅在维护 `backend-bff/` 遗留兼容代码期间生效。

## 1. 架构分层与跨运行时兼容
* 采用端口与适配器架构：`src/domain/` 与 `src/pipeline/` 仅允许依赖抽象接口 `src/ports/` 与跨平台 Web 标准 API（`Request`、`Response`、`ReadableStream`、`crypto.subtle`），严禁在核心层直接调用 `node:fs` 等宿主机专有模块（本地模拟统一封装在 `src/adapters/local/`）。
* 严格类型锁：禁止 `any`、双重强转 `as unknown as T`、`@ts-ignore` 与非空断言 `!`；所有外部入参必须在入口第一行通过 `Zod.safeParse` 校验并开启严格拒绝未声明字段（防止自由文本 Prompt 注入）；业务预期错误统一返回显式 `Result<T, BffError>`。

## 2. 项目专属安全与计费必避陷阱
* **账户归属区（`home_region`）强绑定**：网关必须校验访问令牌的不可变 `home_region` 声明与当前节点区域一致，拒绝跨区令牌，严禁按客户端实时出口 IP 动态切换区域归属。
* **绝不盲信客户端缓存域与免扣声明**：会话缓存域必须取“客户端上报 `PRIVATE`”与“服务端判定 `source_domain` 非公开免登白名单”的并集（任一命中即锁定 `PRIVATE`）；严禁开放客户端主动上报“切离线语音”申请免扣或退还配额的接口。
* **全链路身份剥离**：向内部 AI 编排引擎及外部 TTS 供应商发起调用前，必须彻底剥离真实 `user_id` 与设备标识，仅传递一次性随机 `ephemeral_task_id`。
* **公私双域缓存物理隔离与复听防套利**：`PRIVATE` 会话严禁读写 `PUBLIC` 缓存索引，临时切片必须用当前会话 `HKDF-SHA256` 派生密钥加密且受 `t_priv_ttl_min` 硬上限约束；复听免扣仅在命中既有存活音频切片时生效，双端缓存销毁后的重新合成必须正常计入 `r_daily_fup` 并核销 `1.0x` 合成时长；中途配额归零须完整推完当前语句后下发 `quota_exhausted_handover` 软着陆事件。
* **整帖无冲突声线分配**：`SessionVoiceAssigner` 必须采用整帖冲突图一次性着色（`k_voice >= 4`），确保同一作者全帖音色 100% 一致且相邻/父子回复零撞音。
