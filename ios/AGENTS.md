# iOS 客户端编码与安全规约（Swift 6 / iOS 18.0+）

> 代码归属、端侧数据归属与适用的架构决定见 `.agents/rules/ios-architecture.md`（决策索引：`.agents/rules/architecture-decisions.md`）。

## 1. 部署基线、双独立安装包与模块单向依赖
* **系统基线与双 Bundle ID 物理隔离**：最低部署目标统一为 `iOS 18.0`；工程按区域拆分为两个共享源码但编译期物理隔离的独立安装包：`PostCommentsReaderCN`（`com.pcr.app.cn`，固定 `CN-Region` 域名、启用系统原生 `MetricKit`、内置模型与算法备案公示页，**编译链接期严禁残留任何 `Firebase` / `Crashlytics` 符号**）与 `PostCommentsReaderIntl`（`com.pcr.app`，固定 `Global-Region` 域名）。
* **单向模块依赖**：`ShareExtension` ──▶ `SharedKit`；`IngestKit`、`App/AudioEngine`、`App/Features` 各自仅依赖 `SharedKit`（兄弟模块严禁横向互相 `import`），顶层由 `App/AppShell` 统一通过构造器协议注入装配（禁止可变全局单例，时钟、网络与存储均经协议注入以便确定性单测）。

## 2. Swift 6 并发与崩溃零容忍红线
* 跨并发域模型必须为不可变 `struct` / `enum` 并遵循 `Sendable`，共享可变状态封闭在 `actor` 内；严禁使用 `@unchecked Sendable`、`nonisolated(unsafe)`（底层 SQLite C 指针专用封装 `actor` 除外）或旧式 `DispatchQueue` 回调。
* 业务源码严禁使用强制解包 `!`、`try!`、`as!`、`fatalError` 或 `swiftlint:disable`。

* **界面状态一律 `@Observable`（SwiftLint `no_legacy_observable_object` 阻断回退）**：ViewModel 与协调模型声明为 `@MainActor @Observable final class`，严禁 `ObservableObject`、`@Published`、`@ObservedObject`、`@StateObject`、`@EnvironmentObject` 与 `objectWillChange`。视图持有方式：自己创建并拥有的模型用 `@State private var`；外部传入的模型用普通 `let`/`var`，需要 `$model.x` 双向绑定时才用 `@Bindable`。不参与界面刷新的存储属性（`Task` 句柄、观察循环、缓存）标 `@ObservationIgnored`（`deinit` 中访问的属性必须如此）。被观察属性的类型尽量遵循 `Equatable`，让重复赋值不触发刷新。
* **视图之外观察模型变化**：不再使用 `$property.sink`；使用 `App/AppShell/ObservationLoop.swift`（基于 `withObservationTracking` 的重注册循环，按 `Equatable` 去重，iOS 26 的 `Observations` 可用前的替代）。嵌套模型的属性变化由视图读取时自动追踪，严禁再向根模型手动转发变化。

