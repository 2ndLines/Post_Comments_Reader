# Admin Web 区域管理后台前端规约（`apps/admin-web`）

> 边界、授权归属、接口调用现状与适用的架构决定见 `.agents/rules/admin-web-architecture.md`（决策索引：`.agents/rules/architecture-decisions.md`）。

## 1. 组件复用与布局约束
* 统一复用 `@pcr/ui` 共享组件库与 `@pcr/contracts/admin` 强类型契约，禁止复制独立样式令牌副本或编写内联未校验请求。
* 顶栏必须常驻不可隐藏的当前部署区域标识（`RegionBadge`）与角色切换器（`RoleSwitcher`）；双栏与宽表格容器统一使用 `minmax(0, 1fr)` 与 `min-w-0` 防止水平溢出，数值列启用等宽对齐 `tabular-nums`。

## 2. 安全交互、脱敏与数值防御硬约束
* **单人多角色重验守卫**：从 `viewer` 切换至高权限角色（`ops`、`compliance`、`owner`）及提交任何写操作（`ConfirmAction`）前，必须在渲染期与提交回调内实时校验 `nowMs ?? Date.now()` 处于有效 `Passkey` 重验窗口内（严禁依赖过期闭包状态），且强制校验非空操作原因长度下限。
* **全变体敏感脱敏与 `BigInt` 安全**：通用详情与日志渲染（`JsonViewer`）必须同时执行键名级遮蔽（覆盖 `*_enc`、`*-enc`、`*Enc`、`*dek*`、密钥与令牌字段）与字符串值级擦除（PEM 私钥块、`Bearer <token>`、`sk-*`），并安全转换 `bigint` 避免 `JSON.stringify` 抛出异常；非财务角色（如纯技术运维）必须隐藏金额列。
* **输入边界校验**：所有额度毫点、观察时长与时间窗口输入框必须经 `Number.isSafeInteger` 与显式上下界校验（拒绝 `NaN`、浮点数及模糊通配符 `[*%?]` 扫表查询）；配置内容仅支持验签包比对、按比例灰度发布与回滚，严禁提供在线自由编辑系统提示词入口。

## 3. 全界面简体中文与零英文缩写红线
* **零英文字符呈现**：`apps/admin-web/src/**/*.tsx` 的界面可见文本节点与 `aria-label`、`title`、`placeholder` 字面量须逐步收敛至全简体中文并经 `@pcr/ui` 的 `useT()` 读取；语言切换器仅提供简体中文，中文词典值及组件呈现层严禁残留意图展示给操作者的 `[A-Za-z]` 英文缩写（如将区域、角色与计量单位映射为中文全称与美元换算展示，并经 `validateLocaleDictionary` 与 `scanTsxSourceForAsciiViolations` 校验）。
