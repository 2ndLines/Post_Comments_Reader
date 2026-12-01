# 0010 服务端路由注册采用 `@hono/zod-openapi`（D-H）

* 状态：已采纳（2026-11-29，负责人）；尚未实施（阶段 3s）
* 适用路径：`apps/server/src/entry/**`、`apps/testbench/runner/**`、`packages/contracts/src/routes.ts`
* 背景：现行处理函数从注册表取路径，但方法、schema 与路由的对应在每个处理函数里手写，请求体手动 `safeParse`。
* 决定：路由定义留在 `packages/contracts`；三个进程用 `app.openapi(route, handler)` 注册，自动校验参数与请求体。`@hono/zod-openapi` 1.x 要求 zod 4、`hono >=4.10.0`。
* 必须保持：
  * HMAC v3 签名中间件在 zod 解析之前读取原始请求体字节。
  * SSE 接口（`/v3/streams/orchestrate`）只有入参走契约校验，响应手动写出。
  * 按进程、按业务域分批迁移，未迁移域保持原样；单次改动聚焦一个业务域。
* 备选：继续手写解析——每个处理函数重复同样的映射。
* 后果：写法细则见 `.agents/rules/zod-openapi.md`。
* 机器检查：暂无（未实施）；每个已注册路由至少一条 HTTP 层测试、每个 `hmacRequired` 路由至少一个 401 反例由守卫 G3、G4 检查。
