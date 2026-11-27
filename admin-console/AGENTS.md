# Admin Console 管理后台全栈编码与安全规约（遗留过渡目录参考）

> **[过渡提示]**：管理后台已重构迁移至 `apps/server/src/entry/admin-api.ts` 与 `apps/admin-web/`（采用“单人多角色 + Passkey 重验”与签名配置包灰度发布机制，替代下文旧强制异人审批条款），现行权威规约见 `apps/server/AGENTS.md` 与 `apps/admin-web/AGENTS.md`。

## 1. 架构分层与契约驱动铁律
* **后端分层（`admin-console/server/`）**：严格采用端口与适配器模式（`src/domain/` + `src/ports/` + `src/pipeline/` + `src/adapters/local/`）；核心层严禁直接耦合外部数据库驱动或宿主机文件系统；所有路由入参第一行必须经 `Zod` `.strict()` 严格校验（精确对齐 `contracts/admin/admin_api_v1.openapi.yaml`，拒绝任何未声明扩展字段）。
* **前端分层（`admin-console/web/`）**：`src/protocols/` 封装强类型接口客户端与角色权限显隐纯函数（脱离 DOM 可单测）；`src/views/` 与 `src/components/` 必须严格遵循 `admin-console/design-system/MASTER.md`（纯 SVG 图标、禁止 Emoji 充当图标、对比度 $\ge 4.5:1$、等宽数值 `tabular-nums`）与 `admin-console/design-system/ui_copy_spec.md`（零套话、显式标注物理量纲单位）。
* **严格类型锁**：全栈禁止 `any`、`as unknown as T`、`@ts-ignore` 与非空断言 `!`。

## 2. 管理后台必避安全与治理陷阱
* **区域强绑定与合规审计库物理断连**：每次请求必须核验管理员令牌 `bound_region`、请求头 `X-Admin-Region` 与当前节点部署区域三者完全一致（失配立即返回 `403 ADMIN_REGION_MISMATCH`）；常规后台严禁建立任何指向独立加密合规审计库的连接或导出入口。
* **异人复核硬约束（Maker-Checker）**：所有 `x-maker-checker: true` 的变更单审批操作必须强制断言 `approver_admin_id !== proposed_by_admin_id`（自提自批立即阻断并返回 `403 MAKER_CHECKER_VIOLATION`）；涉及 `runtime_params` 的提交必须串行通过跨字段数学不变量断言与 `eval/` 离线黄金评测集门禁后方可进入待审队列。
* **零敏感隐私与白名单导出**：后台任何接口、存储表、状态管理或导出文件严禁出现原帖/评论正文、完整原始外链（采集健康度仅允许保留泛化主域名 `source_domain`）、私有缓存解密音频或第三方 Cookie；`DEVOPS` 角色访问运营与算力接口时必须将营收与金额字段物理掩码为 `null`；客服账户核查仅允许 `POST` 精确凭据单点查询，严禁提供无条件翻页遍历或批量导出。
* **只追加（Append-Only）操作审计**：所有写操作、异常日志导出与单点客服核查必须同步写入 `admin_audit_logs`，严禁暴露任何修改或删除审计记录的代码路径。
