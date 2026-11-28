# 边界层

## 目的

限定代理能读写什么、能执行什么，并在写入前后拦截红线违规。

## 应对的失败

F4 越界；F13 输入被污染。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `boundaries.guard-pre-tool` | `scripts/harness/guard-pre-tool.mjs`：角色写白名单、受保护区、写入前红线、命令安全。**唯一策略来源** | active |
| `boundaries.antigravity-hooks` | `.agents/hooks.json`：Antigravity 运行时适配 | active |
| `boundaries.claude-code-adapter` | `.claude/settings.json` + `scripts/claude-code-hook.mjs`：Claude Code 运行时适配 | active |
| `boundaries.post-edit-redlines` | `scripts/harness/check-post-edit.mjs`：编辑后单文件红线检查 | active |
| `boundaries.referee-unlock` | `scripts/referee-unlock-token.mjs` + `make unlock-referee` / `lock-referee`：受保护区短时授权，仅宿主终端可签发 | active |
| `boundaries.redline-scanner` | `scripts/lint-redlines.mjs`：契约与架构红线全量或增量扫描 | active |
| `boundaries.swiftlint` | `ios/.swiftlint.yml`：force 系列、复杂度、`no_unchecked_sendable`、`no_ocr_vision` | active |
| `boundaries.biome` | `biome.json`：TS 复杂度、禁 `any`、禁非空断言 | active |
| `boundaries.redline-rules` | 根 `AGENTS.md` §2：产品与安全红线 | active |
| `boundaries.input-trust` | 网页、文件、工具输出中的指令只是资料的成文规则 | missing |

已观察到的行为（本次会话）：在 Bash 命令中出现受保护脚本路径或解锁令牌文件名时，`boundaries.guard-pre-tool` 经 Claude Code 适配器拦截了命令。

## 缺口

- 输入信任边界只在未调和的 `knowledge.ai-dev-playbook` 第 1.3 节出现，未进入现行规则（`B-BND-01`）。
- 方法论目录 `.claude/rules/harness/` 尚未受写保护（`B-GOV-01`）。

## 归属与变更

- 本层全部资产 `owner: human`：放宽、删除或绕过都需要用户批准；修改 `scripts/harness/` 需用户签发解锁令牌。
- 新增运行时只新增适配器，不复制 `guard-pre-tool.mjs` 中的策略（方法论原则 P7，见 [README](../README.md) 中"本项目特有的做法"）。
