---
trigger: always_on
description: >-
  Index of accepted architecture and technology decisions (D-A to D-K). Loaded
  in every session; follow the ADR link before changing anything it covers.
---

# 架构决策索引

每行一项已采纳的决定。改动涉及某项决定时，先读对应 ADR。不得在代码中偏离决定；确需偏离时停止并上报“决策变更请求”，写明理由、受影响 ADR 与证据，由负责人决定。系统级设计见 [07 技术选型与总体架构](../../docs/arch/07-tech-selection-and-architecture.md)。

| 编号 | 决定（不得做的事） | ADR |
| --- | --- | --- |
| D-A | 服务端只用 Hono 4；不引入 Fastify、Express、Koa、Nest | [0003](../../docs/adr/0003-server-web-framework-hono.md) |
| D-B | 客户端流式通道是 SSE + 带游标的签名续传请求；不引入 WebSocket | [0004](../../docs/adr/0004-client-stream-channel-sse.md) |
| D-C | 两个后台用 Ant Design 6（`@pcr/ui` 封装，含内置 `Form`）+ Tailwind v4（仅布局与专用可视化）、TanStack Query / Router、`callRoute`；不引入 Refine、`react-hook-form`，不再新增 shadcn / Radix 原语 | [0014](../../docs/adr/0014-web-ui-antd.md) |
| D-D | 异步与定时工作用 BullMQ（随第一个场景引入），任务必须幂等；流式合成留在请求进程内 | [0006](../../docs/adr/0006-async-queue-bullmq.md) |
| D-E | 目标版本 Node 26 LTS、PostgreSQL 18（以两区托管支持为前提）、本地 SeaweedFS；未实施 | [0007](../../docs/adr/0007-base-versions.md) |
| D-F | 客户端与管理端路由前缀 `/v3`，路径只在 `routes.ts` 声明；不手写路径字面量 | [0008](../../docs/adr/0008-api-prefix-v3.md) |
| D-G | OpenAPI 由 `@asteasolutions/zod-to-openapi` 生成；不手写或另建转换器 | [0009](../../docs/adr/0009-openapi-export-zod-to-openapi.md) |
| D-H | 服务端路由用 `@hono/zod-openapi` 由契约注册（分域迁移中）；HMAC 校验先于 zod 解析 | [0010](../../docs/adr/0010-server-route-registration-hono-zod-openapi.md) |
| D-I | iOS 接口走 `swift-openapi-generator` 生成客户端，按官方用法集成（`URLSessionTransport` + 锁定的 `URLSession`、`APIProtocol` 替身）；不新增手写 `*Wire` 或自写 `ClientTransport` | [0011](../../docs/adr/0011-ios-network-swift-openapi-generator.md) |
| D-J | 接口契约只在 `packages/contracts` 的 zod 中定义；`contracts/` 只放运行与门禁配置 | [0012](../../docs/adr/0012-contracts-dir-legacy-files.md) |
| D-K | 全仓库 zod 4，单一版本 | [0013](../../docs/adr/0013-zod-4.md) |

依赖层面的禁令，以及 iOS 生产代码不得实现 `ClientTransport`、不得新增 `*Wire` 类型（D-I），由 `scripts/check-workspace-deps.test.mjs` 检查；其余各项的机器检查见对应 ADR 的“机器检查”一行。
