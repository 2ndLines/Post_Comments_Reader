---
trigger: glob
globs: AGENTS.md, **/AGENTS.md, **/CLAUDE.md, .agents/rules/**, .claude/rules/**, .specify/memory/**
paths:
  - "AGENTS.md"
  - "**/AGENTS.md"
  - "**/CLAUDE.md"
  - ".agents/rules/**"
  - ".claude/rules/**"
  - ".specify/memory/**"
description: >-
  How to write and place agent instruction files (AGENTS.md, CLAUDE.md, rule files,
  spec-kit constitution) so they are loaded, non-duplicated and machine-checked.
---

# 代理指令文件编写规约

> 适用于根与模块 `AGENTS.md`、`CLAUDE.md`、`.agents/rules/*.md` 与 `.specify/memory/constitution.md`。资产登记、下沉优先（R3）与不复述（R4）的通用要求见 [META.md](../../.claude/rules/harness/META.md)，本文不复述，只写这类文件特有的做法。

## 1. 放在哪一层

| 层 | 只放 | 不放 |
| --- | --- | --- |
| 根 `AGENTS.md` | 事实源优先级、全栈禁区、全局底线、高频命令、按需加载指针表 | 只与某个目录有关的细则 |
| 模块 `AGENTS.md` | 本目录特有的验证命令、边界、隐性陷阱 | 上级文件或规则文件已写的内容 |
| `.agents/rules/*.md` | 跨模块、按路径触发的细则 | 只属于单个目录的规则 |
| spec-kit 宪章 | 原则名、要旨、理由与链接 | 条款正文（以根 `AGENTS.md` §1 为准） |

- 判断归属：只在改某类路径时才相关的，放带 `paths` 的规则文件或模块 `AGENTS.md`；每个任务都必须知道的，才放根文件。
- 能用契约、类型、测试或脚本表达的约束先下沉（META R3）；文字只保留需要判断的部分。

## 2. 让每份文件都能被加载
- 每个模块 `AGENTS.md` 旁放一份内容只有 `@AGENTS.md` 的 `CLAUDE.md`：Claude Code 只懒加载嵌套的 `CLAUDE.md`，不认 `AGENTS.md`。
- 每个模块 `AGENTS.md` 在根 `AGENTS.md` §5 按子路径单独登记一行；子域行只列"父目录文件 + 本子域文件"，不把兄弟子域一起列上。
- 规则文件写在 `.agents/rules/`，并在 `.claude/rules/` 下建同名相对符号链接。
- 规则文件的 frontmatter 同时写 `trigger`/`globs`（其他代理）与 `paths`（Claude Code），两者覆盖范围一致。
- 没有 `paths` 的规则每次会话都会加载，只留给确需常驻的文件（如 `architecture-decisions.md`）；正文写"按需加载"的文件必须带 `paths`。
- iOS 源目录下放了 `AGENTS.md` 或 `CLAUDE.md` 时，`ios/project.yml` 中对应 source 的 `excludes` 同时写 `<文件名>` 与 `**/<文件名>`，否则会被打进 App。

## 3. 单一事实源
- 一条规则只有一个定义处；其他文件写一句话加链接，不复述正文。
- 常量、清单、阈值与角色名以代码或 `config/` 为准：写符号名和文件路径（如 `JsonViewer.tsx` 的 `SUBSTRING_SENSITIVE_PATTERNS`），不手抄取值。
- 修改一条规则前，先按关键词检索全部出现处，一并修改或改为链接。
- 发现两处规则互相矛盾时停止，按根 `AGENTS.md` §1 的优先级裁决并修正低位文件，不能任选一处照做。

## 4. 写法
- 一个要点只写一个约束；包含多个条件或多个动作时拆成子要点。单行超过约 200 个汉字时必须拆分。
- 用指令句写出可检查的条件：谁、在什么情况下、必须或禁止做什么；同类要求用一致的强度词（必须、禁止、建议）。
- 写代理推断不出来的内容：禁区、已定决策、反模式（"不要自己写 X"）、隐性陷阱、验证命令。不写能从代码直接读出的结构说明。
- 已由工具强制的约束注明由谁拦截（如"由 SwiftLint 拦截"）；未被强制的约束保持简短，并考虑能否下沉。
- 现状与目标不一致时分别标明"现在"与"目标"，并写明按哪一个工作。
- 引用本地文件用相对 Markdown 链接（docs-lint 会检查死链）；命令写成可直接复制运行的完整形式。

## 5. 新增或修改时的检查清单
- 新增模块 `AGENTS.md`：
  1. 同目录新建 `CLAUDE.md`（内容为 `@AGENTS.md`）；
  2. 在根 `AGENTS.md` §5 登记一行（根文件受写锁保护，需用户先执行 `make unlock-referee TTL_MIN=10`）；
  3. 若在 iOS 源目录下，补 `ios/project.yml` 的 `excludes`；
  4. 在 `.agents/harness/inventory.json` 的 `knowledge.agents-modules` 条目中登记路径。
- 新增规则文件：按第 2 节写 frontmatter、建符号链接，并在 `inventory.json` 新增条目。
- 改完运行：`make docs-lint` 与 `node --test scripts/check-harness-rules.test.mjs`。

## 6. 机器守卫与缺口

| 约束 | 守卫 |
| --- | --- |
| 相对链接无死链、不引用已废弃路径；模块 `AGENTS.md` 由目录树自动发现 | `make docs-lint`（`scripts/verify-docs-ssot.mjs`、`scripts/lib/agent-docs.mjs`） |
| 每个模块 `AGENTS.md` 在根 §5 有登记，且同目录有导入它的 `CLAUDE.md` | `scripts/check-harness-rules.test.mjs` |
| iOS 源目录中的代理文档已从打包中排除 | `scripts/check-harness-rules.test.mjs` |
| 指针表、任务清单中的路径与门禁套件真实存在 | `scripts/check-harness-rules.test.mjs` |

- 缺口：跨文件重复、单行长度、`paths` 与 `globs` 是否一致尚无机器检查，依赖评审。