## 3. 凭证闭环、完整性核验与流控必避陷阱
* **内存态网页容器与独占钥匙串**：`OnDemandWebKitExtractor` 仅限主程序前台单实例运行，必须强制使用 `WKWebsiteDataStore.nonPersistent()`；登录完成后提取 Cookie 存入主程序独占 Keychain（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`），退入后台立即销毁 `WKWebView` 与内存态存储，确保沙盒 `Library/WebKit` 与 `Cookies` 零持久化凭证残留且后台常驻内存 `<= 80 MB`。
* **锁屏保护级别与排除备份**：本地加密库与音频缓存文件保护属性必须设为 `.completeUntilFirstUserAuthentication`（禁止设为 `.complete` 导致锁屏切章断流），并设置 `isExcludedFromBackup = true`。
* **长度前缀指纹与双重摘要硬断言**：文本清洗与单元指纹计算严格遵循 `packages/canonical-spec/SPEC.md` 的 `computeUnitHashV2`（`uint32_be` 字节长度前缀 `SHA-256`，与黄金测试向量 `100%` 逐字节对齐）；解码播放前必须校验文本摘要与音频分片 `audio_sha256`，失配立即阻断会话。
* **滑动窗口续拉、暂停断流与离线混音**：本地待播缓冲跌至低水位阈值时携带 `resumeCursor` 与 `controllerEpoch / demandRevision` 自动续拉下一窗口，暂停超过阈值主动断开流连接；外语离线兜底接入 `iOS 18` 原生 `TranslationSession`，本机 `AVSpeechSynthesizer.write` 输出 PCM 须汇入同一 `AVAudioEngine` 混音器对齐响度。
* **剪贴板显式授权**：外链读取仅允许响应用户显式点击控件，严禁应用激活时静默读取 `UIPasteboard`。
* **生成式客户端（D-I）**：已列入 `packages/contracts/src/ios-openapi.ts` 的 `IOS_GENERATED_OPERATION_IDS` 的接口只能经生成的 `APIProtocol` 调用：服务依赖注入的 `ConvergedClientProviding`（生产为 `GeneratedConvergedClientProvider`，测试为 `StubConvergedClients`），严禁为它们手写 `*Wire` 或请求代码（`scripts/lint-redlines.mjs` 的 `IOS_GENERATED_ROUTE` 检查阻断经 `ConvergedApiRoute` 手写调用这些接口）；契约声明的错误状态按生成的 `Output` 分支处理，其余 `throw output.failure`，未声明状态由 `HTTPErrorMiddleware` 抛出，调用方用 `ConvergedCallFailure(_:)` 分类后沿用各服务原有的错误映射；生成类型只在 `AppShell/Services/ConvergedAPIMapping.swift` 映射为领域模型，不得进入 `SharedKit` 或 `AudioEngine`。命令行 `xcodebuild` 须带 `-skipPackagePluginValidation`（负责人已同意，用于构建插件）。
* **生成式路由常量与 v3 契约对齐**：其余端云 HTTP/SSE 路径必须严格引用契约生成的 `ConvergedApiRoute`（`ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift`），严禁在源码或测试中手写 `/v[0-9]+/` 路径字面量；导播偏好线端键名统一为 `playback_style`，额度判断与展示统一以整数毫点（`remaining_mc` / `granted_mc`）为准；HTTP `404`/`405` 统一映射为 `SignInFailure.endpointMismatch`。

## 4. 单元测试规范（Swift Testing）
* **测试目标与双宿主**：单元测试 target 为 `SharedKitTests`、`IngestKitTests`（无宿主）、`AudioEngineTests`、`FeaturesTests`、`StoreKitTests`；除 `IngestKitTests` 外，每个以 CN App 为宿主的 target 都有同源码、以 Intl App 为宿主的 `*Intl` 孪生 target，并分别加入两个 scheme（守卫 G5）。两个 App 的 `PRODUCT_MODULE_NAME` 均为 `PostCommentsReader`，因此测试统一 `@testable import PostCommentsReader`。
* **框架**：单元测试一律使用 `import Testing`（值类型 `struct` 套件、`@Test`、`#expect`、`try #require`、`#expect(throws:)`、`@Test(arguments:)`），严禁新增 `XCTestCase` 或 `XCTAssert*`；仅 `PostCommentsReaderUITests`（`XCUIApplication`）及 `measure` 性能基准保留 `XCTest`。替身测试命名见根 `AGENTS.md` §6。
* **StoreKit**：购买必须使用 `purchase(confirmIn:)`（或 SwiftUI `PurchaseAction`），SwiftLint 规则 `no_sceneless_storekit_purchase` 禁止无场景的 `purchase()`；StoreKit 测试放在独立的 `StoreKitTests`（StoreKitTest 系统头文件使用了已废弃 API，该 target 是“警告即错误”的唯一白名单例外，守卫 G6），套件必须 `.serialized` 且设置 `.timeLimit`（G9）。尚不能稳定自动化的购买路径见 `docs/testing/manual-checklist.md`。
