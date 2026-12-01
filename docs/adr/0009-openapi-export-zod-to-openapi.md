# 0009 zod → OpenAPI 使用 `@asteasolutions/zod-to-openapi`（D-G）

* 状态：已采纳并已实施（2026-11-29，负责人）
* 适用路径：`packages/contracts/**`
* 背景：自写转换器生成的 OpenAPI 有 36 个带路径参数的操作未声明 `parameters`，不符合规范。
* 决定：使用 `@asteasolutions/zod-to-openapi`（9.x，要求 zod 4，见 [0013](0013-zod-4.md)），与 `@hono/zod-openapi` 用同一套 schema 元数据写法。每个操作带 `x-pcr-hmac-required`。
* 约束：库把可空引用输出为 `allOf: [$ref, {type: [T, null]}]`（会拒绝 `null`），生成步骤改写为 `anyOf: [$ref, {type: null}]`；遇到其他带 `null` 的 `allOf` 直接报错，不静默生成。
* 后果：组件命名与写法细则见 `.agents/rules/zod-openapi.md`。
* 机器检查：`packages/contracts/tests/codegen-sync.test.ts`（OpenAPI 3.1 校验与生成物零漂移）；`scripts/check-workspace-deps.test.mjs` 的 zod 主版本检查。
