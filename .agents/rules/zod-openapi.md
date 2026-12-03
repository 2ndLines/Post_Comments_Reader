---
trigger: glob
globs: packages/contracts/**, apps/server/src/**, apps/testbench/runner/**, apps/admin-web/src/**, apps/testbench/web/src/**, ios/ConvergedAPI/**, ios/App/AppShell/Services/**
paths:
  - "packages/contracts/**"
  - "apps/server/src/**"
  - "apps/testbench/runner/**"
  - "apps/admin-web/src/**"
  - "apps/testbench/web/src/**"
  - "ios/ConvergedAPI/**"
  - "ios/App/AppShell/Services/**"
description: >-
  How to add or change an API contract (Zod 4 schemas and routes in
  packages/contracts) and consume it from the server, Web, and the
  OpenAPI-generated iOS client.
---

# 契约驱动开发：Zod 4 → OpenAPI

接口契约只在 `packages/contracts` 定义一次，服务端校验、OpenAPI 3.1、Web 类型、iOS 生成客户端与 JSON Schema 都从它派生。本文只写怎么做，决定与理由见：

- ADR [0009](../../docs/adr/0009-openapi-export-zod-to-openapi.md)（OpenAPI 导出）、[0010](../../docs/adr/0010-server-route-registration-hono-zod-openapi.md)（服务端注册）、[0011](../../docs/adr/0011-ios-network-swift-openapi-generator.md)（iOS）、[0013](../../docs/adr/0013-zod-4.md)（zod 4）；
- 索引见 [architecture-decisions.md](architecture-decisions.md)。

## 1. 现状（先读）

| 环节 | 现在 | 目标 |
| --- | --- | --- |
| 契约导出 | 已实现：`codegen.ts` 生成 OpenAPI 3.1、JSON Schema、iOS 子集 | — |
| 服务端注册 | `@pcr/server`（`bff`、`client-gateway`、`admin-api`、`admin-ops-routes`）已迁至 `OpenAPIHono` + `app.openapi(createContractRoute(spec), handler)` + `jsonContractOk`；`apps/testbench/runner` 仍为传统注册 | 将 `apps/testbench/runner` 补齐契约 schema 后迁至 `app.openapi(route, handler)`（ADR 0010） |
| Web 调用 | `apps/admin-web/src/lib/admin-api-client.ts` 手写；**`callRoute` 尚不存在** | 通用 `callRoute` + TanStack Query |
| iOS 调用 | 19 个接口走生成客户端 | 其余可迁移的接口逐步迁入 |
| 路由注册表 `ApiRouteSpec` | 有方法、路径、`auth`、`hmacRequired`、请求 / 响应 schema、`responseContentType`、路由专属错误状态 `errorStatuses`；**没有查询参数** | 建模查询参数 |

按“现在”一列工作。不要为了一个接口改动顺手迁移整个域；不要自己写一个 `callRoute`（它的设计是单独的任务）。

## 2. 在 `packages/contracts` 写契约

- 只用能映射到 OpenAPI 3.1 的类型：标量、字面量、封闭枚举、对象、数组、`discriminatedUnion`。
  - 不用 `z.date`、`z.map`、`z.set`、`z.bigint`、`z.function`，也不用 `.transform` / `.preprocess` 改变结构。
  - 时间与物理量用带单位后缀的整数（根 `AGENTS.md` §3）。
- 不开放自由文本提示词字段，只用封闭枚举与布尔开关（根 `AGENTS.md` §2）。
- 请求与响应对象沿用现有写法 `.strict()`。旧版 App 对新增字段的容忍由 iOS 导出步骤去掉 `additionalProperties: false` 来保证，不靠放宽 schema。新增响应字段默认设为可选。
- **具名组件**：要在 OpenAPI 中以具名组件出现的 schema，加到 `codegen.ts` 的 `COMPONENT_SCHEMA_ENTRIES`。不要调用 `.openapi()`，不要用 `extendZodWithOpenApi`——生成器直接引用原 schema 实例，克隆后的 schema 会生成匿名内联类型。
- **可空**：照常写 `.nullable()`。`fixNullableRefs()` 会把可空引用改写为 `anyOf: [$ref, {type: "null"}]`，遇到无法识别的带 `null` 的 `allOf` 会报错；报错时改 schema 写法，不要手改生成物。
- **以枚举为键的部分映射**用 `z.partialRecord(enumSchema, valueSchema)`；`z.record` 要求全部枚举键必填。
- **新路由**：在 `routes.ts` 的对应注册表中加 `ApiRouteSpec`。路径参数写成 `:param`，`toRouteConfig()` 会自动推导参数与 `x-pcr-hmac-required`。
- **错误状态**：
  - 400、401、403 每个路由都有。
  - 客户端路由的处理函数还会返回 402、404、409、429 时，写进该路由的 `errorStatuses`（只写处理函数真实返回的）。
  - 目前只建模了客户端路由；管理端的 404、409、422 与各处的 503 尚未建模，要声明时先扩展 `RouteErrorStatus`。
- **需要查询参数时**：先扩展 `ApiRouteSpec` 与 `toRouteConfig()`，再写路由。这是跨端改动，单独提交。
- `@asteasolutions/zod-to-openapi` 用 `~9.1.x` 锁定小版本：生成器依赖它的内部注册表，升级前先跑完整的契约测试。

## 3. 变更顺序

1. 改 `packages/contracts` 的 schema 与路由。
2. 运行 `pnpm contracts:gen`，提交生成物；不手改任何生成文件。
3. 再改服务端、Web、iOS。
4. schema 表达不了的语义（摘要计算、字段联动、修订号递增、SSE 事件顺序）有变化时，运行 `pnpm --filter @pcr/server run fixtures:gen` 更新共享示例。

## 4. 各端

**服务端**（模块边界见 [apps/server/AGENTS.md](../../apps/server/AGENTS.md)）
- 已迁移到 `app.openapi(...)` 的域：在处理函数中读取 `c.req.valid("param" | "json")`，按契约声明的状态码与结构返回。
- 未迁移的域：沿用该文件现有写法，路径一律取自注册表常量，请求体用契约 schema 的 `safeParse`。
- 迁移按“一个进程 + 一个业务域”为一次提交；HMAC v3 验签必须在 zod 解析之前读取原始请求体字节；SSE 与二进制响应手动写出，只有入参走契约校验。

**Web**
- 类型从契约包导入，不在页面或 API 层另写请求 / 响应类型，不写路径字面量。
- 表单校验复用契约的请求 schema。
- 响应 schema 是 `.strict()`：若 Web 在运行时校验响应，服务端新增字段会导致校验失败，所以 Web 必须与同区服务端同版本发布。

**iOS**
- 新接口走生成客户端，不写 `*Wire` 结构体，不拼路径。
- 把一个接口迁入生成客户端时，同时把它的 `operationId` 加到 `packages/contracts/src/ios-openapi.ts` 的 `IOS_GENERATED_OPERATION_IDS`，再运行 `pnpm contracts:gen`；迁移后手写调用会被红线 `IOS_GENERATED_ROUTE` 拦截。
- 集成方式按官方用法（ADR 0011）：
  - 生产代码不写 `ClientTransport` 实现；
  - 服务经注入的 `ConvergedClientProviding` 取得 `any APIProtocol`，服务测试注入 `StubConvergedClients`；
  - 已声明的错误状态按生成的 `Output` 处理：调用方处理自己关心的分支，其余 `throw output.failure`。
- 改了 `errorStatuses` 或 iOS 子集后运行 `pnpm contracts:gen`，它同时更新 `ios/ConvergedAPI/ConvergedDeclaredErrors.swift`。

## 5. 完成条件

改动涉及契约或跨端接口时，以下全部通过才算完成：

- `pnpm contracts:gen && pnpm contracts:check`（生成物零漂移）
- `pnpm --filter @pcr/contracts run test`（OpenAPI 3.1 校验与契约不变量）
- `make verify-api-routes`（跨端路由对齐与真实进程冒烟）；新路由有 HTTP 层测试，`hmacRequired` 路由有篡改签名返回 401 的反例（守卫 G3、G4）
- 改了共享示例时：`pnpm --filter @pcr/server run fixtures:check`
