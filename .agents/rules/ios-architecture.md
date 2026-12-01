---
trigger: glob
globs: ios/App/**, ios/SharedKit/**, ios/IngestKit/**, ios/ShareExtension/**, ios/ConvergedAPI/**, ios/Tests/**, ios/project.yml
paths:
  - "ios/App/**"
  - "ios/SharedKit/**"
  - "ios/IngestKit/**"
  - "ios/ShareExtension/**"
  - "ios/ConvergedAPI/**"
  - "ios/Tests/**"
  - "ios/project.yml"
description: >-
  Where new iOS code belongs, which component owns which on-device data, and
  the architecture decisions that apply to the iOS client.
---

# iOS 架构约束（`ios/`）

适用决定：D-B（SSE）、D-F（`/v3` 路由）、D-I（生成客户端），索引见 [architecture-decisions.md](architecture-decisions.md)。并发、安全、凭证、测试细则见 `ios/AGENTS.md` 与 `ios/ShareExtension/AGENTS.md`，本文不重复；接口改动的步骤见 [zod-openapi.md](zod-openapi.md)。

## 新代码放哪

| 要写的东西 | 位置 |
| --- | --- |
| 界面与界面状态 | `App/Features/<功能>/`：View 只持有 ViewModel |
| 功能需要的服务 | 在 Features 层声明小协议（如 `PostPlaybackStarting`、`QuotaReserving`），实现放 `App/AppShell/Services/`，在 `AppServiceContainer` 中装配 |
| 调用服务端接口 | 生成客户端（`ConvergedAPI`）+ `AppShell/Services`；生成类型只在 `ConvergedAPIMapping*.swift` 转成领域模型 |
| 播放、混音、SSE、音频缓存 | `App/AudioEngine/`（`PlaybackEngine` actor） |
| 领域模型、协议、加密存储、`CanonicalSpecV2` | `SharedKit/` |
| 网页抓取、清洗、SSRF 防护 | `IngestKit/`、`ShareExtension/Core/` |

新增服务时，同时在 `AppServiceContainer` 的 `--uitest` 桩装配中提供确定性替身，否则 UI 测试拿不到它。

## 端侧数据归谁

| 数据 | 唯一归属 | 不要做 |
| --- | --- | --- |
| 第三方站点凭证 | 主 App 独占 Keychain | 不写入数据库、App Groups、日志 |
| 播放位置 | `AudioRenderBackend` 报告的渲染位置 | 不在引擎、ViewModel 或界面里另起计时器推算进度 |
| 本机离线朗读 | 走 `PlaybackEngine`（`LocalReadingCoordinator`）同一条播放管线 | 不另建并行播放器或兜底协调器 |
| 音频缓存 | `EncryptedAudioCacheStore`（加密、100 MB 上限、LRU） | 不另存明文音频 |
| 分享扩展的产出 | 收件箱信封（格式见 `packages/contracts/src/inbox.ts`），由主 App 读取 | 扩展内不开数据库、不读凭证 |

## 网络

- 不新建 `URLSession`。复用 `StreamingHttpTransport` / `AudioDataTransport` 的现有实现：生产实现都用 `SpkiPinnedSessionDelegate`（SPKI 锁定、TLS 1.3），不带锁定的只有 `BffRuntimeConfig.swift` 中仅限 `127.0.0.1` 本地开发的回环传输。签名、鉴权、区域头、错误统一由生成客户端的中间件处理。
- 生成客户端按官方用法集成（[ADR 0011](../../docs/adr/0011-ios-network-swift-openapi-generator.md)）：客户端一律经 `makeConvergedAPIClient` / `makeSignedConvergedAPIClient` 构造，跑在传输实现的 `generatedClientTransport` 上（生产为官方 `URLSessionTransport` 包住锁定的 `URLSession`）。生产代码不写 `ClientTransport` 实现；目标（ADR 0011，迁移中）：服务依赖注入的 `any APIProtocol`，测试注入替身；`fetch` 层打桩（`Tests/TestSupport/FetchDataClientTransport.swift`）只留给中间件与传输层自身的测试。已声明的错误状态按 `Output` 处理：`switch` 自己关心的分支，其余 `throw output.failure`；不要再用 `guard case .ok … else { throw 某个领域错误 }` 吞掉状态码。二进制响应用 `ConvergedBinaryBody.data(_:upTo:)` 读取；音频切片按事件里的 `stream_url` 直接下载，不走生成客户端。SSE 迁入生成客户端尚未实施。
- 流式编排是 SSE（`SseStreamingOrchestrationClient`），续传是带 `resumeCursor` 与 `controllerEpoch` / `demandRevision` 的新签名请求；不引入 WebSocket 或流内上行消息。
- 路径只来自生成的 `ConvergedApiRoute` 或生成客户端；不写 `/v3/...` 字面量（红线扫描拦截）。

## 依赖与两个安装包

- 新增 SPM 包须负责人先确认，用 `exactVersion` 锁定，写入 `project.yml`；改依赖后提交 `ios/PostCommentsReader.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`（`.xcodeproj` 中唯一入库的文件）。
- CN 包不得带 Firebase 或任何海外遥测符号；引入依赖后运行 `scripts/verify-ios-cn-binary.sh`。只给 Intl 包用的代码按现有方式按 target 隔离。

## 尚未实现

- ADR 0011 目标一列中尚未实施的：`APIProtocol` 注入、SSE 迁入生成客户端。它有待负责人决定的事项（请求体 null 编码、`video_chapter_directive`、宽松解码、重连触发条件，见 ADR 0011），决定前不要动 `SseStreamingOrchestrationClient` 的请求编码与帧解析。
