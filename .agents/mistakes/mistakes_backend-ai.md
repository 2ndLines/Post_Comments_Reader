# `backend-ai` 角色错题记录 (`mistakes_backend-ai.md`)

| pattern_id | 发生时间 | 触发场景与根因分析 | 解决与预防措施 |
| :--- | :---: | :--- | :--- |
| `FASTAPI_NESTED_ROUTE_MCCABE_SUM` | 2026-11-21 | 在 `app.py` 单个路由注册辅助函数内嵌套多个带 `if / try` 分支的 `@service.post` 闭包时，Ruff `C901`（`max-complexity = 10`）会将各嵌套闭包的圈复杂度汇总计入外层注册函数，触发 `C901 (15 > 10)`。 | 将复杂校验/转换逻辑抽离为模块顶层独立纯函数（如 `_handle_resolve_linked_key`、`_execute_vendor_probe`），并按职责域拆分为小型路由注册函数（每个包含不超过 3~5 个薄路由壳），保持单函数复杂度 `<= 6`。 |
