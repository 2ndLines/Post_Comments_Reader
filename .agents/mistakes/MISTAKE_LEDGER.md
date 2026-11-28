# AI 研发与多智能体协作主错题本 (Mistake Ledger)

> **使用纪律**：
> * 所有代理（Coordinator、各业务 Worker、Verifier）在开工前必须先扫读本文档中的错题记录与已晋升规则，主动规避已知缺陷模式。
> * 子代理发生门禁拦截、逻辑缺陷或被打回返工时，须在本角色专属文件 `.agents/mistakes/mistakes_<角色>.md` 记录标准化 `pattern_id`、根因分析与解决措施，并在看板附 `[mistake-logged: <pattern_id>]`；由 Coordinator 统一归并至本表并累加累计次数。
> * 当同一 `pattern_id` 的累计发生次数 **超过 `3` 次** 时，由 Coordinator 将其提炼为硬性规则写入 `AGENTS.md` 或对应 `SKILL.md`，并将状态置为 `PROMOTED_TO_RULE`。
> * 能被机器判定的模式优先落成自动检查（`scripts/verify-test-guardrails.mjs`、SwiftLint 自定义规则、git 钩子），不必等累计 3 次；落地后状态置为 `ENFORCED_BY_CHECK` 并注明检查编号。只写成文字的规则约束力最弱。

## 错题与晋升规则记录表

