# Post&Comments Reader 生产同构后端与新版测试台架主任务清单 (MASTER_TODO)

> **运行态与环境快照**
> * **架构拓扑**：`backend-orchestrator` (`127.0.0.1:8788`) + `backend-bff` (`127.0.0.1:8787`) + `workbench-web` 纯客户端 (`127.0.0.1:5179`)
> * **当前契约版本**：`.agents/specs/workbench_v3_contracts.md` v4.0
> * **勾选权限锁**：本文件**仅限 Coordinator 读写与勾选**。每个主任务必须先由对应业务 Worker 完成全部子任务（`.agents/todos/worker_<角色>_TODO.md`）并通过模块门禁，再经独立 `verifier` 在 `eval/` 下运行**主任务线跨进程黑盒集成测试**（前端叠加真实浏览器交互核验）通过后，方由 Coordinator 勾选 `[x]`；未通过一律打回原 Worker 修复。

---

## 一、`backend-orchestrator` 编排服务主任务线（归属：`backend-ai`）

- [x] **M-AI-01：独立常驻 HTTP 服务入口与动态大模型供应商持久化（含必填计价与历史密钥迁移）** — *独立主线集成验收通过 (`#39` `eval/verify_workbench_v3_mainline.mjs` PHASE 1)*
  * **交付要求**：集成 `uvicorn` 提供 `python -m orchestrator.server` 启动入口；在 `PCR_ORCHESTRATOR_DATA_DIR` 持久化 `llm_vendors.json`（`0600` 权限）；首次启动自动从 `.workbench.secrets.json` 迁入已配密钥的 LLM 供应商（升级 `deepseek-flash` 与 `https://api.deepseek.com`）；实现厂商预设目录 `/internal/v2/catalog/llm-vendors`（含默认模型列表与参考价）、动态增删改查、草稿/实例连通性探测、必填 `LlmBillingConfig` 校验（缺计价返 `422`）、`LlmInferenceParams` 透传、真实 Token `usage` 采集与单次成本核算，以及同区密钥解析 `/internal/v2/vendors/resolve-linked-key`。
  * **主线独立验收标准**：启动真实进程后通过 HTTP 新增自定义与预设供应商（验证缺计价被 `422` 拦截）、验证跨区密钥复用请求被 `403` 拦截、杀进程重启后配置与密钥脱敏状态完整保留。

- [x] **M-AI-02：清洗测试、跨语种翻译测试与大帖分批增量编导会话引擎** — *独立主线集成验收通过 (`#39` `eval/verify_workbench_v3_mainline.mjs` PHASE 2, `251` 单元分批合并与原文哈希锁验证)*
  * **交付要求**：实现 `/internal/v2/testing/clean`（HTML/控制字符剥离、`tau_lineage` 层级降级、纯图识别与标准 `unit_id||author_id||clean_text` SHA-256 计算）与 `/internal/v2/testing/translate`（含安全校验与成本明细）；实现有状态分批编导会话 `/internal/v2/director/sessions`（支持单帖分多批导入突破 200 条上限）及 `/internal/v2/director/sessions/{id}/generate-script`，输出完整可读结构化朗读脚本（严格保证 `SAME_LANG_VERBATIM` 逐字回填原文零篡改、离线回退显式置位 `fallback_to_offline: true`），且 `/internal/v2/streams/plan` 同步消费已接入供应商与激活提示词。
  * **主线独立验收标准**：连续分多批投递超过 200 条评论至真实进程，成功生成结构化朗读脚本且每条同语种语句 `text_sha256` 与原始输入 100% 吻合。

- [x] **M-AI-03：编导与翻译 `system_prompt` 版本库、标杆回归集与人工修订对比进化接口** — *独立主线集成验收通过 (`#39` `eval/verify_workbench_v3_mainline.mjs` PHASE 2, `422 VERBATIM_TEXT_IMMUTABLE` 与版本回滚重启恢复验证)*
  * **交付要求**：持久化 `prompts_store.json`，提供预设高质量编导/翻译初始 `system_prompt` 正文及只读协议安全尾注；实现版本新增、激活切换与一键回滚、高分标杆样本保存，以及 `/internal/v2/director/evolve-prompt`（对比原脚本与人工修订稿/评分，生成差异归因分析、新版 `system_prompt` 候选稿与推理参数建议；若检测到篡改 `SAME_LANG_VERBATIM` 正文则返 `422`）。
  * **主线独立验收标准**：通过真实 HTTP 提交原脚本与人工调整顺序/串场词后的修订稿，成功产出可激活的新版提示词候选且重启后版本历史不丢失；故意篡改同语种评论正文提交时准确返回 `422`。

