# 工程架构映射与模块单向依赖规约

## 1. 模块依赖有向无环图（严禁反向或横向越级引用）
* **客户端 iOS 依赖链**：
  * `ios/ShareExtension` ──▶ `ios/SharedKit`（仅限信封密封模型与基础类型，禁止链接 SQLite3 或 WebKit）
  * `ios/IngestKit` ──▶ `ios/SharedKit`
  * `ios/App/AudioEngine` ──▶ `ios/SharedKit`
  * `ios/App/Features`（后置阶段） ──▶ `ios/SharedKit/Protocols`
  * `ios/App/AppShell`（装配入口） ──▶ `SharedKit` + `IngestKit` + `AudioEngine` + `Features`
* **服务端依赖链**：
  * `backend-bff/src/pipeline` ──▶ `backend-bff/src/domain` + `backend-bff/src/ports`（严禁直接引用 `adapters`）
  * `backend-orchestrator/src/orchestrator/pipeline` ──▶ `contracts.py` + `ports.py`（严禁直接引用具体外部厂商客户端）

## 2. 统一验证命令映射
* 契约与红线校验：`make lint-redlines`
* iOS 编译与单测：`make lint-ios && make test-ios`
* BFF 网关检查与单测：`make lint-bff && make test-bff`
* AI 编排检查与单测：`make lint-ai && make test-ai`
* 全仓集成验收：`make harness-verify`
