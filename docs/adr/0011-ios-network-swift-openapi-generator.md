# 0011 iOS 网络层采用 Apple `swift-openapi-generator`，按官方用法集成（D-I）

* 状态：已采纳（2026-11-29，负责人）；2026-12-01 负责人要求按官方规范与最佳工程实践选型，修订本文“集成方式”。19 个接口已迁入生成客户端。下表“目标”一列中，传输层、依赖锁定、二进制下载、错误响应、测试替身已于 2026-12-01 实施；SSE 有待决事项，暂缓。
* 适用路径：`ios/ConvergedAPI/**`、`ios/App/AppShell/Services/**`、`ios/App/AudioEngine/**`（网络部分）、`ios/project.yml`
* 依据：官方文档 swift-openapi-generator 1.14（Configuring the generator、FAQ、Examples）、swift-openapi-runtime 1.13（EventStreams）、swift-openapi-urlsession 1.4（README、Configuration），2026-12-01 经 Context7 查阅。版本号为同日 GitHub 最新发布标签。

## 决定

由 `packages/contracts` 导出的 OpenAPI 生成 Swift 客户端，不手写 `*Wire` 结构体与请求代码。

| 方面 | 官方做法 | 现状 | 目标 |
| --- | --- | --- | --- |
| 代码生成方式 | 首选构建插件，生成代码不入库；必须入库时才用命令插件或 CLI | 构建插件（`OpenAPIGenerator`） | 保持。命令行构建带 `-skipPackagePluginValidation`，Xcode 中一次性信任插件 |
| 生成代码的模块 | 生成代码放独立 framework 时，`accessModifier` 用 `public` 或 `package` | 独立 framework `ConvergedAPI`，`public` | 保持 |
| 配置 | `generate`、`accessModifier`、`namingStrategy`（`idiomatic` 出现命名冲突时退回 `defensive`）等 | `types` + `client`、`public`、`idiomatic` | 保持；接口子集仍由 `ios-openapi.ts` 生成（同时负责去掉 `additionalProperties: false` 与可空引用降级），不改用配置中的 `filter` |
| 传输层 | `swift-openapi-urlsession` 的 `URLSessionTransport`；可传入自定义 `URLSession`（含 delegate） | 自写 `DataFetchClientTransport` 包装 `fetchData`：响应头被丢弃并固定写成 `application/json`，响应体整体缓冲 | **已实施（2026-12-01）**：`StreamingHttpTransport.generatedClientTransport(streamingBodies:)` 由生产与本地回环传输实现，返回 `ConvergedAPIClientFactory.transport(session:)`，即官方 `URLSessionTransport`（`.buffered`）包住各自的 `URLSession`。生产代码中已没有自写 `ClientTransport` 和 `fetch` 路径 |
| SSE | 运行时提供 `asDecodedServerSentEventsWithJSONData(of:)`，对 `text/event-stream` 响应体做流式解码；需要支持流式的传输层（`URLSessionTransport` 在 iOS 15+ 支持） | `SseStreamingOrchestrationClient` 手写请求编码与帧解析 | `streams_orchestrate` 迁入生成客户端，用运行时解码 `StreamEvent`；续传、epoch / revision 与播放映射逻辑保留在 `AudioEngine`。**暂缓，待负责人决定**（见下节“SSE 迁移的待决事项”） |
| 二进制下载 | `application/octet-stream` 响应体为 `HTTPBody` 字节流 | 手写 | **已实施（2026-12-01）**：`account_data_export_download` 走生成客户端，`DataExportService` 用 `ConvergedBinaryBody.data(_:upTo:)` 读取（上限 64 MiB）；`SessionHeadersMiddleware` 不再覆盖生成客户端按操作设置的 `Accept`。音频切片不迁：播放引擎按 SSE 事件 `audio_descriptor.stream_url` 给出的地址（含主备地址并行请求）下载，不是按操作调用，仍用锁定的 `URLSession` 直连 |
| 错误响应 | 在 OpenAPI 中声明错误响应，按生成的 `Output` 枚举分支处理；未声明的状态落入 `.undocumented` | 契约只声明 200、400、401、403；`HTTPErrorMiddleware` 把所有非 2xx 转为 `ConvergedHTTPError` | 调用方按 `Output` 处理已声明错误；中间件只保留给未声明状态作兜底。**已实施（2026-12-01）**：契约用 `errorStatuses` 声明路由专属状态；`pnpm contracts:gen` 由 iOS 子集生成 `ios/ConvergedAPI/ConvergedDeclaredErrors.swift`（各操作声明的状态表 + 每个 `Output` 的 `ConvergedOperationOutput` 实现）。中间件对已声明状态且正文能解码为 `ApiError` 的响应放行到 `Output`，其余（未声明状态、正文不是 `ApiError`，如代理错误页）仍抛 `ConvergedHTTPError`。调用方处理自己关心的分支（如数据导出 `.notFound` 返回 nil），其余 `throw output.failure` |
| 测试替身 | 生成的 `Client` 遵循 `APIProtocol`，单元测试实现该协议做替身 | 服务每次调用 `makeConvergedAPIClient` 新建客户端，测试在 `fetch` 闭包层打桩 | 服务依赖注入 `any APIProtocol`（生产注入 `Client`，测试注入替身）；`fetch` 层打桩只保留给中间件与传输层自身的测试。**已实施（2026-12-01）**：服务经注入的 `ConvergedClientProviding` 取得 `any APIProtocol`（因区域与令牌随调用变化，按调用构造）；生产为 `GeneratedConvergedClientProvider`。服务测试注入 `Tests/TestSupport` 的 `StubConvergedClients` / `StubConvergedAPI`（按操作打桩，记录输入与每次所取客户端的区域、令牌、是否签名；`reply` 按生产规则把状态与 JSON 转成 `Output` 或抛错）。走传输层的测试只剩中间件、传输、共享 fixture 驱动的解码与映射测试，名单由 `scripts/check-workspace-deps.test.mjs` 固定 |
| 依赖锁定 | 应用应提交 `Package.resolved` | `.xcodeproj` 整体被 `.gitignore` 忽略，`Package.resolved` 不入库；Firebase 用 `from:` 浮动 | **已实施（2026-12-01）**：`.gitignore` 只放行 `project.xcworkspace/xcshareddata/swiftpm/Package.resolved`，该文件入库；Firebase 改为 `exactVersion: 13.2.0`（与锁文件一致）。门禁构建尚未加 `-onlyUsePackageVersionsFromResolvedFile`：门禁脚本受保护，需负责人解锁后补 |

