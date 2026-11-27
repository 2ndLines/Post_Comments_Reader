# AI 安全编排与在线门禁引擎编码规约（遗留 Python 过渡目录参考）

> **[过渡提示]**：编排管线与模型基座已收敛迁移至 TypeScript `apps/server/src/modules/{editorial,llm-substrate}/`，权威规约见 `apps/server/AGENTS.md`。本文件仅在维护遗留目录期间生效。

## 1. 工程规范与类型门禁
* 使用 `uv` 管理虚拟环境，全量源码与测试必须通过 `ruff check` 与 `mypy --strict` 零警告校验；所有输入输出模型采用 `Pydantic v2` 并显式配置 `model_config = ConfigDict(extra="forbid", frozen=True)`。
* 外部大模型、句向量模型与区域合规机审接口统一定义在 `ports.py` 中，通过依赖注入装配，默认内置离线确定性模拟实现以支撑无外部密钥全链路测试。

## 2. 项目专属防篡改、抗注入与延迟必避陷阱
* **零真实用户身份接触**：本服务所有接口模型严禁定义或接收 `user_id`、`account_id` 或真实设备号，仅允许处理匿名 `ephemeral_task_id`。
* **主帖前置并发快轨**：收到编排请求后必须立即将 `POST_BODY`（及前序 `VIDEO_TRANSCRIPT`）送入合规门禁先行返回供 PAL 出声，严禁让主帖首包等待全量候选评论的 `PriorityScore` 计算与大模型聚类。
* **同语种物理禁正文输出**：`need_translation == false` 时，传给大模型的输出 Schema 仅允许包含 `unit_id` 引用序列、封闭情绪枚举与受限串场词，严禁包含任何评论正文字段；评论正文由 `OnlineStreamingSanityGuard` 按 `unit_id` 旁路直读原始 `clean_text` 与 `text_sha256`。
* **128-bit 随机边界与串场词溯源**：发往大模型的不可信帖评文本必须包裹在单次请求随机生成的 128-bit 边界标记内；主持人串场词必须通过原帖语料实体溯源与无外链校验，失败时零延迟回退至静态安全模板；主帖未通过区域合规机审时必须返回整帖中止（`abort_post`），禁止丢弃主帖后单独播报孤立评论。
* **`PriorityScore` 多语种数值安全**：信息密度 $D_i$ 严格按归一化 Unicode 字素簇香农熵乘长度饱和度计算（禁止使用空格分词或带固定头开销的原始字节压缩率），且必须妥善处理全零赞（$U_i = 0$）与字素数 `< 2`（$D_i = 0$）边界，杜绝除零异常。
