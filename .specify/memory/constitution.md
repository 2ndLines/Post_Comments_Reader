<!--
Sync Impact Report
- Version: 1.0.0 → 1.0.1（PATCH：去重，原则语义不变）
- 变更：六项原则的具体条款改为链接权威事实源（根 AGENTS.md、ADR 索引、模块规则），不再在宪章内复述；
  “Architecture Stack” 与机器门禁清单改为指针。
- 原则增删：无。模板同步：无需改动。
-->

# Post&Comments Reader Constitution

本宪章只约束 spec-kit 产物（`spec.md`、`plan.md`、`tasks.md`）。每项原则给出名称、要旨与理由，具体条款以所链接的权威事实源为准；宪章与事实源不一致时以事实源为准，并通过 `/speckit-constitution` 修订本文（见根 [AGENTS.md](../../AGENTS.md) §1）。

## Core Principles

### I. Contract-First & Single Source of Truth (NON-NEGOTIABLE)

跨端路由、Schema 与枚举只在 `packages/contracts` 中定义并生成各端产物；清洗与摘要算法只在 `packages/canonical-spec`；运行期参数只在 `config/`；命名与量纲后缀全仓统一。

- 细则：[AGENTS.md](../../AGENTS.md) §3、[zod-openapi.md](../../.agents/rules/zod-openapi.md)、[packages/contracts/AGENTS.md](../../packages/contracts/AGENTS.md)、[SPEC.md](../../packages/canonical-spec/SPEC.md)；决策 D-F、D-G、D-I、D-J、D-K。

**Rationale**: 以单一代码契约驱动多端生成与校验，消除文档、服务端与客户端之间的语义漂移和手工适配缺陷。

### II. Verbatim Integrity & Product Redlines (NON-NEGOTIABLE)

原文零改写、无截图与 OCR、线上契约无自由提示词、无热榜与虚荣指标；端云对文本与音频做双摘要校验。

- 细则：[AGENTS.md](../../AGENTS.md) §2；摘要校验见 [ios/App/AudioEngine/AGENTS.md](../../ios/App/AudioEngine/AGENTS.md)。

**Rationale**: 守住版权合规、原文保真与克制的产品边界，防止提示词注入与内容篡改风险进入生产链路。

### III. Privacy, Identity Stripping & Dual-Region Isolation (NON-NEGOTIABLE)

凭证零出端、编辑与模型模块身份剥离、日志零敏感内容、两区物理隔离、缓存按公开与私有隔离、生产环境默认闭环。

- 细则：[AGENTS.md](../../AGENTS.md) §2、[apps/server/AGENTS.md](../../apps/server/AGENTS.md) §3、[ios/AGENTS.md](../../ios/AGENTS.md) §2–§3、[docs/hld.md](../../docs/hld.md)。

**Rationale**: 将合规与隐私隔离下沉为物理和编译期不变量，避免因单点配置或代码误用导致跨境泄漏或身份关联。

### IV. Secure Transport, Atomic Metering & Unidirectional DAG

验签先于解析、流式通道只用 SSE、额度在单事务内幂等核销、单仓依赖单向无环。

- 细则：[architecture-decisions.md](../../.agents/rules/architecture-decisions.md)（D-A、D-B、D-D、D-H）、[apps/server/AGENTS.md](../../apps/server/AGENTS.md) §2–§3；依赖方向由 `scripts/check-workspace-deps.test.mjs` 检查。

**Rationale**: 确保鉴权防线前置、计费账务原子一致以及全栈模块边界清晰可独立验证。

### V. Test-First, Real Evidence & Static Quality (NON-NEGOTIABLE)

先红后绿、测试分层与守卫 G1–G11、鉴权必败反例、禁止掩盖竞态、结论区分实测与推断、静态质量红线机器强制。

- 细则：[testing-discipline.md](../../.agents/rules/testing-discipline.md)、[AGENTS.md](../../AGENTS.md) §3。

**Rationale**: 防止假绿测试、不可复现竞态与静默类型逃逸绕过自动化防线。

### VI. Scoped Changes & Read-Only Boundaries

聚焦规格范围、归档只读、受保护裁判资产写锁定、高风险提交附破坏证明、禁止绕过钩子与未经指令推送。

- 细则：[AGENTS.md](../../AGENTS.md) §1、§6，[orchestration.md](../../.agents/rules/orchestration.md) §2，[testing-discipline.md](../../.agents/rules/testing-discipline.md) §3。

**Rationale**: 保证变更可审计、裁判机制不可被执行代理自行弱化，防止范围蔓延引入回归。

## Architecture Stack & Authoritative Pointers

技术选型以 [architecture-decisions.md](../../.agents/rules/architecture-decisions.md)（D-A 至 D-K，正文在 `docs/adr/`）为准；规划或实现不得偏离，确需偏离时停止并上报“决策变更请求”。系统设计入口见 [docs/README.md](../../docs/README.md)，各模块规约入口见根 [AGENTS.md](../../AGENTS.md) §5。

## Verification Workflow & Quality Gates

- **规格门禁**：`/speckit-plan` 必须在 Phase 0 前与 Phase 1 后执行 `Constitution Check`，未获审批的违宪项直接阻断；进入编码实现前，`spec.md` 必须清零 `[NEEDS CLARIFICATION]`，且 `/speckit-analyze` 必须零 `CRITICAL` 与零 `HIGH` 冲突。
- **机器门禁**：按改动范围执行根 [AGENTS.md](../../AGENTS.md) §4 与各模块 `AGENTS.md` 第 1 节列出的命令。

## Governance

本宪章在 spec-kit 全链路中约束 `spec.md`、`plan.md` 与 `tasks.md`：三者与本宪章冲突时必须修订前者（`/speckit-analyze` 判定为 `CRITICAL`），严禁稀释或静默忽略宪章条款。原则的新增、移除或放宽必须通过独立的 `/speckit-constitution` 修订并经项目负责人批准，按语义化版本递增（`MAJOR`：移除或非兼容重定义原则；`MINOR`：新增原则或实质扩展门禁；`PATCH`：措辞澄清与非语义修正）。下位细则只在链接的事实源中维护，不在本宪章复述。

**Version**: 1.0.1 | **Ratified**: 2026-12-01 | **Last Amended**: 2026-12-02