---

## 二、`backend-bff` 网关、账户体系与双域缓存主任务线（归属：`backend-bff`）

- [x] **M-BFF-01：独立常驻网关进程、真实邮箱账号注册登录与预置 `Test Bench` 账号** — *独立主线集成验收通过 (`#39` `eval/verify_workbench_v3_mainline.mjs` PHASE 1, `0600` PBKDF2 零明文与双进程重启持久化验证)*
  * **交付要求**：提供 `backend-bff/run-server.mjs` + `src/server.ts` 独立常驻 HTTP/SSE 服务（支持按请求 `X-Region-Code` 路由双区域鉴权校验，并代理 `/v2/ops/orchestrator/*` 至编排服务）；在 `PCR_BFF_DATA_DIR` 持久化注册用户库（密码加盐哈希存储，严禁明文）与配额账本；启动时自动预置邮箱 `test_bench@gmail.com`、用户名 `Test Bench`（初始密码 `test123456`）；实现 `/v2/auth/register`、`/v2/auth/login`、`/v2/ops/users`（含批量快速创建、更新订阅档位、各账号独立 `ios_prefs`、并发挂载任务 `mounted_task`、快捷设置剩余配额与重置日频控）及真实账号注销擦除 `/v2/account/erasure`。
  * **主线独立验收标准**：启动真实 BFF 进程，验证 `test_bench@gmail.com` + `test123456` 登录成功并签发有效令牌、注册新邮箱账号（错误密码返回 `401`、重复邮箱返回 `409`）、重启进程后用户与独立配额账本完整保留、磁盘文件中无明文 `test123456`。

- [x] **M-BFF-02：生产同构 TTS 公私双域缓存（`PUBLIC` 磁盘持久化 + Singleflight 防击穿 + `PRIVATE` 内存加密隔离）** — *独立主线集成验收通过 (`#39` `eval/verify_workbench_v3_mainline.mjs` PHASE 3, 10 并发 Singleflight 仅 1 次合成/句、`PRIVATE` 越权 `403` 验证)*
  * **交付要求**：实现 `DiskBackedDualDomainAudioCache`，将 `PUBLIC` 域切片持久化至 `backend-bff/.runtime-data/public-audio-cache/` 并内置 Singleflight 并发合成合并锁；`PRIVATE` 域维持内存 `AES-256-GCM` + `HKDF` 会话隔离，禁止读写 `PUBLIC` 缓存；原生音频流端点 `/v2/streams/audio/public/:cacheKey` 与 `/v2/streams/audio/private/:taskId/:uttId` 返回正确音频 MIME 类型与 `X-Audio-SHA256`。
  * **主线独立验收标准**：真实并发发起多个相同公开语句合成请求只触发 1 次上游 TTS 调用，二次请求及重启后请求均返回 `cache_hit: true` 且新增合成成本为 `0`；账号 B 访问账号 A 的 `PRIVATE` 切片真实返回 `403 PRIVATE_CACHE_FORBIDDEN`。

- [x] **M-BFF-03：动态 TTS 供应商管理（区分神经 TTS 与 LLM TTS）、脚本合成计费与路由降本模拟** — *缓存命中真实音色元数据修复验证通过 (`#43` + `eval/verify_workbench_v3_mainline.mjs` + 浏览器实测 `8/8` 缓存命中回显真实音色名)*
  * **交付要求**：实现 TTS 预设目录 `/v2/ops/catalog/tts-vendors`（显式分类 `NEURAL_TTS` 与 `LLM_TTS` + macOS 原生离线底座探测）与动态实例持久化（支持同区关联大模型密钥复用与 TTS 计价规则）；实现携带用户真实 Bearer + `X-Payload-HMAC` 签名的 `/v2/ops/tts/synthesize-script`（支持整篇或单句合成、实时扣减所选用户配额、中途耗尽触发 `quota_exhausted_handover`、输出分项成本与缓存节省金额）；实现 `/v2/ops/routing/config` 与 `/v2/ops/routing/simulate` 路由降本测算（含 `CNY`/`USD` 汇率换算与并发预算熔断阈值）。
  * **主线独立验收标准**：使用不同注册用户的真实签名请求执行脚本合成，准确核销各自独立配额、低配额用户准确返回 `handover` 未播单元、路由降本接口准确输出跨币种成本与缓存抵扣测算。

