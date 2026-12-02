# 环境层

## 目的

让代理在可复现、互不干扰的环境中运行服务和测试。

## 应对的失败

F7 环境问题。

## 资产

| id | 说明 | 状态 |
|---|---|---|
| `environment.make-targets` | `Makefile` 中的 `dev-*`、`testbench-db*`、`test-*`、`generate-ios` 等入口 | active |
| `environment.port-isolation` | `.agents/rules/orchestration.md`：自测禁止占用常驻端口，使用内存实例或动态端口 | active |
| `environment.preview-launch` | `.claude/launch.json`：Claude Code 预览服务配置，目前只有原型 | active |
| `environment.ui-test-stubs` | iOS `--uitest` 启动参数切换的确定性桩服务（`#if DEBUG`） | active |
| `environment.real-db` | Docker Postgres；`PCR_REQUIRE_REAL_DB=1` 时缺依赖直接失败 | active |

## 缺口

- `environment.port-isolation` 是文字规则（`enforceable: false`），没有检测自测占用常驻端口的脚本。
- `environment.preview-launch` 未配置 BFF、管理后台等真实服务，Claude Code 预览只能打开原型。是否需要由用户决定，暂不列入 BACKLOG。

## 归属与变更

- 按 [META R5](../../../.claude/rules/harness/META.md) 由代理维护。新增常驻服务或端口时，同步更新 `AGENTS.md` §5 的端口列表和本层条目。
