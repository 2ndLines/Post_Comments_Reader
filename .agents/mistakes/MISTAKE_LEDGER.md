# AI 研发与多智能体协作主错题本 (Mistake Ledger)

> **使用纪律**：
> 1. 所有 Agent（Coordinator、各业务 Worker、Verifier）在开工前必须先扫读本文档中的「活跃错题记录」，主动规避已知陷阱。
> 2. 子代理发生门禁拦截、逻辑缺陷或被打回返工时，须在本角色专属文件 `.agents/mistakes/mistakes_<角色>.md` 记录标准化 `pattern_id`、根因分析与解决措施，并在看板附 `[mistake-logged: <pattern_id>]`；由 Coordinator 统一归并至本表并累加 `occurrence_count`。
> 3. 当同一 `pattern_id` 的累计发生次数 **超过 `3` 次（即 `>= 4`）** 时，由 Coordinator 将其提炼为硬性规则写入 `AGENTS.md` 或对应 `SKILL.md`，并将状态置为 `PROMOTED_TO_RULE`。

## 活跃错题记录表

| pattern_id | 累计次数 | 状态 | 典型触发场景与根因分析 | 标准预防与解决措施 |
| :--- | :---: | :---: | :--- | :--- |
| `WAV_STREAM_HEADER_OVERFLOW` | 1 | `ACTIVE` | 流式 HTTP TTS（如 DeepSeek `/v1/tools/tts`）返回的 RIFF/WAV 头部中 `RIFF` 与 `data` 块长度字段为 `0xFFFFFFFF`，直接读取会导致计算时长溢出为 `89478485 ms`。 | 解析或缓存 WAV 字节流前必须执行 `normalizeStreamingWavHeader`，当块长度为 `0`、`0xFFFFFFFF` 或超出剩余字节数时按实际剩余字节边界修正。 |
| `CLIENT_SERVER_STORAGE_CONFUSION` | 1 | `ACTIVE` | 早期设计曾将后端 TTS 合成缓存与供应商配置存储在测试台架目录，破坏了“测试台架只是客户端、后端数据必须由后端服务器管理”的架构边界。 | 所有用户账户、配额账本、供应商密钥、计价配置、系统提示词版本库与公私双域音频缓存统一由 `backend-bff` 与 `backend-orchestrator` 服务端持久化管理；前端客户端仅存纯客户端草稿状态。 |
| `BIOME_COGNITIVE_COMPLEXITY` | 4 | `PROMOTED_TO_RULE` | `backend-bff` 启用了 Biome `noExcessiveCognitiveComplexity <= 12`（`workbench-web` 为 `<= 15`），且强制 `"noNonNullAssertion": "error"`、`"noExplicitAny": "error"`，Biome 将每个 `??` 与 `?.` 均计入分支复杂度，单函数默认值合并或分支过多会导致门禁失败。 | 已晋升写入 `.agents/skills/worker-tdd-loop/SKILL.md`：按单一职责将字段缺省值归一化、子块加载、各业务流执行拆分为小型纯函数（单函数复杂度控制在 `<= 10`）；严禁使用 `!` 非空断言、`any` 与注释抑制符。 |
| `HARNESS_REFEREE_SHELL_REDIRECT` | 1 | `ACTIVE` | 前置钩子 `guard-pre-tool.mjs` 会拦截包含重定向符（`>`）且命令行同时出现 `contracts/` 或 `scripts/lint-redlines.mjs` 字符串的 Shell 命令。 | 查看契约或门禁脚本一律使用 `read_file` 工具；执行红线检查直接运行 `make lint-redlines`。 |
| `ANTI_FALSE_GREEN_COVERAGE_DROP` | 1 | `ACTIVE` | 在 `backend-bff/src` 或 `backend-orchestrator/src` 新增业务模块后若未同步补齐高覆盖率单测，触发 `verify-anti-false-green.mjs` 覆盖率下限拦截。 | 每新增一个服务端源码模块，必须在对应 `tests/` 目录同步编写覆盖正常路径、异常分支与持久化恢复的单元测试。 |
| `FASTAPI_NESTED_ROUTE_MCCABE_SUM` | 1 | `ACTIVE` | 在 FastAPI 外层路由注册函数内嵌套多个带条件/异常分支的闭包路由时，Ruff `C901`（`max-complexity = 10`）将内层闭包复杂度汇总计入外层函数导致超限。 | 将校验与业务逻辑拆为模块顶层独立纯函数，路由注册器仅保留薄分发壳并按职责域分函数注册。 |
| `CACHE_HIT_VOICE_META_FALLBACK` | 1 | `ACTIVE` | `PUBLIC` 音频缓存命中跳过上游 TTS 合成时，若未提前解析目标音色名且未在 `index.json` 持久化 `voice_used`，命中响应会回退展示抽象槽位名（如 `HOST_PRIMARY`）而非真实音色名。 | 在计算缓存键与查询缓存前先解析实际目标音色名，并在 `public-audio-cache/index.json` 同步持久化 `voice_used` 与 `provider_used` 元数据。 |
| `UI_SCROLL_AND_AUDIO_PRELOAD_POLISH` | 1 | `ACTIVE` | 长页面滚动时若左侧导航栏未加 `sticky top-0 h-svh` 会随内容滚出视口；自定义 Web Audio 播放器若同时用 `fetch` 解码波形并给 `<audio src>` 赋同一网络地址，会触发重复预加载与 `net::ERR_ABORTED`。 | 导航侧栏固定使用 `sticky top-0 h-svh overflow-y-auto`；自定义波形播放器统一将 `fetch` 归一化后的音频字节封装为内存 `Blob` URL 供给 `<audio preload="none">`。 |
| `SHADCN_HALLMARK_DATA_SLOT_COLLISION` | 1 | `ACTIVE` | Hallmark `base.css` 默认用 `[data-slot] { background: linear-gradient(...) }` 为照片占位槽绘制渐变背景，而 `shadcn/ui` 在所有交互组件（如 `<button data-slot="button">`）上使用同名 `data-slot` 属性；由于 `background-image` 层叠高于 `background-color`，直接引入裸 `[data-slot]` 会覆盖主按钮纯色背景导致按钮文字对比度失效。 | 在与 `shadcn/ui` 共存的项目中，将 `base.css` 的照片槽选择器限定为 `figure[data-slot]`，并对自定义滑块轨道显式声明水平基准尺寸（`h-1.5 w-full`），随后在深浅双模式下核验真实渲染对比度。 |
| `MOTION_LAYOUT_ID_INITIAL_PROJECTION` | 1 | `ACTIVE` | 在带入场位移的容器（如 `<motion.div initial={{ y: 4 }} animate={{ y: 0 }}>`）内挂载带 `layoutId` 的分段滑块指示器时，若未包裹 `<LayoutGroup>` 且未设 `initial={false}`，首帧位移未收敛阶段触发的 FLIP 坐标测量会导致激活胶囊出现首屏偏移残影。 | 通用分段组件统一包裹 `<LayoutGroup id={layoutId}>` 隔离命名空间，并为激活滑块声明 `initial={false}`，确保首次挂载零残影且后续切换保持平滑弹簧动画。 |
| `GRID_1FR_TABLE_OVERFLOW_AND_BLOB_REVOKE` | 1 | `ACTIVE` | 双栏网格使用 `1fr`（等价 `minmax(auto,1fr)`）且右栏未设 `min-w-0` 时，宽表格会将容器撑出 `1440px` 视口；`anchor.click()` 后同步调用 `URL.revokeObjectURL` 会提前中断浏览器异步下载；大峰值量程下同侧锚定的双条水平参考线标签易垂直重叠。 | 双栏网格统一使用 `minmax(0,1fr)` 并为子容器补齐 `min-w-0`；Blob URL 延迟 `1500 ms` 回收；水平双参考线标签左右错位锚定（`start`/`end`），首尾 X 轴刻度按视口内侧对齐。 |
