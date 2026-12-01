# 0012 `contracts/` 只保留运行配置，接口契约只有 zod 一个来源（D-J）

* 状态：已采纳并已实施（2026-11-29，负责人）
* 适用路径：`contracts/**`（受保护路径）、`packages/contracts/**`、`apps/server/drizzle/**`
* 背景：单仓收敛前留下多份与 zod 并存的契约：废弃的 v2 OpenAPI、自称权威的管理端 YAML、无使用方的 proto、与 Drizzle 迁移重复维护的两份 SQL；SQL 红线检查的是副本而不是真正执行的迁移。
* 决定：
  * 接口契约只在 `packages/contracts` 的 zod 中定义；不在 `contracts/` 新增 OpenAPI、proto 或 SQL。
  * `contracts/` 只保留运行配置（`runtime_params`）与门禁配置（`slo_gates_config.json`）。
  * 需要 JSON Schema 的地方（eval、守卫）由 zod 4 导出生成，纳入 `contracts:check` 漂移检查。
  * SQL 红线（禁止 Cookie 列、禁止截图 / OCR 表）检查 `apps/server/drizzle/*.sql` 与 `schema.ts`。
* 后果：双人复核目前只在应用层（`supportsMakerChecker`）执行，迁移中没有对应数据库约束。
* 机器检查：`scripts/lint-redlines.mjs`；`pnpm --filter @pcr/contracts run check`。
