# Post&Comments Reader — 全局 AI 研发与协作规则

## 1. 权威事实源优先级
1. 跨端结构化契约：`contracts/` 与 `ios/SharedKit/Protocols/`（开发期间附跨服务内部联调契约 `.agents/specs/workbench_v3_contracts.md`）
2. 系统与需求规格：`docs/sdd.md`（SDD v2.6.0+）与 `docs/prd.md`（PRD v2.5.0+）
3. 工程实施总纲：`docs/master_development_plan.md`（v1.3.0）
4. 容器化与部署约束：`docs/deployment_and_docker_spec.md`（v1.0.0，涉及 Dockerfile、docker-compose、环境变量与上云隔离配置时须严格遵守；严禁将 `workbench-web` 或 `/v2/ops/*` 暴露至生产环境）
* 警告：`prototype/` 下历史文件尚未经新版评审确认，包含已废弃要素，严禁作为代码开发依据。例外：`prototype/ios-app/` 自 git tag `prototype-frozen-2026-11-23` 起冻结，可作为 `ios-ui` 的视觉与交互参照，对照关系见 `docs/ios_ui_freeze.md`；与 `docs/prd.md` 冲突时以 PRD 为准。

## 2. 绝对排他禁区（触碰即阻断合入）
* **禁止截图与 OCR**：严禁引入任何本地截图上传、`Vision` 文字识别（如 `VNRecognizeTextRequest`）或截图缓存目录。
* **禁止修改原帖与评论语义**：严禁建设针对原帖或评论正文的个人隐私掩码/脱敏替换逻辑；同语种免译路径（`SAME_LANG_VERBATIM`）严禁由大模型输出或改写任何原帖与评论正文（人工在测试台架修订朗读脚本时，同语种原帖与评论正文同样保持只读锁定）。
* **禁止面向客户端与生产契约的自由文本提示词**：面向终端用户的导播偏好与正式线上接口（`contracts/`）仅允许封闭枚举与布尔开关，严禁引入面向终端用户的自由文本 Prompt 字段；研发侧服务端系统提示词（`system_prompt`）的离线调优、对比进化与版本化管理仅限在后端研发控制面与本机测试台架内按受控规程执行，严禁污染正式客户端线上契约。
* **禁止热榜与平台虚荣指标文案**：严禁构建热榜模块；推荐列表（2026-11-22 经用户决定允许）的卡片不得展示任何计数、热度或排名；界面与生成台词严禁出现“点赞数、收藏数、浏览量、一楼、二楼、层主”等字样。
* **禁止第三方凭证出端或明文日志**：第三方平台登录 Cookie 严禁离开客户端本机安全存储；全栈任何日志、异常堆栈与监控指标严禁记录原帖/评论正文、原始外链、明文密码或用户真实身份与 Cookie；`backend-orchestrator/src/` 严禁出现真实 `user_id` 标识符（仅传 `ephemeral_task_id`）。

## 3. 跨端命名与物理量纲后缀强制契约
* 全栈实体与枚举严格复用 `contracts/` 同名术语（如 `CanonicalPost`、`CanonicalUnit`、`DirectorPrefs`、`EmotionTag`、`CacheDomain`），禁止自造同义异名类型。
* JSON 载荷与数据库列名统一使用 `snake_case`；Swift 与 TypeScript 属性使用 `camelCase`，Python 属性使用 `snake_case`。
* **物理量纲强制后缀**：凡表示时间、容量、偏移、响度的字段、变量与参数，末尾必须显式携带单位后缀（`Ms` / `_ms`、`Sec` / `_sec`、`Hours` / `_hours`、`Bytes` / `_bytes`、`Lufs` / `_lufs`、`Dbtp` / `_dbtp`），严禁出现无单位裸名（如模糊的 `duration` 或 `timeout`）。

## 4. 目录独占写权限、主子 TODO 闭环、主线独立验收与错题本纪律
* **目录独占写权限**：业务编写者仅允许修改 `.agents/specs/task_manifest.json` 授予本角色的白名单目录；`contracts/`、`ios/SharedKit/`、`scripts/` 对业务编写者只读，如需变更共享接口契约必须在看板发帖 `@coordinator [contract-request]` 申请。一旦共享契约发生变更，Coordinator 必须将受影响的已勾选主任务回退为未完成状态并重走集成验收。
* **主子两级 TODO 物理隔离与带证据勾选**：
  * 主清单 `.agents/todos/MASTER_TODO.md` **仅限 Coordinator 读写与勾选**（对所有子代理只读）。
  * 各子代理领受任务后，必须先在各自白名单路径下建立 `.agents/todos/worker_<角色>_TODO.md`（顶部维护当前运行环境与进度快照），将所分配主任务拆解为子任务；每完成一项子任务，**必须在同行附上实际修改文件路径与通过的自测命令/用例名作为证据方可勾选**，严禁无验证空勾。
* **标准常驻端口独占管控**：业务编写者自测阶段仅允许使用内存测试实例（如 Hono `app.request()`、FastAPI `TestClient`）或系统动态随机空闲端口（`:0`，测试结束立即销毁），**严禁常驻占用标准服务端口（`8787`、`8788`、`5179`）**；标准常驻端口仅由 Coordinator 与主任务线集成验收阶段统一启停。
* **主任务线独立集成验收（拒绝仅重跑单测的“假绿”）**：
  * 业务编写者跑通本模块 `lint + typecheck + 单测` 仅作为发帖 `[ready-for-review]` 的准入门槛，绝不作为勾选主 TODO 的验收依据。
  * 独立验证者（`verifier`）仅允许写入 `eval/`（及自身 TODO/错题文件），对全部业务源码保持只读；收到提审后必须站在主任务线编写并运行**针对真实常驻进程的黑盒集成验收脚本**（覆盖真实 HTTP/SSE 报文、进程重启磁盘持久化恢复、缓存二次命中、跨账号隔离与多用户并发竞争），前端任务须叠加真实浏览器交互核验。验收通过发 `@coordinator [verified]` 后方由 Coordinator 勾选 `MASTER_TODO.md`；发现缺陷必须发 `@对应编写者 [changes-requested]` 附失败集成用例与复现条件打回重做，严禁代改业务代码。
* **错题本与超限晋升规则**：
  * 所有代理（含 Coordinator、各业务 Worker 与 Verifier）开工前必须先扫读主错题本 `.agents/mistakes/MISTAKE_LEDGER.md` 中的活跃高频条目。
  * 凡发生实现错误、门禁拦截或被打回返工，当事代理必须将标准化归类码（`pattern_id`）、根因分析与解决措施写入本角色的 `.agents/mistakes/mistakes_<角色>.md` 并在看板同步；由 Coordinator 统一归并至 `.agents/mistakes/MISTAKE_LEDGER.md` 并累加发生次数。
  * 当同一 `pattern_id` 累计发生次数**超过 `3` 次**时，统一由 Coordinator 提炼为精简禁令写入 `AGENTS.md` 或对应角色 `SKILL.md`，并在主错题本标记为已晋升规则。
* **看板沟通精简纪律**：看板沟通统一使用消息序号（`#序号`）与文件行号引用上下文，严禁大段粘贴源码或原始编译日志。
* **每项任务验收后自动提交 Git**：每完成一项功能研发、缺陷修复或配置更新并通过对应 lint、测试与验收门禁后，须立即自动执行 `git add` 与 `git commit`（严禁使用 `--no-verify` 跳过预提交门禁，严禁提交敏感凭证或运行期缓存文件；仅执行本地提交，未经用户明确要求不执行 `git push`），无需等待人工提醒。
