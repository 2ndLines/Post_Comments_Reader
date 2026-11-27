# Post&Comments Reader — 全局 AI 研发与协作规则

## 1. 权威事实源优先级
1. 跨端结构化契约与清洗规范：`packages/contracts/`、`packages/canonical-spec/SPEC.md`、`contracts/` 与 `ios/SharedKit/Protocols/`
2. 系统与需求规格：`docs/backend_system_design.md`、`docs/sdd.md`、`docs/admin_sdd.md` 与 `docs/prd/`（及 `docs/prd.md`）
3. 工程实施与架构收敛计划：`docs/superpowers/plans/2026-11-26-fullstack-architecture-convergence-plan.md`、`docs/master_development_plan.md`
4. 容器化与部署约束：`docs/deployment_and_docker_spec.md`（严禁将 `apps/testbench`、`workbench-web` 或 `/v2/ops/*` 暴露至生产环境）
* 历史归档边界：`prototype/` 仅 `prototype/ios-app/`（`prototype-frozen-2026-11-23`）可作为客户端界面排版参照（冲突时以 PRD 为准）；`.agents/specs/workbench_v3_contracts.md` 属历史归档参考，全部研发统一落入 `packages/*`、`apps/*` 与 `ios/`。

## 2. 全栈绝对排他禁区（触碰即阻断合入）
* **禁止截图与光学字符识别（OCR）**：严禁引入任何本地截图上传、`Vision` 文字识别（如 `VNRecognizeTextRequest`）或截图缓存目录。
* **禁止修改原帖与评论语义**：严禁针对原帖或评论正文实施脱敏替换或摘要删减；同语种免译路径（`SAME_LANG_VERBATIM`）严禁由模型输出或改写任何原帖与评论正文（测试台架人工调优时同语种正文同样保持只读锁定）。
* **禁止面向客户端与生产契约的自由文本提示词**：正式客户端与管理端线上契约（`packages/contracts/`、`contracts/`）仅允许封闭枚举与布尔开关，严禁开放自由文本提示词字段；系统提示词调优仅限 `apps/testbench` 在 `APP_ENV=local` 下受控执行并导出至版本化 `config/`。
* **禁止热榜与平台虚荣指标文案**：严禁构建热榜模块；推荐列表卡片不得展示任何计数、热度或排名；界面与生成台词严禁出现“点赞数、收藏数、浏览量、一楼、二楼、层主”等字样。
* **禁止第三方凭证出端、身份越界或敏感明文日志**：第三方站点登录 Cookie 严禁离开客户端本机主程序独占 Keychain；全栈日志、异常与审计严禁记录原帖/评论正文、完整原始外链、明文密钥或第三方 Cookie；编排与模型调用基座（`apps/server/src/modules/{editorial,llm-substrate,tts-substrate}/` 及遗留 `backend-orchestrator/src/`）严禁出现 `userId` / `user_id`（仅传 `ephemeralTaskId` / `ephemeral_task_id`）。

## 3. 跨端命名、物理量纲后缀与静态质量约束
* 全栈实体与枚举严格复用 `packages/contracts` 同名术语（如 `CanonicalPost`、`CanonicalUnit`、`DirectorPrefs`、`EmotionTag`、`CacheDomain`），禁止自造同义异名类型。
* JSON 载荷与数据库列名统一使用 `snake_case`；TypeScript 与 Swift 属性使用 `camelCase`。
* **物理量纲强制后缀**：凡表示时间、容量、偏移、响度、额度毫点与货币微单位的字段、变量与参数，末尾必须携带显式单位后缀（`Ms` / `_ms`、`Sec` / `_sec`、`Min` / `_min`、`Hours` / `_hours`、`Bytes` / `_bytes`、`Lufs` / `_lufs`、`Dbtp` / `_dbtp`、`Mc` / `_mc`、`Micros` / `_micros`），严禁出现无单位裸名。
* **静态类型与复杂度上限**：单函数认知复杂度控制在 `<= 10`（Biome 硬上限 `<= 12`）；严禁使用 `any`、非空断言 `!`、强制解包与任何内联检查抑制注释（如 `@ts-ignore`、`biome-ignore`、`swiftlint:disable`）。

