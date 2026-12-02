# iOS 客户端研发与安全规约（`ios/`，Swift 6 / iOS 18.0+）

> 适用架构决策：D-B、D-F、D-I（见 `.agents/rules/architecture-decisions.md`）；详设见 [docs/lld/ios.md](../docs/lld/ios.md)；契约步骤见 `.agents/rules/zod-openapi.md`；分享扩展红线见 [ShareExtension/AGENTS.md](ShareExtension/AGENTS.md)。

## 1. 常用验证命令
- 工程生成与静态检查：`make generate-ios`、`make lint-ios`
- 双宿主单测与国区二进制扫描：`make test-ios`、`bash scripts/verify-ios-cn-binary.sh`
- 手动执行 `xcodebuild` 须附带 `-skipPackagePluginValidation`（用于 OpenAPI 构建插件）

## 2. 模块代码与端侧数据唯一归属

| 变更目标 | 唯一落点与依赖约束 |
| --- | --- |
| 界面与 ViewModel | `App/Features/<功能>/`（View 仅持有 ViewModel，依赖 Features 层小协议） |
| 服务实现与装配 | `App/AppShell/Services/` 并在 `AppServiceContainer` 装配（新增服务须同步补 `--uitest` 桩） |
| 播放、混音、SSE、音频缓存 | `App/AudioEngine/`（`PlaybackEngine` actor；离线朗读走同一 `LocalReadingCoordinator` 管线） |
| 领域模型、协议、加密库、指纹 | `SharedKit/`（`IngestKit`、`AudioEngine`、`Features` 仅依赖 `SharedKit`，兄弟模块不互引） |
| 网页抓取、清洗、SSRF 防护 | `IngestKit/`、`ShareExtension/Core/`（顶层构造器注入，禁用可变全局单例） |

| 端侧数据 | 唯一归属 | 关键约束 |
| --- | --- | --- |
| 第三方站点凭证 | 主 App 独占 Keychain（`AfterFirstUnlockThisDeviceOnly`） | 不写入数据库、App Groups 或日志 |
| 播放进度位置 | `AudioRenderBackend` 报告的渲染位置 | 不在引擎、ViewModel 或视图另起计时器推算 |
| 本地加密音频与快照库 | `EncryptedAudioCacheStore`（100 MB LRU）与 `SQLCipher` | 文件保护设 `.completeUntilFirstUserAuthentication` 且 `isExcludedFromBackup = true` |
| 分享扩展产出 | `App Groups` 收件箱信封（`packages/contracts/src/inbox.ts`） | 由主 App 读取；扩展内不开库、不读凭证 |

## 3. 双包隔离、Swift 6 并发与 `@Observable`
- **双独立安装包**：最低部署 `iOS 18.0`；`PostCommentsReaderCN`（`com.pcr.app.cn`，`MetricKit` + 备案公示，编译链接期零 `Firebase`/`Crashlytics` 符号）与 `PostCommentsReaderIntl`（`com.pcr.app`）共享源码按 target 隔离；新增 SPM 依赖须负责人确认并以 `exactVersion` 写入 `project.yml`，同步提交 `Package.resolved`。
- **并发与界面状态**：跨并发域模型为不可变 `Sendable` 值类型，可变状态封闭在 `actor` 内；ViewModel 与协调模型统一 `@MainActor @Observable final class`（自有模型用 `@State private var`，外部传入用 `let`/`var`，双向绑定用 `@Bindable`，非渲染属性标 `@ObservationIgnored`，被观察类型尽量 `Equatable`）；视图外观察使用 `App/AppShell/ObservationLoop.swift`（SwiftLint 强制阻断旧 `ObservableObject`、`!`/`try!`/`as!`/`fatalError` 与 `@unchecked Sendable`）。

## 4. 生成式网络、凭证闭环与流控防线
- **生成客户端与传输安全（[ADR 0011](../docs/adr/0011-ios-network-swift-openapi-generator.md)）**：不新建 `URLSession`，复用带 `SpkiPinnedSessionDelegate`（TLS 1.3 + SPKI 锁定）的现有传输（仅 `127.0.0.1` 回环开发配置除外）。列入 `IOS_GENERATED_OPERATION_IDS` 的接口经 `ConvergedClientProviding` 取 `any APIProtocol` 调用（生产走官方 `URLSessionTransport`，服务测试注入 `StubConvergedClients`，不经传输层打桩）；生产代码不实现 `ClientTransport`、不新增 `*Wire`；生成类型仅在 `AppShell/Services/ConvergedAPIMapping*.swift` 转领域模型；已声明错误按 `Output` 分支处理其余 `throw output.failure`。其余路径仅引用 `ConvergedApiRoute`，严禁手写 `/v[0-9]+/` 字面量；HTTP `404`/`405` 映射 `SignInFailure.endpointMismatch`。
- **SSE 暂缓边界**：在 ADR 0011 关于 SSE 迁入生成客户端的待决项拍板前，不动 `SseStreamingOrchestrationClient` 的请求编码与帧解析；续传使用带 `resumeCursor` 与 `controllerEpoch`/`demandRevision` 的新签名请求。
- **采集与播放安全**：`OnDemandWebKitExtractor` 仅前台单实例运行并强制 `WKWebsiteDataStore.nonPersistent()`，退后台即刻销毁保常驻内存 `<= 80 MB`；剪贴板仅响应用户显式点击；文本指纹严格对齐 `computeUnitHashV2`，播放前校验文本与 `audio_sha256` 双摘要；外语离线兜底接 `iOS 18` `TranslationSession` 且 `AVSpeechSynthesizer.write` 输出汇入同一 `AVAudioEngine` 混音器。

## 5. 单元测试与 StoreKit（通用守卫见 `.agents/rules/testing-discipline.md`）
- 单元测试统一使用 Swift Testing（`import Testing`、`struct` 套件、`@Test`、`#expect`、`try #require`）；仅 `PostCommentsReaderUITests` 与性能 `measure` 保留 `XCTest`。
- 除无宿主的 `IngestKitTests` 外，每个 CN 宿主测试 target 须维护同源码的 `*Intl` 孪生 target 并加入双 scheme（两包 `PRODUCT_MODULE_NAME` 均为 `PostCommentsReader`）。
- StoreKit 购买统一用 `purchase(confirmIn:)`（SwiftLint 拦截无场景调用）；测试集中于 `StoreKitTests`（守卫 G6 唯一警告白名单 target），套件加 `.serialized` 与 `.timeLimit`。