---

## 三、`tools/workbench/web` 纯客户端重构主任务线（归属：`workbench-web`）

- [x] **M-WEB-01：纯客户端底座、shadcn 全局导航壳层、用户账号注册与跨模块执行账号切换** — *`eval/verify_workbench_v3_mainline.mjs` PHASE 4 + 浏览器 `1440x900` 实测 `Test Bench` 默认登录、`test123456` 注册、批量造号、iOS 偏好同步及重启保留通过*
  * **交付要求**：构建浏览器端 `WebCrypto` `HMAC-SHA256` 签名请求客户端与 `localStorage` 客户端草稿持久化层；启动自动登录或绑定默认账号 `Test Bench (test_bench@gmail.com)`；顶栏提供全局/模块级执行账号切换器（实时展示当前账号区域、档位与剩余配额）及无闪烁深浅色主题切换；实现「用户账号与 iOS 业务设置联动」模块（邮箱注册默认初始密码 `test123456`、一键批量造号、按账号独立配置归属区/档位/剩余配额/语言偏好/导播偏好/公私缓存域/视频章节/断点续传及账号擦除测试）。
  * **主线独立验收标准**：浏览器打开默认展示 `Test Bench` 已登录状态，注册新账号并切换后，各模块请求真实携带新账号签名令牌，刷新页面客户端草稿与当前选中状态不丢失。

- [x] **M-WEB-02：生产基础设施配置模块（动态新增供应商 + 模板自动填充 + 必填计价 + 连通试听）** — *浏览器实测动态供应商展示、预设目录填充、必填计价校验、`deepseek-cn` 连通测试与表格零溢出通过*
  * **交付要求**：废除固定预设空白卡片，主表仅展示已实际添加接入的供应商实例，分设「大模型 (LLM)」「神经 TTS」「LLM 原生 TTS」与本机离线语音底座；实现「新增/编辑供应商」抽屉/弹窗：支持从厂商目录选择（自动带出 `base_url`、协议、默认候选模型下拉列表与参考计价，且允许手动输入新模型 ID）或选择“自定义厂商”全字段手填；强制校验大模型计价配置，开放推理参数调节，支持保存前/后直接测试连通性或选音色试听。
  * **主线独立验收标准**：浏览器实测选择预设厂商（如 Gemini / DeepSeek）自动填充 `base_url` 与可选模型列表，未填计价时拦截提示，测通保存后加入已接入列表且重启后端不丢失。

- [x] **M-WEB-03：清洗 · 翻译 · 朗读脚本编导与提示词对比进化工作台** — *浏览器实测 `240` 条分 3 批会话合并、跨语种切换自动同步 `en-US`、`SAME_LANG_VERBATIM` 双重只读锁与 `evolve-prompt` 进化闭环通过*
  * **交付要求**：支持选择执行账号、内置多场景基准样本包及 JSON/JSONL 多批文件导入（兼容单帖多批追加与多帖队列）；分步提供清洗对照与打分、跨语种翻译对照修订与打分、编导 `system_prompt` 全文编辑与历史版本切换/回滚/标杆防退化对比；渲染完整朗读脚本编辑器（`SAME_LANG_VERBATIM` 原文严格只读锁定，开放选片增删、上下调序、章节标题、主持人串场词、跨语种译文、音色槽位、封闭情绪枚举与停顿毫秒数修改），支持人工评分并一键回送 LLM 获取差异归因与新版 `system_prompt` 候选稿及 A/B 验证。
  * **主线独立验收标准**：浏览器实测分批导入评论生成朗读脚本，确认同语种评论正文不可篡改而串场词/顺序/情绪可调，回送进化产出新版提示词候选并可采纳切换。

- [x] **M-WEB-04：TTS 语音合成评价工作台（真实 Web Audio 波形 + 命中时标「缓存命中」）与路由降本 / 多用户并发测试中心** — *浏览器实测真实 `<canvas>` 波形、仅命中时渲染「缓存命中」徽标、6 用户差异化业务并发触发 `HTTP 200: 6` 通过*
  * **交付要求**：支持一键载入已定稿朗读脚本执行整篇联播或单句重合成，以及独立音色/联合试听；采用 Web Audio `decodeAudioData` 绘制真实音频振幅波形与键盘可操作进度条；**严格执行仅在 `cache_hit === true` 时显示「缓存命中」徽标（未命中不标额外状态标签）**；展示原币种与折算币种分项成本账单及声学评价打分；实现「供应商路由降本」策略配置与测算表，以及「多用户并发测试」面板（为不同注册用户挂载不同真实业务、勾选任意多用户、设并发模式与预算熔断上限、一键并发触发，实时渲染吞吐率、`P50/P95/P99` 延迟、状态码分布、缓存命中率与真实账本核销结果）。
  * **主线独立验收标准**：浏览器实测合成脚本展示真实波形，二次合成同一公开帖时准确显示「缓存命中」且新增 TTS 成本为 `0`；在并发面板为多个注册用户挂载不同业务并勾选一键触发，后端产生真实用户核销流水与并发统计指标。

