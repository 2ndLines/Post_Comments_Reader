# Post&Comments Reader 文档总索引（SSOT 导航）

## 管辖边界

- **主管收录范围（In-Scope）**：登记全仓全部活跃设计、需求、决策、契约与运维文档的唯一权威归口（Single Source of Truth, SSOT）及文档维护纪律。
- **绝对排他范围（Out-of-Scope）**：本文档仅提供导航索引与归口声明，严禁在本文档编写具体业务规则、技术设计正文或接口字段。

---

## 一、SSOT 唯一归口总表

原则：**一类事实只在一处维护**；跨文档依赖仅使用相对路径引用，严禁复制正文。

| 关注领域 | 权威文档 / 目录 | 唯一管辖职责（只改这里） |
| --- | --- | --- |
| **产品需求（What）** | [prd/prd.md](prd/prd.md) | 全栈主产品需求、合规与计费产品规则 |
| **产品需求（分端）** | [prd/prd-ios.md](prd/prd-ios.md)、[prd/prd-admin-console.md](prd/prd-admin-console.md)、[prd/prd-testbench.md](prd/prd-testbench.md) | 各端业务流程、页面交互与功能验收标准 |
| **领域术语** | [GLOSSARY.md](../GLOSSARY.md) | 全仓统一产品与界面名词定义 |
| **高层架构（HLD）** | [hld.md](hld.md) | 唯一系统级总体架构：系统边界、双区物理隔离拓扑、进程角色、跨端主链路、契约体系、技术选型总览与质量目标 |
| **详细设计（LLD · iOS）** | [lld/ios.md](lld/ios.md) | iOS 工程架构、防重绑 SSRF 与安全采集、Share Extension 信封、播放混音引擎、双包隔离与端侧存储安全 |
| **详细设计（LLD · 后端）** | [lld/backend.md](lld/backend.md) | 统一后端目录与分层不变量、编排与重排算法、在线安全门禁、声线着色、双域 DEK 加密擦除、滑动窗口与毫点结算状态机 |
| **详细设计（LLD · 管理端）** | [lld/admin-console.md](lld/admin-console.md) | 区域零信任隔离、Passkey 与角色切换、Config-as-Code 签名发布、应急开关、运维闭环与管理前端装配 |
| **详细设计（LLD · 测试台架）** | [lld/testbench.md](lld/testbench.md) | `testbench-runner` 双态模式、`PipelineHooks`、样本库格式、JWS 门禁证明与台架前端设计 |
| **详细设计（LLD · 部署）** | [lld/deployment.md](lld/deployment.md) | 容器分层构建、Docker Compose 联调、宿主机端口互斥与云端隔离发布规范 |
| **架构决策（Why）** | [adr/](adr/) 与 [architecture-decisions.md](../.agents/rules/architecture-decisions.md) | 只增不改的技术选型决策记录（被取代项仅在头部标 `Superseded`） |
| **工程治理台账** | [governance/toolchain-and-resources.md](governance/toolchain-and-resources.md)、[governance/library-governance-registry.md](governance/library-governance-registry.md) | 全阶段依赖/云资源登记规范与库偏离/落地缺口治理台账 |
| **跨端接口与算法契约** | `packages/contracts/`、[packages/canonical-spec/SPEC.md](../packages/canonical-spec/SPEC.md) | 全栈 API 路由、Schema、OpenAPI 派生与文本清洗/指纹黄金向量唯一来源（严禁在 Markdown 中手抄副本） |
| **运行期参数与配置** | `config/`、`contracts/` | 阈值、配额、费率、音色增益、站点规则与门禁配置（设计文档仅引用符号） |
| **专项冻结与验收运维** | [ios_ui_freeze.md](ios_ui_freeze.md)、[testing/manual-checklist.md](testing/manual-checklist.md)、[unattended_mode_README.md](unattended_mode_README.md) | 原型界面冻结对照、发版前手工/真机验收清单与无人值守操作指南 |
| **进行中任务级 SPEC** | [specs/web-antd6-ui-foundation.md](specs/web-antd6-ui-foundation.md) | 单次迭代增量规格（任务闭环后归档至历史区） |
| **AI 研发规则与宪章** | [AGENTS.md](../AGENTS.md)、`.agents/rules/`、`.agents/specs/`、`.specify/memory/constitution.md` | 代理行为红线、测试守卫、无人值守协议与 `spec-kit` 运行时约束摘要 |

---

## 二、归档纪律与文档守卫

1. **历史归档区只读冻结**：已完成的历史计划、被取代的选型报告与旧版合稿前文档统一存放在 `docs/archive/`。归档目录**永久只读**，新变更严禁回改归档文件；所有活跃文档严禁链接至 `docs/archive/`，AI 编码代理默认不检索归档目录。
2. **自动化文档守卫（`make docs-lint`）**：由 [scripts/verify-docs-ssot.mjs](../scripts/verify-docs-ssot.mjs) 强制校验活跃骨架完整性、总索引全量登记、跨文档相对路径死链、禁用旧失效路径、HLD/LLD 显式管辖边界、HLD 篇幅上限与 ADR 索引一致性，已接入 `make lint`。
