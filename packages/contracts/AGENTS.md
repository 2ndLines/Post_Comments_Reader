# 跨端契约包研发规约（`packages/contracts`，`@pcr/contracts`）

> 适用架构决策：D-F、D-G、D-H、D-I、D-J、D-K（见 [architecture-decisions.md](../../.agents/rules/architecture-decisions.md)）；跨端编写、导出与三端消费操作步骤见 [zod-openapi.md](../../.agents/rules/zod-openapi.md)（本文不复述）；系统契约总览见 [docs/hld.md](../../docs/hld.md)。

## 1. 常用验证命令

- 本包快检：`pnpm --filter @pcr/contracts run lint && pnpm --filter @pcr/contracts run typecheck && pnpm --filter @pcr/contracts run test`
- 生成、本地主动监听与零漂移校验：`pnpm contracts:gen && pnpm contracts:check`；本地连续改契约开启 `pnpm contracts:watch`（`make contracts-watch`）
- 路由对齐与真实进程冒烟：`make verify-api-routes`
- 跨端语义示例更新与校验（语义有变时）：`pnpm --filter @pcr/server run fixtures:gen && pnpm --filter @pcr/server run fixtures:check`

## 2. 包内核心文件分工

| 文件                                                                                                                                  | 唯一职责                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `src/common.ts`                                                                                                                       | 公共封闭枚举、带物理量纲后缀的标量与通用错误信封                                                              |
| `src/routes.ts`                                                                                                                       | 客户端、管理端与测试台架的唯一 `ApiRouteSpec` 路由注册表                                                      |
| `src/streams.ts`                                                                                                                      | SSE 事件帧、滑动窗口控制与续传游标契约                                                                        |
| `src/admin.ts` / `src/testbench.ts` / `src/inbox.ts` / `src/eval-suite.ts`                                                            | 各业务子域的请求、响应与数据信封 schema                                                                       |
| `src/codegen.ts` / `src/ios-openapi.ts` / `src/ios-declared-errors.ts` / `src/swift-emitter.ts` / `src/json-schema.ts` / `src/cli.ts` | OpenAPI 3.1、JSON Schema、iOS OpenAPI 子集与 `ConvergedApiRoute` / `ConvergedDeclaredErrors.swift` 导出流水线 |

## 3. 包内不可触碰红线

- **严禁手改生成产物**：任何由 `pnpm contracts:gen` 产出的 OpenAPI、JSON Schema、Swift 路由或声明错误文件只能通过改源 schema 后重新生成；生成失败时修正 schema 写法，不得绕过导出器。
- **具名组件与 OpenAPI 3.1 兼容**：具名组件统一登记于 `src/codegen.ts` 的 `COMPONENT_SCHEMA_ENTRIES`，严禁调用 `.openapi()` 或 `extendZodWithOpenApi`；仅使用可无损映射 OpenAPI 3.1 的 Zod 类型，禁止 `z.date`/`z.map`/`z.set`/`z.bigint`/`z.function` 及改变结构的 `.transform`/`.preprocess`。
- **iOS 子集登记与依赖锁版本**：向 iOS 生成客户端迁入接口须同步登记于 `src/ios-openapi.ts` 的 `IOS_GENERATED_OPERATION_IDS`；`@asteasolutions/zod-to-openapi` 保持 `~9.1.x` 小版本锁定，全仓统一 `zod` v4。
- **红线与量纲**：线上契约严禁开放自由文本提示词字段；时间、容量、偏移、响度、毫点与货币微单位必须携带物理量纲后缀。