## 4. 模块专属规约指针（按所涉目录必读）
* 统一服务端（客户端网关、管理接口、编排、账本与加密双域存储）：见 `apps/server/AGENTS.md`
* 区域管理后台前端与共享组件库：见 `apps/admin-web/AGENTS.md`
* 分层研发测试台架与门禁证明签发：见 `apps/testbench/AGENTS.md`
* 跨端文本清洗与长度前缀指纹算法：见 `packages/canonical-spec/SPEC.md`
* iOS 客户端与分享扩展沙箱：见 `ios/AGENTS.md` 与 `ios/ShareExtension/AGENTS.md`
* 独立黑盒评测与必败反例集：见 `eval/AGENTS.md`

## 5. 高效并行编排、分层门禁与错题晋升纪律
* **批量并行工具调用**：每个代理在同一轮次内必须一次性并行发起全部独立的文件读取、检索与无重叠文件修改；严禁逐个文件分多轮串行读取或无新改动重复运行已通过的测试。
* **独立工作副本（Worktree）分支固化与交付校验**：公共契约提交锁定后，目录互不重叠的子任务通过 `Workspace: "share"`（或 `/swarm` 的 `workspace: "share"`）在独立工作副本并行开发，完成后直接在工作副本分支执行 `git commit`（`.githooks/pre-commit` 自动识别链接工作副本 `[ -f .git ]` 并路由至免模拟器的 `scripts/run-worktree-fast-gate.mjs`，将提交持久化至共享 `.git/objects`）；主代理执行 `git merge --squash` 合入前，必须先运行 `node scripts/verify-worktree-deliverable.mjs` 硬性校验非空有效落盘与目录白名单（见 `.agents/specs/task_manifest.json`）。会话中途确需修改受保护契约或门禁目录（`contracts/`、`scripts/harness/`）时，须由用户在宿主终端执行 `make unlock-referee TTL_MIN=10` 签发短时效 HMAC 热授权令牌，完成后执行 `make lock-referee` 立即回收。
* **端口隔离、编译前置预检与两级门禁分离**：
  * 自测严禁占用常驻端口（`8787`、`8788`、`8791`、`5178`、`5179`），一律使用内存实例（`app.request()`）或动态临时端口（`127.0.0.1:0`，`finally` 销毁）。
  * **编译前置快检（`make precheck`）**：主分支合入多模块改动或跨文件重构后，必须先运行 `make precheck`（`node scripts/precheck-compile.mjs`）一次性清空全部静态红线、TypeScript 与 Swift 编译错误，再执行单次 `git commit` 触发含模拟器单测的完整门禁，严禁将重型提交钩子当作编译试错循环。
  * **增量快检 vs 阶段总检**：子代理开发与审查期间仅执行本模块增量校验与静态红线扫描（`node scripts/harness/run-gate.mjs --suite <模块>`）；跨端全量回归门禁（`--suite all`）收敛在阶段收尾合入节点集中执行。
* **契约先行与跨端路由强对齐**：所有正式客户端、管理端与测试台架路由须先在 `packages/contracts/src/routes.ts` 声明并运行 `pnpm contracts:gen` 生成双端常量（含 iOS `ConvergedApiRoute`）；严禁在 `ios/` 或 `apps/admin-web/src` 手写路径字面量；所有路由surface改动须通过 `make verify-api-routes`（已接入 `make lint`、`make precheck` 与 Worktree 快检）校验真实进程冒烟与端到端对齐。
* **测试命名诚实性纪律**：使用 `MockTransport` 或内存替身隔离网络层的测试严禁命名为 `*IntegrationTests`，必须准确命名为 `*ComponentTests` 或 `*MockTransport*Tests`；真实进程起服联调测试统一置于 `tests/e2e/`。
* **风险分级审查与分层模型路由**：脚手架、文档同步与纯静态配置由确定性脚本门禁直接准出；涉及计费账本、认证授权、密码学擦除与并发流控状态机的任务执行独立对抗审查（单任务返工上限 `1` 轮）。模型指派严格按复杂度分层：`flash_lite`（`/swarm` 对应 `Hydrogen`）仅限零写入只读盘点或单文件纯机械替换，严禁指派新建多文件、跨组件状态接线或编写测试套件任务；独立单模块视图与常规单测增补使用 `flash`；并发流控、安全密码学与跨模块深度耦合集成统一使用 `inherit`。
* **错题本与自动本地提交**：开工前必读 `.agents/mistakes/MISTAKE_LEDGER.md` 及 `.agents/skills/worker-tdd-loop/SKILL.md` 的前置防御清单；发生返工须归档 `pattern_id`，同一 `pattern_id` 累计超过 `3` 次即晋升写入规则文件。每项任务通过门禁验收后立即执行本地 `git add` 与 `git commit`（严禁 `--no-verify`，未经用户明确指令不执行 `git push`）。
