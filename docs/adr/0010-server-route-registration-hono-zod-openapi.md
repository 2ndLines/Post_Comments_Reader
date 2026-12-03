# 0010 服务端路由注册采用 `@hono/zod-openapi`（D-H）

* 状态：已采纳（2026-11-29，负责人）；`@pcr/server`（`bff` 与 `admin-api`）已于 2026-12-03 实施，`apps/testbench/runner` 待实施
* 适用路径：`apps/server/src/entry/**`、`apps/server/src/modules/client-gateway/**`、`apps/server/src/platform/http/openapi-router.ts`、`apps/testbench/runner/**`、`packages/contracts/src/routes.ts`
* 背景：现行处理函数从注册表取路径，但方法、schema 与路由的对应在每个处理函数里手写，请求体手动 `safeParse`。
* 决定：路由定义留在 `packages/contracts`；各服务端进程用 `app.openapi(route, handler)` 注册，自动校验参数与请求体。`@hono/zod-openapi` 1.x 要求 zod 4、`hono >=4.10.0`。
* 必须保持：
  * HMAC v3 签名、Bearer 鉴权、管理端会话 RBAC 与 Webhook 验签中间件在 zod 解析之前执行（验签中间件通过 `c.req.raw.clone().text()` 读取原始请求体字节，避免提前耗尽请求流）。
  * SSE 接口（`/v3/streams/orchestrate`）与二进制下载接口只有入参走契约校验，响应手动写出。
  * 按进程、按业务域分批迁移，未迁移域保持原样；单次改动聚焦一个业务域。
* 备选：继续手写解析——每个处理函数重复同样的映射。
* 后果：写法细则见 `.agents/rules/zod-openapi.md`。
* 机器检查：`apps/server/tests/openapi-contract-routes.test.ts` 与 `apps/server/tests/api-route-alignment.test.ts`；每个已注册路由至少一条 HTTP 层测试、每个 `hmacRequired` 路由至少一个 401 反例由守卫 G3、G4 检查。
