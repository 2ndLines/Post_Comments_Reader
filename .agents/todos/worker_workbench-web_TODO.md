# Workbench Web 研发测试管理平台子任务清单 (`worker_workbench-web_TODO.md`)

> **环境与进度快照**
> * **所属角色**：`workbench-web`（`@web-v4`）
> * **负责主任务**：`M-WEB-05`, `M-WEB-06`, `M-WEB-07`（100% 兼容 `M-WEB-01..04` 全部静态与运行期不变量）
> * **独占白名单路径**：`tools/workbench/web/`、`.agents/todos/worker_workbench-web_TODO.md`、`.agents/mistakes/mistakes_workbench-web.md`
> * **技术栈与门禁约束**：React 19 + TypeScript (`strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`) + Tailwind v4 + shadcn/ui + Motion；Biome `noExcessiveCognitiveComplexity <= 15`（45 文件全通过）、零 `any`、零 `!`、全量物理量纲后缀（`Ms`/`Sec`/`Bytes`/`Hours`/`Lufs`/`Dbtp`）、零禁用平台虚荣词、零常驻占用 `8787`/`8788`/`5179` 端口
> * **当前阶段**：`M-WEB-05`, `M-WEB-06`, `M-WEB-07` 及 `W-08`（PM/QA 视角 `cursor-unslop` 文案与人性化标签全面清理）全部完成并通过静态门禁与不变量核验

---

## M-WEB-05：三级分组导航壳层、Dashboard 真实数据图表总览与双视角测试报告中心

- [x] **W-05-1**：升级 `src/types/workbench.ts`、`src/lib/report-normalizers.ts`、`src/lib/api-client.ts`、`src/lib/report-recorder.ts`、`src/lib/client-storage.ts` 与 `src/context/workbench-context.tsx`（扩展 `WorkbenchNavKey` 默认 `"dashboard"` 及 `?tab=director`/`?tab=tts`/`?tab=routing` 旧链接自动归一映射，补齐 `TestRunRecord`/`DashboardAnalyticsResponse` 类型与 7 个报告/基线/红线 API 客户端及自动脱敏上报器） — 证据：`tools/workbench/web/src/types/workbench.ts`、`tools/workbench/web/src/lib/report-normalizers.ts`、`tools/workbench/web/src/lib/api-client.ts`、`tools/workbench/web/src/lib/report-recorder.ts`、`tools/workbench/web/src/lib/client-storage.ts`、`tools/workbench/web/src/context/workbench-context.tsx`，`verify_web_v4_selfcheck.mjs` 与 `tsc -b --noEmit` 退出码 `0`
- [x] **W-05-2**：新增通用分段控制器 `src/components/shared/apple-segmented.tsx`（及 `src/index.css` `.apple-segmented` 样式），重构 `src/components/shell/app-shell.tsx` 与 `src/App.tsx`（升级品牌头为「研发测试管理平台」，左侧三级分组导航 + `layoutId` 弹簧高亮，顶栏整合「同步账本」按钮并移除各子页面重复 `ExecutionAccountBar`） — 证据：`tools/workbench/web/src/index.css`、`tools/workbench/web/src/components/shared/apple-segmented.tsx`、`tools/workbench/web/src/components/shell/app-shell.tsx`、`tools/workbench/web/src/App.tsx`，`biome check src && vite build` 退出码 `0`
- [x] **W-05-3**：构建 `Dashboard` 真实数据总览视图 `src/components/dashboard/dashboard-view.tsx` 与原生响应式 SVG 图表组件 `src/components/dashboard/dashboard-charts.tsx`（5 项 KPI 卡片、诚实空状态一键触发全栈基线回归套件、`P50/P95/P99` 延迟趋势与 `300 ms`/`1500 ms` SLO 虚线、LLM+TTS 净支出与缓存抵扣柱状图、五大维度门禁健康分布图、已测供应商实测对比表） — 证据：`tools/workbench/web/src/components/dashboard/dashboard-view.tsx`、`tools/workbench/web/src/components/dashboard/dashboard-charts.tsx`，`make lint-workbench-web` 退出码 `0`
- [x] **W-05-4**：构建 `测试报告中心` 主从视图 `src/components/reports/test-reports-view.tsx`、经营预算测算面板 `src/components/reports/finops-budget-panel.tsx` 与跨次对比面板 `src/components/reports/report-diff-panel.tsx`（`lg:grid-cols-[340px_1fr]` 左侧类型筛选 + 清空记录确认弹窗，右侧 `研发验收报告` / `经营预算报告` `25%` 毛利安全线测算 / `跨次对比 (Diff)` 三视角切换，真实 Blob 导出 Markdown 与 JSON） — 证据：`tools/workbench/web/src/components/reports/test-reports-view.tsx`、`tools/workbench/web/src/components/reports/finops-budget-panel.tsx`、`tools/workbench/web/src/components/reports/report-diff-panel.tsx`，`make lint-workbench-web` 退出码 `0`

---

## M-WEB-06：核心测试执行降噪重构（分步播客质量实验室 + 分段并发压测与安全红线套件 + 自动沉淀报告）