---

## 四、清理切换与全链路终验（归属：`verifier` + `coordinator`）

- [x] **M-INT-01：下线旧版 `tools/workbench/` 冗余实现、统一启动脚本与全栈主任务线端到端终验** — *`make workbench` 三进程监督启动、`eval/verify_workbench_v3_mainline.mjs`、全仓静态/单测/覆盖率门禁及 `1440x900` 浏览器全链路终验（`final_step_211.png`）全部通过*
  * **交付要求**：更新 `Makefile` 提供一键启动三进程开发环境命令并清理旧版 `tools/workbench/public/` 废弃静态前端代码；由独立 `verifier` 在 `eval/` 跑通全量主任务线黑盒集成验收套件，并通过浏览器子代理在 `http://127.0.0.1:5179/` 完成全模块真实操作与截图核验，全仓门禁（`lint-bff`、`test-bff`、`lint-ai`、`test-ai`、`lint-workbench-web`、`lint-redlines`）全部退出码为 `0`。


---

## 五、v4.0 产品研发测试管理平台升级主任务线（Dashboard · 报告中心 · 执行降噪 · 资源分栏）

- [x] **M-BFF-04：持久化测试报告中心存储、Dashboard 真实统计聚合与一键安全红线 / 全栈基线套件引擎（归属：`backend-bff`）** — *独立主线集成验收通过 (`#51`/`#57` `eval/verify_workbench_v4_platform.mjs`, `runs.json` `0600` 权限、沙箱零残留、Kill/Restart 9 条报告完整恢复)*
  * **交付要求**：在 `backend-bff/.runtime-data/test-reports/runs.json`（权限 `0600`，严格禁止落盘任何明文密钥、密码、令牌或帖子/评论原文）持久化 `TestRunRecord`；暴露 `/v2/ops/reports/runs`（增删查）、`/v2/ops/reports/dashboard`（基于真实运行记录聚合 KPI、延迟分位序列、成本与缓存节省堆叠序列、五大维度门禁健康分布与供应商实测对比，无记录时严格返回空数组）、`/v2/ops/testing/redlines-run`（真实执行私有切片跨账号 `403`、跨区令牌 `403`、同语种篡改 `422`、低配额 `handover`、临时账号擦除零残留检查并自动入库）与 `/v2/ops/testing/baseline-suite`（真实执行冷启动合成 + 二次 `PUBLIC` 缓存命中 + Singleflight 并发合并 + 安全红线 + 路由成本测算并自动入库）；单函数认知复杂度严格控制在 `<= 10`，补齐单测确保 `make lint-bff && make test-bff` 零告警通过。
  * **主线独立验收标准**：启动真实双进程后，初始 `/v2/ops/reports/dashboard` 返回 `has_real_runs: false` 且图表数组全空；触发 `/v2/ops/testing/redlines-run` 与 `/v2/ops/testing/baseline-suite` 后返回 `PASS` 裁决，重启 BFF 进程后历史报告与 Dashboard 统计完整保留，且 `runs.json` 权限为 `0600`、零明文敏感数据或原文泄露。

