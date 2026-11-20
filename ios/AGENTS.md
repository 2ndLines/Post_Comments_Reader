# iOS 客户端编码与反直觉避坑规约（Swift 6）

## 1. 模块边界与依赖方向
* 本工程采用模块化分层 MVVM + Actor 领域服务架构，当前阶段仅实现无界面底层核心（`SharedKit`、`IngestKit`、`ShareExtension` 无状态管道核心、`App/AudioEngine`），表现层（`Features/`）待新版交互原型确认后开发。
* 兄弟模块严禁横向互相 `import`（如 `IngestKit` 与 `AudioEngine` 互不依赖），统一依赖 `SharedKit` 中的值类型实体与服务协议（`Protocols`）。
* 构造器协议注入：禁止编写可变全局单例，时钟、网络传输与存储仓库一律通过初始化方法按协议注入。

## 2. Swift 6 并发与安全硬红线（违者编译或 SwiftLint 直接报错）
* 严格并发模式已开启：跨并发域传递的模型必须为不可变 `struct` / `enum` 且遵循 `Sendable`；共享可变状态统一封装在 `actor` 内部。
* **严禁绕过并发检查**：禁止使用 `@unchecked Sendable`、`nonisolated(unsafe)`（底层 SQLite C 指针封装层除外，且须完全封闭在单一专用 `actor` 内）或旧式 `DispatchQueue` 异步回调。
* **严禁崩溃操作符**：业务源码严禁使用强制解包 `!`、`try!`、`as!` 与 `fatalError`。

## 3. 项目专属反直觉高频陷阱（必避清单）
* **禁止后台保留 WebKit 实例**：`OnDemandWebKitExtractor` 仅限主程序前台亮屏单实例运行；收到退入后台通知时必须立即销毁 `WKWebView` 并清理网页缓存，确保后台播放运行内存不超过 `M_bg_ram`。
* **禁止选错文件保护级别导致锁屏断流**：本地加密数据库与音频缓存目录的文件保护属性必须设为 `.completeUntilFirstUserAuthentication`（禁止设为 `.complete`，否则锁屏盲听切章时系统收回密钥会导致解码中断），且缓存目录必须设置 `isExcludedFromBackup = true` 排除 iCloud 备份。
* **禁止跳过双重哈希硬断言**：播放引擎解码任何语句前，必须先比对服务端回传的 `text_sha256` 与本地单元指纹逐字节一致，并在下载音频分片后校验 `audio_sha256` 通过后方可送入解码器；任一失配必须立即阻断会话并记录完整性安全计数。
* **第三方平台登录凭证零出库**：站点登录 Cookie 仅允许存入主程序独占 Keychain 访问组（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`），严禁写入 SQLite、`UserDefaults` 或 `App Groups` 共享目录。
* **禁止后台轮询剪贴板**：外链粘贴仅允许响应用户显式点击授权控件，严禁在应用激活时静默读取 `UIPasteboard`。