| pattern_id | 累计次数 | 状态 | 典型触发场景与根因分析 | 标准预防与解决措施 |
| :--- | :---: | :---: | :--- | :--- |
| `BIOME_COGNITIVE_COMPLEXITY` | 6 | `PROMOTED_TO_RULE` | Biome 开启 `noExcessiveCognitiveComplexity <= 12`、`"noNonNullAssertion": "error"`、`"noExplicitAny": "error"`，并将每个 `??` 与 `?.` 计入分支复杂度，单函数默认值合并或分支过多会导致门禁失败。 | 已写入 `worker-tdd-loop/SKILL.md`：按单一职责将缺省值归一化、子路由处理与状态转移拆分为顶层纯函数（单函数复杂度控制在 `<= 10`）；严禁使用 `!`、`any` 与内联抑制注释。 |
| `NON_FINITE_NUMBER_AND_BIGINT_GUARD` | 6 | `PROMOTED_TO_RULE` | 额度扣减、时间窗口、重验有效期、比率格式化与 `BigInt` 转换未校验 `NaN` / `Infinity` / `-Infinity` 或安全整数范围，导致校验绕过（如 `Infinity > nowMs` 恒真）或 `RangeError` / `JSON.stringify` 崩溃。 | 已写入 `worker-tdd-loop/SKILL.md`：所有数值边界、时间戳、金额微单位与毫点入参必须前置 `Number.isFinite` / `Number.isSafeInteger` 守卫；JSON 序列化或组件展示须显式安全转换 `bigint`。 |
| `SENSITIVE_KEY_AND_SECRET_VALUE_SCRUB` | 5 | `PROMOTED_TO_RULE` | 日志、错误回包或前端 `JsonViewer` 仅按固定少量键名遮蔽，漏掉大写或连字符变体（如 `DEKB64`、`*-enc`、`*Enc`）及非敏感键字符串中的原始 PEM 私钥、`Bearer` 令牌、`sk-*` 密钥或上游内部堆栈。 | 已写入 `worker-tdd-loop/SKILL.md`：脱敏器必须同时覆盖键名通配（`*_enc`/`*-enc`/`*Enc`/`*dek*`/密钥令牌类）与字符串值级正则擦除，对外错误响应统一脱敏内部异常消息。 |
| `VIRTUAL_CLOCK_INJECTION_MISSING` | 4 | `PROMOTED_TO_RULE` | 防重放 `Nonce` TTL、后台角色切换重验倒计时、限时应急开关过期或表单提交校验直接硬编码 `Date.now()` 或捕获过期渲染闭包，导致无法确定性单测或出现过期后仍可提交的漏洞。 | 已写入 `worker-tdd-loop/SKILL.md`：凡涉及时间窗口与过期的模块必须支持可选注入时钟 `nowMs?: () => number`（默认 `Date.now`），UI 提交回调内必须实时重算当前时间。 |
| `SINGLE_TOOL_TURN_THRASHING` | 5 | `PROMOTED_TO_RULE` | 子代理逐个文件分多轮串行调用 `read_file` / `edit_file`，并在单任务内反复重跑无关全栈测试套件，导致推理轮次膨胀与端到端耗时成倍增加。 | 已写入 `AGENTS.md` 与 `worker-tdd-loop/SKILL.md`：首轮一次性并行读取全部关联上下文文件，同轮批量提交独立编辑，开发期仅运行当前改动模块的增量门禁。 |
| `WAV_STREAM_HEADER_OVERFLOW` | 1 | `ACTIVE` | 流式 HTTP TTS 返回的 RIFF/WAV 头部中 `RIFF` 与 `data` 块长度字段为 `0xFFFFFFFF`，直接读取会导致计算时长溢出为 `89478485 ms`。 | 解析或缓存 WAV 字节流前必须执行 `normalizeStreamingWavHeader`，当块长度为 `0`、`0xFFFFFFFF` 或超出剩余字节数时按实际剩余字节边界修正。 |
| `CLIENT_SERVER_STORAGE_CONFUSION` | 1 | `ACTIVE` | 早期曾将后端 TTS 缓存与供应商配置存储在测试台架目录，破坏服务端数据边界。 | 所有账户、配额账本、密钥、配置与公私双域缓存统一由服务端持久化管理；前端仅存纯客户端视图草稿状态。 |
| `HARNESS_REFEREE_SHELL_REDIRECT` | 2 | `ACTIVE` | 前置钩子 `guard-pre-tool.mjs` 拦截对 `contracts/` 或 `scripts/harness/` 的未授权写入与重定向覆盖。 | 查看契约或门禁脚本一律使用 `read_file`；若任务确需变更受保护契约，须在开工前统一由主代理向用户申请授权。 |
| `ANTI_FALSE_GREEN_COVERAGE_DROP` | 1 | `ACTIVE` | 新增服务端核心业务模块后若未同步补齐异常与边界分支测试，会导致覆盖率低于门禁下限。 | 每新增一个业务模块，必须在对应 `tests/` 同步编写覆盖正常路径、异常阻断、并发竞态与持久化恢复的单元测试。 |
| `CACHE_HIT_VOICE_META_FALLBACK` | 2 | `ACTIVE` | `PUBLIC` 音频缓存命中跳过上游 TTS 合成时，若未提前解析实际音色 ID 并绑定进缓存键，更换槽位绑定音色后仍会错误返回旧音色音频或展示抽象槽位名。 | 计算公共音频缓存键与查询缓存前必须先解析实际 `providerId` 与 `resolvedVoiceId` 并同步持久化真实音色元数据。 |
| `UI_SCROLL_AND_AUDIO_PRELOAD_POLISH` | 1 | `ACTIVE` | 长页面左侧导航栏未加 `sticky top-0 h-svh` 会随内容滚出视口；自定义播放器同时用 `fetch` 与 `<audio src>` 请求同一 URL 会触发重复加载中断。 | 导航侧栏固定使用 `sticky top-0 h-svh overflow-y-auto`；波形播放器统一将 `fetch` 字节封装为内存 `Blob` URL 供给 `<audio preload="none">`。 |
| `SHADCN_HALLMARK_DATA_SLOT_COLLISION` | 1 | `ACTIVE` | 全局样式若使用裸 `[data-slot] { background: linear-gradient(...) }` 会覆盖 `shadcn/ui` 组件（如 `<button data-slot="button">`）纯色背景导致对比度失效。 | 照片占位选择器必须限定为 `figure[data-slot]`，自定义滑块轨道显式声明 `h-1.5 w-full`，并在深浅双模式下核验对比度。 |
| `MOTION_LAYOUT_ID_INITIAL_PROJECTION` | 1 | `ACTIVE` | 带入场位移容器内挂载带 `layoutId` 的分段滑块时，若未包裹 `<LayoutGroup>` 且未设 `initial={false}`，首帧会出现偏移残影。 | 分段滑块统一包裹 `<LayoutGroup id={layoutId}>` 隔离命名空间，并为激活指示器声明 `initial={false}`。 |
| `GRID_1FR_TABLE_OVERFLOW_AND_BLOB_REVOKE` | 1 | `ACTIVE` | 双栏网格使用裸 `1fr` 且子容器未设 `min-w-0` 时宽表格会撑破视口；`anchor.click()` 后立即同步调用 `URL.revokeObjectURL` 会中断异步下载。 | 双栏网格统一使用 `minmax(0,1fr)` 并补齐 `min-w-0`；`Blob` URL 延迟 `1500 ms` 回收。 |
| `FLASH_LITE_NO_WRITE_HALLUCINATION` | 1 | `PROMOTED_TO_RULE` | 轻量模型（`flash_lite` / `Hydrogen`）在多文件读取阶段提前将 `update_steps` 标为 `done`，未实际调用 `write_file` / `edit_file` 即运行既有构建并虚报交付完成。 | 已固化为 `AGENTS.md`、`verifier-audit/SKILL.md` 与 `scripts/verify-worktree-deliverable.mjs` 硬性门禁：`flash_lite` / `Hydrogen` 严格限缩至零写入盘点或单点机械替换；主代理与审查代理合入前必须执行 `verify-worktree-deliverable.mjs` 阻断空交付与越界写入。 |
| `CONTRACT_EXTERNAL_ROUTE_DRIFT` | 1 | `ACTIVE` | 客户端（iOS）、管理端或测试台架前端手写 URL 路径字面量并与网关独立演进，导致路径版本、HTTP 方法（如 `POST` vs `DELETE`）或线端键名（`mode` vs `playback_style`）跨端失配。 | 全部路由统一收口至 `packages/contracts/src/routes.ts` 并生成 `ConvergedApiRoute` / `ADMIN_ROUTE_BY_ID`，通过 `make verify-api-routes`（纳入 `precheck` 与 `lint`）硬性禁止手写路径字面量并强制端到端对齐。 |
| `MOCK_LABELED_AS_INTEGRATION_TEST` | 2 | `ENFORCED_BY_CHECK` (G2) | 仅使用 `MockTransport` 或内存替身的组件测试被命名为 `*IntegrationTests`（2026-11-28 复发：`apps/server/tests/int/*.int.test.ts` 全部跑在 `InMemoryServerDatabase` 上，掩盖了真实 Postgres 适配器从未执行且 `insertUserKeyIfAbsent` 存在并发 23505 竞态），在局部单测全绿时掩盖了真实网关入口未注册路由、启动未装配依赖等真实联调故障。 | 替身传输测试统一改名为 `*ComponentTests`（如 `BffServicesMockTransportComponentTests`），并在 `tests/e2e/` 补充不绕过路由与真实鉴权签名的真实子进程冒烟测试纳入提交前门禁；服务端 `tests/int/` 仅保留真实依赖（Testcontainers Postgres 等）测试，内存替身测试归入 `tests/component/*.component.test.ts`，数据库端口新增行为须同步写入 `tests/int/database-port-contract.int.ts` 双后端契约用例（真实依赖测试统一用 `*.int.ts` 后缀，避开 node:test 覆盖率门禁的 vitest 替身）。 |
| `STANDALONE_ENTRY_UNWIRED_DEPS` | 1 | `ACTIVE` | 独立启动入口或本地开发装配函数未绑定完整业务端口与环境 Fail-Closed 校验，导致真实起服联调才暴露路由 404 或环境开关泄漏风险。 | 独立启动装配（如 `createLocalDevBffOptions`）须显式装配全部必要端口并在 `NODE_ENV=production` 阻断调试开关，通过真实子进程 HTTP 冒烟验证闭环。 |
| `IN_MEMORY_DOUBLE_HIDES_REAL_SEMANTICS` | 1 | `ENFORCED_BY_CHECK` (G1) | 内存替身全局串行化事务、用遍历模拟唯一约束，并发扣费与幂等测试在替身上恒绿，真实 Postgres 适配器（898 行）从未被执行。 | 有替身的端口每个方法都在双后端契约套件中断言；计费与锁相关改动在 Postgres 上跑并发用例并给出破坏证明。 |
| `ON_CONFLICT_NON_ARBITER_UNIQUE` | 2 | `ENFORCED_BY_CHECK` (G10) | `ON CONFLICT (col) DO NOTHING` 只仲裁指定列；表上另有唯一键时，并发首写可能先撞上非仲裁索引并抛出 23505（`user_keys.account_scope_hash`、`audit_subjects.subject_ref` 两处）。 | 多唯一键表使用不带目标的 `onConflictDoNothing()` 后按业务键回读，并在契约套件中加入并发用例。 |
| `DEV_AUTH_BYPASS_FALSE_GREEN` | 1 | `ENFORCED_BY_CHECK` (G4) | 非生产环境缺少会话签名密钥时 BFF 跳过 HMAC 校验，旧版 eval 按旧签名方案调用仍“通过”，签名校验实际从未被验证。 | 每个签名路由都有篡改签名 `401` 反例；评测注入真实会话签名密钥。 |
| `DEPENDENCY_PEER_VARIANT_SPLIT` | 1 | `ENFORCED_BY_CHECK` (G7) | 新增依赖引入新的可选 peer（`supports-color`），vitest/vite 被解析出两份实例，`UserConfig` 类型增强失效导致 tsc 报错。 | 新增依赖后执行 `pnpm dedupe` 与 typecheck；锁文件只允许一种 vitest peer 变体。 |
| `SHIM_GATE_SUFFIX_COLLISION` | 1 | `ENFORCED_BY_CHECK` (G2) | 覆盖率门禁以 node:test 加最小 vitest 替身收集全部 `*.test.ts`，真实依赖测试使用 `beforeAll` 并启动容器，被收入后整个门禁失败。 | 真实依赖测试统一用 `tests/int/*.int.ts` 并由 vitest 配置显式收录。 |
| `ASYNC_SUBSCRIPTION_RACE_IN_TESTS` | 1 | `ACTIVE`（G9 部分覆盖） | 测试先触发事件再挂监听（`AsyncStream` 包装的 `Transaction.updates` 在内部 Task 中才订阅），单独运行通过、负载下合跑失败。 | 先启动消费者并确保订阅生效再触发事件；系统服务套件设 `.timeLimit`；不以重试或 `sleep` 掩盖竞态。 |
| `SCENELESS_STOREKIT_PURCHASE` | 1 | `ENFORCED_BY_CHECK` (SwiftLint) | 多场景 App（含 CarPlay 场景）调用无场景的 `product.purchase()`，宿主测试中购买流程永不返回。 | 使用 `purchase(confirmIn:)` 或 SwiftUI `PurchaseAction`；SwiftLint 规则 `no_sceneless_storekit_purchase` 阻断。 |
| `SOURCE_TEXT_ASSERTION_PINS_IMPLEMENTATION` | 1 | `ACTIVE` | 读取源码文本的正则断言锁定了带竞态的 `ON CONFLICT (user_id)` 写法，修复 bug 时反被测试拦截。 | 源码文本断言只表达架构意图（如“只能 DO NOTHING、不能 DO UPDATE”），不锁定具体写法；行为由契约测试证明。 |
| `HARNESS_SELF_TEST_ON_STALE_COPY` | 1 | `FIXED` | 守卫自测运行的是 `scripts/harness-upgrade/` 下的暂存副本，真正生效的守卫与副本一旦不一致，自测仍然全绿。 | 自测直接调用 `scripts/harness/guard-pre-tool.mjs`，删除副本；同一逻辑不保留第二份拷贝。 |
| `STATIC_REVIEW_WITHOUT_EVIDENCE` | 2 | `ACTIVE` | 只凭 grep 与文件名下“无覆盖率门禁”“状态机无测试”的结论，实测后均不成立（已有 V8 覆盖率下限；状态机覆盖率 94.8%）。 | 评审结论标注“实测”或“推断”；覆盖类结论以 `make coverage-*` 或实际运行为准。 |
| `SHELL_ZSH_GLOB_WORDSPLIT` | 3 | `ACTIVE` | zsh 下未加引号的 `--include=*.swift` 触发 no matches 而中止命令，未加引号的变量不按空格拆分，导致统计结果全错。 | 通配参数加引号；依赖词拆分的循环改用 `bash -c`。 |
| `TESTED_HELPER_NOT_PRODUCTION_PATH` | 1 | `ENFORCED_BY_CHECK`（删除旧实现 + 生产路径黄金向量用例） | 黄金向量只测 `CanonicalSpecV2` 辅助函数本身；生产路径（`CanonicalUnit` 构造、canonical 校验、`IntegrityAssertionGate`）仍用旧的 `id||author||text` 摘要与转义式清洗，服务端下发的每篇帖子在端上完整性校验失败（播报生成失败、正文与评论不显示）。组件测试的模拟服务端用同一旧函数造数据，客户端与替身“一起错”而恒绿。 | 规范算法只保留一份实现，旧实现直接删除（编译期阻断回退）；黄金向量须经生产入口断言；替身构造数据须使用经黄金向量验证的同一规范函数或固定向量值。 |
