# 0003 服务端 Web 框架采用 Hono（D-A）

* 状态：已采纳（2026-11-29，负责人）
* 适用路径：`apps/server/**`、`apps/testbench/runner/**`
* 背景：架构文档曾规划 Fastify 5 + zod 类型提供器；服务端三种进程角色（`bff`、`admin-api`、`testbench-runner`）共用一份代码。PRD 的容量目标是 100 → 2000 QPS（PRD §10.2），瓶颈在 LLM / TTS 供应商，不在 Web 框架。
* 决定：使用 Hono 4（`@hono/node-server`）。路由注册改由契约驱动，见 [0010](0010-server-route-registration-hono-zod-openapi.md)。
* 理由：基于 Web 标准的 Request / Response；`app.request()` 内存测试不占端口，符合本仓库“自测禁止占用常驻端口”的纪律；原生支持 `@hono/zod-openapi`。
* 备选：Fastify 5——性能与插件生态成熟，但没有只有它才能满足的需求。
* 后果：不引入其他 Web 框架；中间件按 Hono 写法实现（HMAC 签名中间件读取原始请求体）。
* 重新评估条件：出现必须依赖 Fastify 插件生态才能解决的需求。
* 机器检查：`scripts/check-workspace-deps.test.mjs` 禁止上述路径直接依赖 `fastify`、`express`、`koa`、`@nestjs/core`。
