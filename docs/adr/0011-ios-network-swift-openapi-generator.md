# 0011 iOS 网络层采用 Apple `swift-openapi-generator`（D-I）

* 状态：已采纳（2026-11-29，负责人）；19 个接口已迁入生成客户端
* 适用路径：`ios/ConvergedAPI/**`、`ios/App/AppShell/Services/**`
* 背景：手写 `*Wire` 结构体与请求代码随契约变化需要人工同步。
* 决定：由 OpenAPI 经构建插件生成客户端（generator 与 runtime 用 `exactVersion` 锁定）。保留的胶水：传输层（SPKI 证书锁定）、中间件（鉴权与刷新、HMAC v3 签名、区域头、`HTTPErrorMiddleware`）、错误映射、生成类型到领域模型的转换与摘要校验。
* 必须保持：
  * 签名中间件对实际发送的路径与请求体字节调用 `RequestHmacSigner`。
  * 不新增手写 `*Wire`；新接口一律走生成客户端。
  * 向前兼容：契约导出不输出 `additionalProperties: false`。
* 仍为手写的接口：SSE 编排（[0004](0004-client-stream-channel-sse.md)）、两个二进制下载、`onboarding_samples`、仅调试构建的 `auth_login`、依赖查询参数的 `client_config_bundle`（注册表支持查询参数后迁移）。
* 后果：命令行构建须带 `-skipPackagePluginValidation`；Xcode 中需一次性信任插件。
* 待定：传输层是否改用官方 `swift-openapi-urlsession`；`Package.resolved` 是否纳入版本库。
* 机器检查：`scripts/lint-redlines.mjs` 的 `IOS_GENERATED_ROUTE`（已迁移接口不得走手写路径）。