- [x] **W-06-1**：构建 `播客质量与声学调优` 三步工作流视图 `src/components/quality/quality-lab-view.tsx`，并无损更新 `src/components/director/script-line-editor.tsx` 与 `src/components/tts/tts-studio-view.tsx`（顶部分段步骤条 + 紧凑帖子队列切换；第 1 步整合样本导入与清洗/译制分段切换；第 2 步以脚本精修为主画布并将提示词进化收纳为折叠区、提供「定稿并进入语音合成」跳转；第 3 步将联合试听与主观声学打分收纳为折叠面板并在整篇合成后自动上报 `QUALITY_PIPELINE` 报告，100% 保留全部静态不变量） — 证据：`tools/workbench/web/src/components/quality/quality-lab-view.tsx`、`tools/workbench/web/src/components/director/script-line-editor.tsx`、`tools/workbench/web/src/components/tts/tts-studio-view.tsx`，`verify_web_v4_selfcheck.mjs` 退出码 `0`
- [x] **W-06-2**：构建 `并发压测与红线验证` 分段隔离视图 `src/components/testing/concurrency-redlines-view.tsx`（含实时 5 项安全与合规红线套件执行器），并更新 `src/components/routing/multi-user-concurrency-panel.tsx` 与 `src/components/routing/routing-simulator-panel.tsx` 接入 `CONCURRENCY_LOAD` 与 `COST_SIMULATION` 自动报告沉淀 — 证据：`tools/workbench/web/src/components/testing/concurrency-redlines-view.tsx`、`tools/workbench/web/src/components/routing/multi-user-concurrency-panel.tsx`、`tools/workbench/web/src/components/routing/routing-simulator-panel.tsx`、`tools/workbench/web/src/components/routing/routing-concurrency-view.tsx`，`make lint-workbench-web` 退出码 `0`

---

## M-WEB-07：测试资源管理分栏与分段降噪重构（Master-Detail 用户注册管理 + 分段基础设施管理）

- [x] **W-07-1**：重构 `用户注册管理`（`src/components/accounts/accounts-ios-view.tsx`、`src/components/accounts/account-register-panel.tsx`、`src/components/accounts/ios-prefs-editor.tsx`）为 `lg:grid-cols-[380px_1fr]` 左列已注册账号主表 + 顶部弹窗触发（`+ 注册新账号` 默认密码 `test123456`、`批量造号`、`登录核验` `Dialog`）+ 右列选中用户四段式详情检查器（`配额与档位` / `语言与导播偏好` / `视频与断点游标` / `合规擦除`） — 证据：`tools/workbench/web/src/components/accounts/accounts-ios-view.tsx`、`tools/workbench/web/src/components/accounts/account-register-panel.tsx`、`tools/workbench/web/src/components/accounts/ios-prefs-editor.tsx`，`make lint-workbench-web` 退出码 `0`
- [x] **W-07-2**：重构 `基础设施管理`（`src/components/infra/infra-config-view.tsx`）为顶部分段控制（`大模型 LLM` / `神经语音 NEURAL_TTS` / `原生语音 LLM_TTS` / `本机底座与缓存池` 附实时计数），单屏仅展示当前类别资源面板并 100% 保留 `cache_hit === true` 静态断言 — 证据：`tools/workbench/web/src/components/infra/infra-config-view.tsx`，`verify_web_v4_selfcheck.mjs` 退出码 `0`
- [x] **W-07-3**：执行全量静态门禁、静态不变量自检与生产构建核验（含 `#52` 1440x900 网格 `minmax(0,1fr)` + `min-w-0` 防撑破、Blob URL 异步延迟回收及 `19200 ms` 峰值双 SLO 左右错位防重叠修复） — 证据：`test-reports-view.tsx`、`finops-budget-panel.tsx`、`report-diff-panel.tsx`、`accounts-ios-view.tsx`、`dashboard-charts.tsx`，`pnpm --dir tools/workbench/web exec biome format --write src && make lint-redlines && make lint-workbench-web` 退出码 `0`

---

## M-WEB-08：面向 PM 与 QA 视角的 `cursor-unslop` 冗余开发注释清理与人性化标签覆盖

- [x] **W-08**：完成 Group B 共 16 个核心业务与测试资源组件（`quality/`、`director/`、`tts/tts-studio-view.tsx`、`accounts/`、`infra/`）及 Group A 视图的 PM/QA 可读性重构：全面移除后端路由路径、服务端 JSON 文件名、加密签名实现细节与括号内代码字段名，统一接入 `@/lib/ui-labels` 中文语义字典与格式化器（`formatPostHumanTitle`、`formatUnitHumanLabel`、`formatUtteranceKindLabel`、`formatVoiceSlotLabel`、`formatVendorHumanName` 及全套枚举映射），并完整保留 `cache_hit === true`、`SAME_LANG_VERBATIM` 只读锁、三步质量流、主从弹窗账号管理等全部静态不变量；证据：`tools/workbench/web/src/components/quality/quality-lab-view.tsx`、`tools/workbench/web/src/components/director/*.tsx`（7 文件）、`tools/workbench/web/src/components/tts/tts-studio-view.tsx`、`tools/workbench/web/src/components/accounts/*.tsx`（3 文件）、`tools/workbench/web/src/components/infra/*.tsx`（4 文件），`pnpm --dir tools/workbench/web exec biome check src/components/quality src/components/director src/components/tts src/components/accounts src/components/infra`（退出码 `0`）与 `make lint-redlines`（退出码 `0`）

---

## 历史已完成阶段归档（M-WEB-01 .. M-WEB-04）

- [x] **M-WEB-01..04**：v3.0 纯客户端底座、动态供应商管理、分批编导进化、真实 Web Audio 波形与多用户并发压测全部完成并通过独立主线验收（详见 git 历史与 `MASTER_TODO.md`）