固定版本（2026-12-01 均为最新）：generator 1.14.4、runtime 1.13.4、swift-http-types 1.8.0；新增 urlsession 1.4.0。

## 必须保持

* SPKI 证书锁定与 TLS 1.3：锁定在 `URLSession` 的 delegate 中，不能因换传输层而失效。
* HMAC v3：`RequestSigningMiddleware` 对实际发送的路径与请求体字节调用未修改的 `RequestHmacSigner`。
* 向前兼容：iOS 用的 OpenAPI 不输出 `additionalProperties: false`。
* 生成类型只在 `AppShell/Services/ConvergedAPIMapping*.swift` 转为领域模型，不进入 `SharedKit` 或 `AudioEngine` 的公开接口。

## 实施前须验证

* ~~流式模式下证书锁定仍生效~~ **已验证（2026-12-01）**：`ConvergedAPITransportPinningTests` 用本机 TLS 服务器（自签名证书）在 `.buffered` 与流式两种模式下各跑一次：接受证书的会话 delegate 被调用且请求完成（正向对照），`SpkiPinnedSessionDelegate` 拒绝同一服务器（反例）。流式模式虽为任务安装 `BidirectionalStreamingURLSessionDelegate`，但它不处理认证质询，质询回落到会话 delegate。破坏验证：让生产传输不交出会话、或让对照 delegate 不接受证书，测试均失败。普通接口仍用 `.buffered`（与原 `session.data(for:)` 行为一致），流式模式留给 SSE 迁移。
* ~~XcodeGen 重新生成工程时 `Package.resolved` 不被覆盖或删除~~ **已验证（2026-12-01）**：`xcodegen generate` 前后文件逐字节相同；随后 `xcodebuild -resolvePackageDependencies -onlyUsePackageVersionsFromResolvedFile` 成功且文件不变。
* CN 包二进制隔离（`scripts/verify-ios-cn-binary.sh`）在引入 urlsession 后仍通过。

## 备选

* 继续用自写传输层：能保留现有测试替身，但响应头丢失、无法流式，SSE 与二进制下载无法迁入生成客户端。
* 改用命令插件并提交生成代码：便于审查生成物，但与官方首选做法不同，且需在每次契约变更后手动运行。

## 后果

* 新增依赖 `swift-openapi-urlsession` 1.4.0（2026-12-01 负责人确认下载并引入）。
* 迁移后手写网络代码只剩：`URLSession` 与锁定 delegate 的构造、中间件、错误映射、生成类型到领域模型的映射、SSE 事件到播放引擎的映射。

## SSE 迁移的待决事项（2026-12-01）

* ~~**请求体中的 null**~~ **已决定并实施（2026-12-01，负责人：服务端接受缺省）**：编排请求里的三个可空字段（`units[].parent_id`、`video_chapter.detected_audio_lang`、`resume_cursor.ephemeral_task_id`）改为 `.nullable().default(null)`，即缺省键按 null 解析，解析结果仍是 `string | null`，服务端处理代码不变。生成类型省略 nil 键的请求因此可被接受（`bff-hardening-regressions` 的 HTTP 用例与契约用例覆盖）。
* **`video_chapter_directive` 事件**：只有 iOS 解析它，契约与服务端都没有。删除，或补进契约。
* **宽松解码**：手写解析对旁白文本、服务端文本摘要有回退（如 `noticeText ?? hostText`、摘要缺失时取 `audio_descriptor` 中的值）；生成解码严格按契约，回退会消失。
* **重连**（推断，未经测试证实）：重连循环只在 `AudioEngineError.streamInterrupted` 时重试，但生产代码中没有任何地方抛出该错误，真实断流可能不会触发续传。迁移时应补“注入 `URLError(.networkConnectionLost)`”的用例。
* 该改动属于流式状态机，按 `AGENTS.md` §5 需独立对抗审查。

## 机器检查

* `scripts/lint-redlines.mjs` 的 `IOS_GENERATED_ROUTE`：已迁移接口不得走手写路径。
* `scripts/check-workspace-deps.test.mjs`（门禁 `monorepo-deps` 套件）：`ios/App`、`ios/ConvergedAPI`、`ios/SharedKit`、`ios/IngestKit`、`ios/ShareExtension` 中不得出现 `ClientTransport` 实现；`*Wire` 类型只允许清单 `IOS_LEGACY_WIRE_TYPES` 中的 9 个，清单只减不增（新增类型或删除类型后未更新清单都会失败）。`ios/Tests` 不在扫描范围内。
* 门禁构建尚未加 `-onlyUsePackageVersionsFromResolvedFile`（门禁脚本受保护，需负责人解锁）。