- [x] **M-WEB-05：三级分组导航壳层、Dashboard 真实数据图表总览与双视角测试报告中心（归属：`workbench-web`）** — *`eval/verify_workbench_v4_platform.mjs` + 浏览器 `1440x900` 实测 SVG 图表、双视角报告、Diff 与真实 Markdown/JSON 下载（`final_step_298.png`）通过*
  * **交付要求**：重构 `app-shell.tsx` 为三级分组侧边栏（「概览与决策」：`Dashboard`、`测试报告中心`；「核心测试执行」：`播客质量与声学调优`、`并发压测与红线验证`；「测试资源管理」：`用户注册管理`、`基础设施管理`），将「同步账本」整合进顶栏粘性毛玻璃工具条并移除各子页面重复的 `ExecutionAccountBar`；实现 `Dashboard`（KPI 卡片 + 基于真实后端聚合数据的 SVG `P50/P95/P99` 延迟趋势与 `300 ms`/`1500 ms` SLO 参考线、LLM+TTS 净支出与缓存节省堆叠柱状图、多维门禁健康度分布图、供应商实测对比表，空状态提供一键「运行全栈基线回归套件」）；实现 `测试报告中心`（按类型筛选、**研发验收报告**与**经营预算报告**双视角切换、按活跃用户规模与 `FREE/PLUS/PRO` 档位动态测算月度算力与毛利安全线、任意两次运行并排 Diff 对比、一键导出 Markdown 与 JSON）。
  * **主线独立验收标准**：浏览器打开默认进入 `Dashboard`；触发基线套件后真实渲染全部 SVG 图表且数值与后端 API 吻合；在 `测试报告中心` 切换研发/经营双视角、执行两次运行 Diff 与导出均无报错。

- [x] **M-WEB-06：核心测试执行降噪重构（分步播客质量实验室 + 分段并发压测与安全红线套件 + 自动沉淀报告）（归属：`workbench-web`）** — *`eval/verify_workbench_v3_mainline.mjs` + `eval/verify_workbench_v4_platform.mjs` + 浏览器实测三步合成 `7/7` 缓存命中与三段并发红线自动归档通过*
  * **交付要求**：新增 `播客质量与声学调优` 统一视图，顶部采用分段步骤条（`1. 样本与清洗译制` / `2. 脚本编导与进化` / `3. 语音合成与声学波形`），将提示词版本对比进化、双角色联合试听、主观声学打分等低频高级面板收纳为按需展开抽屉/折叠区；新增 `并发压测与红线验证` 统一视图，顶部分段切换（`多用户并发压测` / `安全与合规红线套件` / `路由策略与降本仿真`）确保单屏仅聚焦单一测试手段；每次合成、压测或成本仿真完成后自动向 `/v2/ops/reports/runs` 上报真实运行记录；**100% 保持 `eval/verify_workbench_v3_mainline.mjs` 全部静态源码断言与 `lib/*` 导出签名兼容**。
  * **主线独立验收标准**：`eval/verify_workbench_v3_mainline.mjs` 全量通过；浏览器实测三步质量工作流与一键红线套件执行顺畅，完成后在 `测试报告中心` 自动可见对应新报告。

- [x] **M-WEB-07：测试资源管理分栏与分段降噪重构（Master-Detail 用户注册管理 + 分段基础设施管理）（归属：`workbench-web`）** — *浏览器 `1440x900` 深浅双模式核验主从用户管理弹窗与四段基础设施面板零横向溢出通过*
  * **交付要求**：将 `用户注册管理` 重构为左列注册账号主表（顶部弹窗触发 `+ 注册新账号` 默认初始密码 `test123456`、`批量造号`、`登录核验`，消除原页面顶部常驻双表单挤压）+ 右列当前选中用户的分段详情面板（`配额与档位` / `语言与导播偏好` / `视频与断点游标` / `合规擦除`）；将 `基础设施管理` 重构为顶部分段控制（`大模型 LLM` / `神经语音 NEURAL_TTS` / `原生语音 LLM_TTS` / `本机底座与缓存池`），单屏仅渲染当前类别资源表与操作项，完整保留预设填充、必填计价校验与实时试听能力。
  * **主线独立验收标准**：浏览器 `1440x900` 深浅双模式下核验用户左表右详情切换、弹窗注册新账号、基础设施四类分段切换零横向溢出且操作闭环。

- [x] **M-INT-02：v4.0 研发测试管理平台独立主线黑盒验收与真实浏览器全模块终验（归属：`verifier` + `coordinator`）** — *`#57` 跨进程验收全绿 + 浏览器全模块终验 `final_step_298.png` + 全仓门禁退出码 `0`*
  * **交付要求**：由独立 `verifier` 编写并运行 `eval/verify_workbench_v4_platform.mjs`（同时回归 `eval/verify_workbench_v3_mainline.mjs`），在真实跨进程环境下验证空态 Dashboard、一键红线套件、一键全栈基线套件、报告落盘 `0600` 权限与零敏感信息/原文泄露、重启恢复及前后端契约对齐；重启 `make workbench` 常驻三进程并通过浏览器子代理在 `http://127.0.0.1:5179/` 完成全部模块与深浅主题核验，全仓门禁退出码均为 `0`。
