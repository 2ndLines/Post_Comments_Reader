# Matt Pocock Skills 按需取用指南

## 一、管辖边界

- **主管收录范围**：本文档收录外部仓库 `https://github.com/mattpocock/skills` 中的可用技能清单、核心用途、本项目安装状态、按需安装命令与适用场景建议，供研发与产品协作阶段查阅取用。
- **绝对排他范围**：本项目全局研发规范与红线归口 `AGENTS.md`；产品与系统设计规格归口 `docs/prd.md` 与 `docs/sdd.md`；各技能的完整执行指令归口其安装后的 `SKILL.md` 文件，本文档不复写具体执行细则。

---

## 二、安装与取用方式

### 2.1 按需安装单个技能

在项目根目录执行以下命令（仅安装指定技能至 `.agents/skills/`，避免全量安装造成上下文冗余）：

```bash
npx skills add "https://github.com/mattpocock/skills" --skill <技能名>
```

如需一次安装多个技能，可重复传入 `--skill` 参数：

```bash
npx skills add "https://github.com/mattpocock/skills" --skill <技能A> --skill <技能B>
```

### 2.2 浏览仓库最新技能列表

```bash
npx skills add "https://github.com/mattpocock/skills" --list
```

### 2.3 本项目取用注意事项

- **命名冲突规避**：仓库中的 `prototype` 技能在本项目已安装并更名为 `matt-prototype`（用于与 `emil-prototype` 区分），请勿重复执行 `--skill prototype`。
- **依赖关系**：`grill-me` 内部调用 `grilling`，两者需成对保留。
- **流程隔离**：涉及外部 Issue Tracker 工单流的技能（如 `setup-matt-pocock-skills`、`to-tickets`、`triage`、`wayfinder`、`implement`、`implement-spec`）与本项目既有的 `MASTER_TODO.md` 协作流程存在重叠，如无明确迁移需求不建议混用。

---

## 三、本项目已安装技能

| 技能名 | 仓库原名 | 定位与用途 | 本地路径 |
| :--- | :--- | :--- | :--- |
| `matt-prototype` | `prototype` | 快速构建一次性原型以验证设计问题，支持逻辑/状态机单页演练与 UI 多方案探索 | `.agents/skills/matt-prototype/SKILL.md` |
| `grill-me` | `grill-me` | 交互入口，触发 `grilling` 对方案或设计进行多轮追问对齐 | `.agents/skills/grill-me/SKILL.md` |
| `grilling` | `grilling` | 按决策树分轮追问，逐层消除方案与产品设计中的隐性假设 | `.agents/skills/grilling/SKILL.md` |
| `to-spec` | `to-spec` | 将已对齐的讨论与代码认知直接汇总为结构化规格说明 | `.agents/skills/to-spec/SKILL.md` |
| `code-review` | `code-review` | 围绕编码规范（Standards）与需求规格（Spec）双轴并行审查代码变更 | `.agents/skills/code-review/SKILL.md` |

---

## 四、未安装技能全量目录（按需取用）

### 4.1 需求澄清、架构设计与排错（开发期推荐按需补装）

| 技能名 | 核心用途 | 建议取用时机 |
| :--- | :--- | :--- |
| `ask-matt` | 技能路由器，根据当前场景推荐应使用仓库中的哪项技能或流程 | 不确定该选哪项技能时 |
| `diagnosing-bugs` | 针对疑难故障与性能退化的系统化定位排查循环 | 联调或线上出现复杂 Bug、性能劣化时 |
| `codebase-design` | 围绕“深模块（deep modules）”设计接口、划分边界与提升可测试性 | 设计核心模块边界与抽象接口时 |
| `improve-codebase-architecture` | 扫描代码库寻找模块深化重构机会，生成可视化 HTML 报告并逐项评估 | 阶段性重构代码架构时 |
| `domain-modeling` | 梳理与统一项目领域模型、术语表（`GLOSSARY.md`）与架构决策记录（ADR） | 领域术语需要集中收敛或编写 ADR 时 |
| `grill-with-docs` | 在多轮追问对齐方案的同时同步产出 ADR 与术语表文档 | 需要边决策边沉淀架构文档时 |
| `research` | 针对高可信一手资料开展调研，并将结果整理为仓库内的 Markdown 文档 | 需要后台调研外部 API、标准或技术资料时 |
| `to-questionnaire` | 将当前无法自行决断的设计分叉整理成问卷供他人填写 | 需要异步收集多方业务决策意见时 |

