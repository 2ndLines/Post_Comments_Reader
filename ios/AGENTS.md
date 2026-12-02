# iOS 客户端研发与安全规约（`ios/`，Swift 6 / iOS 18.0+）

> 适用架构决策：D-B、D-F、D-I（见 [architecture-decisions.md](../.agents/rules/architecture-decisions.md)）；详设见 [docs/lld/ios.md](../docs/lld/ios.md)；契约步骤见 [zod-openapi.md](../.agents/rules/zod-openapi.md)。
> 子模块专属规约：分享扩展见 [ShareExtension/AGENTS.md](ShareExtension/AGENTS.md)，音频与 SSE 见 [App/AudioEngine/AGENTS.md](App/AudioEngine/AGENTS.md)，界面状态与 StoreKit 见 [App/Features/AGENTS.md](App/Features/AGENTS.md)。

## 1. 常用验证命令
- 工程生成与静态检查：`make generate-ios`、`make lint-ios`
- 双宿主单测与国区二进制扫描：`make test-ios`、`bash scripts/verify-ios-cn-binary.sh`
- 手动执行 `xcodebuild` 须附带 `-skipPackagePluginValidation`（用于 OpenAPI 构建插件）

## 2. 模块代码与端侧数据唯一归属

| 变更目标 | 唯一落点与依赖约束 |
| --- | --- |
| 界面与 ViewModel | `App/Features/<功能>/`（专属规范见 [App/Features/AGENTS.md](App/Features/AGENTS.md)） |
| 服务实现与装配 | `App/AppShell/Services/` 并在 `AppServiceContainer` 装配（新增服务须同步补 `--uitest` 桩） |
| 播放、混音、SSE、音频缓存 | `App/AudioEngine/`（专属规范见 [App/AudioEngine/AGENTS.md](App/AudioEngine/AGENTS.md)） |
| 领域模型、协议、加密库、指纹 | `SharedKit/`（`IngestKit`、`AudioEngine`、`Features` 仅依赖 `SharedKit`，兄弟模块不互引） |
| 网页抓取、清洗、SSRF 防护 | `IngestKit/`、`ShareExtension/Core/`（顶层构造器注入，禁用可变全局单例） |

| 端侧数据 | 唯一归属 | 关键约束 |
| --- | --- | --- |
| 第三方站点凭证 | 主 App 独占 Keychain（`AfterFirstUnlockThisDeviceOnly`） | 不写入数据库、App Groups 或日志 |
| 本地快照数据库 | `SQLCipher`（`SharedKit/`） | 文件保护设 `.completeUntilFirstUserAuthentication` 且 `isExcludedFromBackup = true` |
| 播放进度与加密音频缓存 | `AudioRenderBackend` 与 `EncryptedAudioCacheStore` | 详规见 [App/AudioEngine/AGENTS.md](App/AudioEngine/AGENTS.md) |
| 分享扩展产出 | `App Groups` 收件箱信封（`packages/contracts/src/inbox.ts`） | 由主 App 读取；扩展内不开库、不读凭证 |

## 3. 双独立安装包隔离与 Swift 6 并发底线
- **双独立安装包**：最低部署 `iOS 18.0`；`PostCommentsReaderCN`（`com.pcr.app.cn`，`MetricKit` + 备案公示，编译链接期零 `Firebase`/`Crashlytics` 符号）与 `PostCommentsReaderIntl`（`com.pcr.app`）共享源码按 target 隔离；新增 SPM 依赖须负责人确认并以 `exactVersion` 写入 `project.yml`，同步提交 `Package.resolved`。
- **Swift 6 并发与静态禁令**：跨并发域模型为不可变 `Sendable` 值类型，可变状态封闭在 `actor` 内；SwiftLint 强制阻断旧 `ObservableObject`、`!`/`try!`/`as!`/`fatalError` 与 `@unchecked Sendable`（ViewModel 与 `@Observable` 细则见 [App/Features/AGENTS.md](App/Features/AGENTS.md)）。

## 4. 生成式网络与凭证采集闭环
- **生成客户端与传输安全（[ADR 0011](../docs/adr/0011-ios-network-swift-openapi-generator.md)）**：
  - 传输：不新建 `URLSession`，复用带 `SpkiPinnedSessionDelegate`（TLS 1.3 + SPKI 锁定）的现有传输，仅 `127.0.0.1` 回环开发配置除外。
  - 调用：列入 `IOS_GENERATED_OPERATION_IDS` 的接口经 `ConvergedClientProviding` 取 `any APIProtocol` 调用；生产走官方 `URLSessionTransport`，服务测试注入 `StubConvergedClients`，不在传输层打桩。
  - 禁止：生产代码不实现 `ClientTransport`、不新增 `*Wire`。
  - 映射：生成类型只在 `AppShell/Services/ConvergedAPIMapping*.swift` 转为领域模型；已声明错误按 `Output` 分支处理，其余 `throw output.failure`。
  - 未迁入的路径只引用 `ConvergedApiRoute`，严禁手写 `/v[0-9]+/` 字面量；HTTP `404`/`405` 映射为 `SignInFailure.endpointMismatch`。
- **按需受保护抓取**：`OnDemandWebKitExtractor` 仅前台单实例运行并强制 `WKWebsiteDataStore.nonPersistent()`，退后台即刻销毁保常驻内存 `<= 80 MB`。音频完整性双断言、SSE 滑动窗口与暂缓迁移边界见 [App/AudioEngine/AGENTS.md](App/AudioEngine/AGENTS.md)。

## 5. 双宿主单元测试规约（通用守卫见 [testing-discipline.md](../.agents/rules/testing-discipline.md)）
- 单元测试统一使用 Swift Testing（`import Testing`、`struct` 套件、`@Test`、`#expect`、`try #require`）；仅 `PostCommentsReaderUITests` 与性能 `measure` 保留 `XCTest`。
- 除无宿主的 `IngestKitTests` 外，每个 CN 宿主测试 target 须维护同源码的 `*Intl` 孪生 target 并加入双 scheme（两包 `PRODUCT_MODULE_NAME` 均为 `PostCommentsReader`）；StoreKit 专项见 [App/Features/AGENTS.md](App/Features/AGENTS.md)。
