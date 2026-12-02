# 工程架构映射与模块单向依赖规约

* **主管收录范围（In-Scope）**：定义全栈单仓（Monorepo）与客户端模块间的单向依赖有向无环图（DAG）及各模块标准增量验证命令。
* **绝对排他范围（Out-of-Scope）**：具体接口字段定义归口 `packages/contracts/`，业务算法与安全协议归口 `docs/backend_system_design.md` 与 `docs/sdd.md`。

---

## 1. 模块单向依赖拓扑（严禁反向或跨层循环引用）

* **共享底座包（`packages/`）**：
  * `packages/tooling`（零业务依赖：共享 `tsconfig`、`vitest` 配置）
  * `packages/canonical-spec`（零业务依赖：确定性清洗与 `uint32_be` 长度前缀指纹及黄金向量）
  * `packages/contracts` ──▶ `packages/canonical-spec`（`Zod` 权威契约源，单向生成 `contracts/` OpenAPI 与 Swift 协议模型）
  * `packages/config-schema` ──▶ `packages/contracts`（`config/` Schema 校验与 `Ed25519` 配置包签名验签）
  * `packages/ui` ──▶ `packages/contracts`（管理后台与测试台架共用的 `React 19 + Ant Design 6`（`@pcr/ui` 封装，含内置 `Form` 与 `Table`）`+ Tailwind CSS v4` 布局层共享组件，见 `docs/adr/0014-web-ui-antd.md`）
* **服务端与 Web 应用（`apps/`）**：
  * `apps/server` ──▶ `packages/{canonical-spec,contracts,config-schema}`（按入口物理分离 `entry/bff.ts` 与 `entry/admin-api.ts`；内部 `modules/{editorial,llm-substrate,tts-substrate}` 严禁引用用户身份层）
  * `apps/admin-web` ──▶ `packages/{contracts,ui}`（严禁直接引用 `apps/server` 内部实现）
  * `apps/testbench/runner` ──▶ `apps/server`（仅经导出子路径 `./pipeline`、`./ops-ports` 引用）+ `packages/{contracts,config-schema}`
  * `apps/testbench/web` ──▶ `packages/{contracts,ui}`
* **原生 iOS 客户端（`ios/`）**：
  * `ios/ShareExtension` ──▶ `ios/SharedKit`（严禁链接 `WebKit`、`Vision`、`SQLite3`、`SQLCipher`）
  * `ios/IngestKit`、`ios/App/AudioEngine`、`ios/App/Features` ──▶ `ios/SharedKit`（兄弟模块严禁横向互引）
  * `ios/App/AppShell` ──▶ `SharedKit` + `IngestKit` + `AudioEngine` + `Features`（按 `CN` / `Intl` 双 Target 条件编译隔离第三方遥测 SDK）

---

## 2. 模块级增量验证命令映射（日常开发与子代理自检优先使用）

* 主分支多文件合入前置编译与红线快检（免模拟器）：`make precheck`（`node scripts/precheck-compile.mjs`）
* 链接工作副本（`Workspace: "share"`）分支提交快检（免模拟器）：`node scripts/run-worktree-fast-gate.mjs`
* 子代理工作副本非空交付与写范围硬校验：`node scripts/verify-worktree-deliverable.mjs --worktree <目录> --allow-paths <前缀列表>`（或 `--branch <分支名>`）
* 宿主终端受保护契约与门禁热授权签发/回收：`make unlock-referee TTL_MIN=10` / `make lock-referee`
* 静态契约、红线与收敛基线快检：`node scripts/harness/run-gate.mjs --suite redlines`
* 单仓依赖与契约生成零漂移检查：`node scripts/harness/run-gate.mjs --suite monorepo-deps`
* 共享底座包增量验证：`node scripts/harness/run-gate.mjs --suite packages`
* 统一服务端增量验证：`node scripts/harness/run-gate.mjs --suite server`
* 区域管理后台前端增量验证：`node scripts/harness/run-gate.mjs --suite admin-web-v2`
* 研发测试台架增量验证：`node scripts/harness/run-gate.mjs --suite testbench`
* iOS 客户端构建与单元测试（自动适配单/双 Scheme）：`node scripts/harness/run-gate.mjs --suite ios`
* 阶段合入全栈验收总检：`node scripts/harness/run-gate.mjs --suite all`