### 4.2 任务拆解、工单流与工程执行（与本项目现有流程有重叠，谨慎按需取用）

| 技能名 | 核心用途 | 备注 |
| :--- | :--- | :--- |
| `setup-matt-pocock-skills` | 为仓库初始化 Matt Pocock 工程技能体系（Issue Tracker、分拣标签与领域文档布局） | 运行其余工单流技能的前置配置 |
| `to-tickets` | 将计划、规格或对话拆解为带依赖阻塞关系的追踪工单 | 与本项目 `MASTER_TODO.md` 功能重叠 |
| `triage` | 按状态机对 Issue 与外部 PR 进行分类、验证并输出代理可执行简报 | 适用于基于 GitHub Issues 协作的仓库 |
| `wayfinder` | 将跨多会话的超大型工程拆解为决策工单地图并逐步收敛 | 适用于超长周期开放式架构探索 |
| `implement` | 按既定规格或工单清单实施代码开发 | 本项目开发默认遵循 `AGENTS.md` 实施流 |
| `implement-spec` | 承接 `to-spec` 与 `to-tickets` 的产物进行代码落地 | 依赖 `to-tickets` 工单体系 |
| `tdd` | 红-绿-重构测试驱动开发流程 | 本项目已有专属 `worker-tdd-loop` 技能 |
| `pr` | 生成结构化 Pull Request 描述正文 | 需要规范化提交外部 PR 时按需安装 |

### 4.3 协作交接、复盘与工具脚本

| 技能名 | 核心用途 | 建议取用时机 |
| :--- | :--- | :--- |
| `handoff` | 将当前会话上下文压缩为交接文档，供后续新会话无缝接手 | 长对话上下文接近上限需切换会话时 |
| `claude-handoff` | 将当前会话直接移交给后台新代理继续执行 | 仅限支持后台移交的 Claude Code 场景 |
| `retro` | 对当前编码会话开展过程复盘 | 阶段性里程碑结束后复盘经验教训时 |
| `chief-of-staff` | 在单会话内统筹多个子代理推进长周期目标 | 需多子代理协同编排复杂目标时 |
| `loop-me` | 针对工作区内待构建的工作流规格进行追问梳理 | 设计自动化工作流规格时 |
| `wizard` | 生成交互式 Bash 向导脚本，引导人工完成只能由人执行的环境配置或迁移步骤 | 涉及凭证配置、第三方后台操作等人工步骤时 |
| `teach` | 在当前工作区语境下向用户讲解新概念或新技能 | 需要边看代码边学习特定技术概念时 |
| `wait-what` | 当上一条表述未传达清楚时，重新组织并清晰重述观点 | 沟通出现歧义需要重新表述时 |
| `writing-for-agents` | 编写或修订面向 AI 代理的技能文件、`AGENTS.md` 或 `CLAUDE.md` | 维护本项目自定义技能或全局规则时 |
| `software-factory` | 设计软件工厂（任务流水线与外部服务接入）的共享词汇体系 | 构建自动化研发流水线架构时 |

### 4.4 专项写作、特定技术栈与辅助钩子

| 技能名 | 核心用途 | 适用范围 |
| :--- | :--- | :--- |
| `writing-fragments` | 写作探索阶段：挖掘原始素材片段，暂不定型结构 | 长文/技术博客写作 |
| `writing-shape` | 写作定型阶段：将原始素材逐段打磨成完整文章 | 长文/技术博客写作 |
| `writing-beats` | 写作编排阶段：按节奏节点组织素材，确保概念先定义后引用 | 长文/技术博客写作 |
| `setup-ts-deep-modules` | 在 TypeScript 仓库中接入 `dependency-cruiser`，强制深模块入口封装 | TypeScript 工程架构治理 |
| `setup-pre-commit` | 配置 Husky + lint-staged（Prettier、类型检查与测试）提交前门禁 | 需要引入 Git Pre-commit 钩子时 |
| `migrate-to-shoehorn` | 将测试文件中的 `as` 类型断言迁移为 `@total-typescript/shoehorn` | 仅限使用该测试库的 TS 项目 |
| `scaffold-exercises` | 创建包含题目、参考解与讲解并通过 Lint 校验的练习目录结构 | 仅限教学/课程练习仓库 |
| `git-guardrails-claude-code` | 配置 Claude Code 钩子拦截高危 Git 命令（`push`、`reset --hard` 等） | 仅限 Claude Code 环境 |
