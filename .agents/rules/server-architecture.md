---
trigger: glob
globs: apps/server/**
paths:
  - "apps/server/**"
description: >-
  Architecture boundaries and applicable decisions for the unified server
  (bff, admin-api, testbench-runner) in apps/server.
---

# 服务端架构约束（`apps/server`）

适用决定：D-A、D-B、D-D、D-E、D-H、D-K（索引见 `.agents/rules/architecture-decisions.md`）。身份剥离、签名规范串、双域加密与计量细则见 `apps/server/AGENTS.md`，本文不重复；职责与数据所有权的完整说明见 [07 §3](../../docs/arch/07-tech-selection-and-architecture.md#3-职责划分与数据所有权)。

## 进程与边界

- 一份代码按角色启动：`bff`、`admin-api`、`testbench-runner`。调试与评测能力只放 `testbench-runner`，不在 `bff` 注册任何调试路由。
- 编排、合成、计量都在 `bff` 进程内。不要自行拆出新进程或新服务；拆分条件见 [07 §8](../../docs/arch/07-tech-selection-and-architecture.md#8-演进路线中的结构变化)。
- `admin` 只调用其他模块的公开接口，不直接读写其他模块的表。

## 数据与一致性

- 会话状态放 PostgreSQL（`stream_sessions`），不放进程内存；实例重启后客户端续传必须能落到任何实例。
- 额度核销只经 `QuotaService.settleCall`，在一个事务内完成；每次计费调用都要有幂等键。新增计费调用点时同步写幂等键规则。
- Redis 只放可丢失的短期状态（nonce、限流、single-flight）；不放账务或会话的权威数据。
- 不在请求路径上做注销擦除、导出、保留期清理、对账等工作；这些属于 BullMQ 任务（D-D，未引入前先上报，不自建定时器）。

## HTTP 与契约

新增或修改路由、验签与解析顺序、SSE 写出方式见 `.agents/rules/zod-openapi.md`。
