# worker_ios-ui TODO

环境快照（2026-11-23）：Xcode 模拟器 iPhone 18 Pro；工单来源 `.scratch/ios-native-ui/issues/`（本地、未入库）。

## 票 01 共享协议与工程配置
- [x] 展示层协议与 FeaturesTests — `ios/SharedKit/Protocols/*.swift`、`ios/Tests/SharedKitTests/PresentationProtocolsTests.swift`；提交 4410131

## 票 02 外壳、设计常量与登录门禁
- [x] 十一档文字、五档圆角、明暗语义色、按钮/标题栏/弹层头 — `ios/App/AppShell/Design/*.swift`、`Assets.xcassets/DS/`；`DesignTokensTests`
- [x] 登录流程：介绍、欢迎、邮箱验证码、Apple — `ios/App/Features/SignIn/*.swift`、`ios/App/AppShell/AppRootModel.swift`；`SignInViewModelTests`（假时钟 120 秒、验证码错误/过期/网络、Apple 成功/取消/失败）
- [x] 明暗模式截图人工核对（模拟器 iPhone 18 Pro）；swiftlint、swift-format --strict 均无告警

## 票 03 首页推荐与收藏、帖子卡片与更多菜单
- [x] 推荐首项样帖、样帖不触发配额预留 — `ios/App/Features/Home/HomeViewModel.swift`；`HomeViewModelTests.testRecommendedStartsWithSampleAndSamplePlaybackSkipsQuota`
- [x] 更多菜单随位置不同、删除二次确认 — `HomeServices.swift`、`HomeView.swift`；`testMenuDiffersByTabAndOnlyFavoritesDelete`、`testDeleteNeedsConfirmationAndCancelKeepsPost`
- [x] 文案无平台虚荣词 — `HomeCopy.swift`；`testCopyHasNoPlatformVanityWording`
- [x] 正文折叠仅影响显示、空与加载状态 — `PostCardView.swift`；`testQueueActionsAndExpandOnlyChangesDisplay`、`testEmptyAndLoadingStates`
- [ ] 已知缺口：短正文也显示“展开”；图片/视频为占位块（真实媒体加载留后续票）

## 票 04 添加链接、扫码与分享意图跨登录
- [x] 粘贴仅在点按钮时读剪贴板 — `ios/App/Features/AddLink/AddLinkViewModel.swift`；`AddLinkViewModelTests.testClipboardReadOnlyAfterPasteButton`
- [x] 非法/拒绝/失败/成功/待站点登录各有可见状态，提示不含链接 — `AddLinkView.swift`、`AddLinkCopy.swift`；`testInvalidLinkNeverReachesCapture`、`testRejectionAndFailureAndReadyPaths`、`testSiteLoginStatusIsVisibleNotSilent`、`testMessagesNeverContainTheLink`
- [x] 分享意图登录前不入队、登录后才处理、放弃即丢弃、过期丢弃 — `ShareIntentCoordinator.swift`；`ShareIntentCoordinatorTests`（4 条）
- [x] 扫码仅识别二维码，不做文字识别 — `QRScannerView.swift`（DataScanner，仅 barcode），`project.yml` 增加相机用途说明
- [ ] 未做：扫码页真机验证（模拟器无相机）；分享扩展到主 App 的真实收件箱对接；捕获服务仍为桩

## 票 05 正在播放页与播放列表
- [x] 每个按钮对应一次核心调用 — `ios/App/Features/NowPlaying/NowPlayingViewModel.swift`；`NowPlayingViewModelTests.testEachButtonCallsCoreOnce`
- [x] 六种播放状态映射、完整性中止停播并提示、配额中途用尽显示离线接管 — `NowPlayingDisplay.swift`；`testSixStatesMapToScreens`、`testIntegrityHaltStopsPlayingAndDisablesControls`、`testMidPostQuotaExhaustionShowsOfflineHandover`
- [x] 播放列表排序与移除；半屏/全屏/下拉收起用系统 detents — `PlaylistView.swift`、`PlaylistViewModel.swift`；`PlaylistViewModelTests.testQueueOrderingAndRemoval`
- [x] 锁屏信息内容断言（核心层过滤函数）— `testLockScreenMetadataHidesTitleWhenPrivate`；播报偏好仅开关 — `testPreferenceChangeRestartsCurrentPostWithClosedValues`
- [ ] 缺口：核心 `PlaybackControlling` 无 resume/倍速，暂以界面层 `PlaybackResuming` 对接 PlaybackEngine（需 contract-request 才能入共享协议）；章节/进度条、播报模式与密度选择未做；播放控制目前接桩

## 票 06 设置与站点登录
- [x] 设置项不含已删除项 — `ios/App/Features/Settings/SettingsCopy.swift`；`SettingsViewModelTests.testSectionSetHasNoRemovedItems`
- [x] 站点凭证只经钥匙串协议、静态扫描无 UserDefaults/SQLite/共享容器 — `KeychainSiteSessionManager.swift`；`testSiteSessionSourceUsesOnlyKeychainProtocol`
- [x] 退出某站点只清该站点、不影响账号 — `testSiteSignOutClearsOnlyThatSiteAndKeepsAccount`
- [x] 注销账号二次确认后才调用清除接口 — `SettingsViewModel.swift`；`testEraseNeedsConfirmation`
- [x] 无站点时空状态 — `SiteLoginsView`（`SettingsView.swift`）；`testEmptySiteListWhenNoneSignedIn`
- [ ] 缺口：除账号与站点登录外的分区页仅显示“即将提供”；站点登录的写入入口（应用内浏览器登录）属票 12

## 票 07 搜索与通知全局弹层
- [x] 搜索与通知为首页之上的 sheet，不替换首页（首页视图保持存活，标签与滚动位置不变）— `ios/App/Features/Search/SearchSheets.swift`、`ios/App/AppShell/AppRootModel.swift`
- [x] 搜索结果复用首页卡片，卡片模型无计数/排名字段 — `SearchViewModelTests.testResultsAreOrdinaryCardsWithNoCounters`
- [x] 空结果、未输入、无通知三种空状态 — `testIdleResultsAndEmptyStates`、`testNoticesEmptyThenListedAndMarkedRead`
- [ ] 缺口：首页滚动位置未做界面级自动化验证（留给票 10 的 simctl 回归）；搜索与通知接桩数据

## 票 08 订阅页与配额拦截层
- [x] 拦截触发范围与例外（样帖、仅入队、已缓存、配额大于零）— `ios/App/Features/Quota/QuotaGate.swift`；`QuotaGateDeciderTests.testGateAppearsOnlyForNewNonSampleLaunchesWithZeroQuota`、`testExceptionsNeverGate`
- [x] 升级/本机朗读/取消三项（PRD 11.3，票面写两项，以 PRD 为准）；本机朗读不扣配额；升级失败回到拦截层 — `QuotaGateSheet.swift`、`HomeViewModel.swift`；`QuotaGateHomeTests`
- [x] 无语言包时本机朗读置灰并说明 — `testForeignPostWithoutPackDisablesLocalReading`
- [x] 订阅页价格与额度全部标“待确认”、界面标注占位，文案无数值 — `SubscriptionView`；`testCopyMarksPlaceholderAndHasNoNumbers`
- [ ] 缺口：外语帖在队列连播时的“跳过或顺延”未做（只在拦截层里置灰）；配额状态与升级为占位服务；订阅页载体待确认

## 票 09 分享扩展浮层
- [x] 静态扫描：扩展目录无 WebKit/Vision/SQLite，浮层目录无钥匙串与数据库 — `ios/Tests/FeaturesTests/ShareOverlayTests.swift::testExtensionSourcesStaticScan`
- [x] 内存测量：渲染四种状态的内存增量低于 15 MB — `testOverlayRenderingStaysWithinMemoryBudget`（测试进程内测量，非扩展真机峰值）
- [x] 已登录/未登录分支：未登录不抓取不入队、引导登录 — `ios/ShareExtension/UI/ShareOverlayModel.swift`；`testSignedOutDoesNotProcessLinkAndGuidesToSignIn`、`testSignedInProcessesAndMapsOutcomes`
- [x] 浮层只用封闭状态文案 — `ShareOverlayState`；`testCopyIsClosedAndFreeOfLinkText`
- [ ] 缺口：扩展入口 `ShareExtensionEntrypoint.swift` 不在 ios-ui 白名单，未接入浮层与登录标记，需 `@coordinator` 另派或授权；真实 15 MB 峰值需在扩展进程内实测；登录标记依赖 App Group（本机无签名时为空操作）；`project.yml` 增加了 `ShareExtension/UI` 到主 App 源（`project.yml` 不在白名单，需 Coordinator 确认）

## 票 12 应用内浏览器与站点登录
- [x] 同一时刻只有一个网页实例；关闭销毁 — `ios/App/Features/Browser/InAppBrowserModel.swift`；`InAppBrowserModelTests.testOnlyOneEngineAliveAtATime`
- [x] 退后台销毁并清数据，只调一次，回前台不重建 — `testBackgroundDestroysOnceAndForegroundDoesNotRebuild`（`AppRootView` 监听 scenePhase）
- [x] 站点登录只存该站点凭证到钥匙串协议、出现在站点列表、之后触发续抓回调；非登录目标不存 — `testSiteLoginStoresOnlyThatSiteInKeychainAndClosesBrowser`、`testNonLoginTargetsNeverStoreCookies`、`testNoCookiesMeansNothingStoredAndMessageShown`
- [x] 页面加载失败有明确提示；文案不含外链与 Cookie — `testLoadFailureIsVisible`、`testMessagesNeverEchoCookiesOrLinks`
- [x] 真实引擎使用非持久化 WKWebView（`WKBrowserEngine.swift`），退出即清站点数据
- [ ] 缺口：查看原文用 `https://<来源域名>/` 兜底，卡片模型无原文链接（需 contract-request 补字段）；帮助文档入口与帮助页地址未接；站点登录过期按设置开关通知未做（设置页无该开关协议）；站点登录入口由票 13 的待站点登录流程触发；真实 WKWebView 未在模拟器里做登录实测

## 票 13 需站点登录的帖子续抓与前台预取
- [x] 待站点登录→引导登录（每站点只询问一次）→登录后自动续抓并入队，用户无需重新添加 — `ios/App/Features/AddLink/SiteGatedCaptureCoordinator.swift`；`SiteGatedCaptureTests.testLoginAsksOncePerSiteThenResumesAndQueuesWithoutReAdding`
- [x] 放弃登录：不入队、不产生半成品，可再次询问 — `testAbandonedLoginQueuesNothingAndCanAskAgain`、`testBrowserClosedWithoutLoginReportsAbandon`
- [x] 前台/后台信号只经 `PostCapturing` 协议发出 — `testForegroundAndBackgroundSignalsReachCapture`；界面层不 import 采集模块 — `testFeaturesDoNotImportIngestKit`
- [x] 预取参数独立成 `PrefetchParameters`（不写死常量）
- [ ] 缺口：预取与评论上限的参数目前没有协议通道传给采集模块（协议无此入口，需 contract-request）；抓取失败/站点登录失效在添加页已有状态，通知开关未做；退后台“销毁网页引擎并清缓存”由浏览器弹层完成，前台抓取引擎属采集模块

## 票 14 后台采集（界面层部分）
- [x] 仅在音频播放时向采集模块发“后台音频播放中”信号，且只在变化时发送 — `SiteGatedCaptureCoordinator.observePlayback`；`BackgroundCaptureSignalTests.testPlaybackStateIsForwardedOnlyOnChange`
- [x] 退后台时界面层路径不创建网页引擎（假工厂零创建）— `testNoWebEngineIsCreatedByBackgroundSignals`；界面层不引用采集模块 — `testFeaturesDoNotImportIngestKit`
- [x] 不注册任何系统后台任务（界面层无 BGTaskScheduler 引用）
- [ ] 不属于 ios-ui 白名单、未做：后台原生网络栈采集本体、“待前台采集”判定与回前台自动续抓、链接校验/重定向/体积上限、后台内存测量——均在采集模块（`ios/IngestKit`），需另派 Worker；界面层只显示 `awaitingForegroundCapture` 状态（添加页）

## 返工：逐屏对照冻结原型（用户反馈界面与原型不符）
- [x] 首页、卡片、更多面板、迷你条、播放器 — 提交 388ee46；`RootRoutingTests`
- [x] 添加帖子 / 确认添加弹层 — `ios/App/Features/AddLink/AddLinkView.swift`；与原型截图并排核对
- [x] 设置整页（账号卡片、分组行、子页：账号/播报设置/App 通知/外观/存储空间/隐私与安全含站点登录/帮助中心/关于）— `ios/App/Features/Settings/*`；`SettingsViewModelTests`（站点登录在「隐私与安全」内，不再作为独立入口）
- [x] 搜索（分组结果、空态）、通知（新通知/更早、红点、相对时间）— `ios/App/Features/Search/*`；`SearchViewModelTests`
- [x] 播放列表（72pt 行、当前项高亮）、配额拦截层（警示图标、升级/本机朗读/取消）— `ios/App/Features/NowPlaying/PlaylistView.swift`、`Quota/QuotaGateSheet.swift`；`QuotaGateHomeTests`
- [x] 第二轮对照：搜索结果、播放列表（叠在播放器上）、配额拦截层、应用内浏览器头部（关闭键+锁形主机胶囊）、分享浮层三种状态（渲染图）；操作面板顺序改为原型的「加入播放列表/接下来播放/查看原文/立即播放」；桩数据换成原型样例帖
- [ ] 未对照/未做：设置子页的「帮助中心/关于」文档链接未接；播放列表原型无上移/移除按钮，已按原型去掉入口（视图模型能力保留）
- [x] 登录流程：介绍页插画（分享/多声音/翻译三页）、「跳过」文字按钮、欢迎页光晕图标与页脚文案、验证码获取小胶囊 — `ios/App/Features/SignIn/IntroArt.swift`、`WelcomeView.swift`、`DSButtonStyle.swift`(DSPillStyle)；欢迎页与介绍页第一页已与原型并排核对，第二、三页按原型源码实现未逐屏截图
- [x] 第三轮：播放器正文块与每条评论整块可点（点击从该句起播并高亮、自动滚动）、图片评论块、正文超五行渐隐+展开全文、「查看原帖」— `ios/App/Features/NowPlaying/TranscriptBlocks.swift`；`NowPlayingViewModelTests.testTappingABlockSeeksToItAndResumesWhenPaused` 等 5 条
- [x] 设置子页逐页对照：播报设置（16 种语言、倍速 1.0/1.25/1.5/2.0、连续播放默认关）、App 通知（绿色开关）、外观（默认浅色）、存储空间（38/100、126/400，细进度条）、隐私与安全（无站点时只显示锁屏）、订阅管理整页（标语、示例评论、对比表、升级按钮、底部链接）；订阅表数值为原型示意，非确认定价
- [x] 账号页、帮助中心、关于已逐页截图对照原型；订阅表最后一行高亮改为直边矩形（SubscriptionView.cell）。证据：模拟器截图比对；FeaturesTests 80 例 0 失败；swiftlint(ios/App) 0 error；swift-format --strict 0 条

- [x] 引导页第 2、3 页逐页截图对照原型；说话指示改为原型的橙色四柱动画（DSSpeakingWave，用于引导页/播放器/播放列表）。证据：模拟器截图；FeaturesTests 80 例 0 失败；swiftlint 0 error；swift-format 0 条。第 3 页翻译图标仍用 character.bubble（原型 Languages 图标的 SF Symbol `translate` 需 iOS 17）

- [x] 首页与推荐列表对照原型：版式/字号/按钮/角标一致；补样帖角标白边；修复切到「收藏」时迷你播放器标题丢失（HomeViewModel 缓存已见卡片）。证据：`xcodebuild test -only-testing:FeaturesTests`（81 例，含 testMiniPlayerTitleSurvivesSwitchingTabs）、swiftlint/swift-format strict。差异留待契约：缩略图真实图片与 +N/视频时长、「需要登录」标记（PostCardModel 无对应字段）。

## 第四轮：交互细化、液态玻璃与多语言
- [x] 全屏播放器：上下篇切帖、上下段切评论、翻译显示原文、倍速真实生效、收藏写入收藏页、沉浸式滚动（顶栏随滚动收起）、查看原帖不关播放器 — `ios/App/Features/NowPlaying/*`、`Home/HomeViewModel.swift`；`NowPlayingViewModelTests`、`HomeViewModelTests.testPlayingPostIsAddedToPlaylist`；模拟器逐项核对
- [x] 迷你播放器与控制面板通栏贴边、液态玻璃（iOS 26 `glassEffect`，更早版本退回磨砂）、列表边缘渐隐模糊 — `AppShell/Design/DSGlass.swift`、`DSEdgeFade.swift`
- [x] 播放列表列表项改独立卡片；播放选项与编导偏好面板按原型重做
- [x] 账号：退出登录/注销账号弹窗与胶囊按钮，注销确认真正生效，登出后关闭设置页；存储空间清除缓存/本机数据；外观切回「跟随系统」生效（`AppearanceOverride`）；邮箱格式用通用正则校验（`SignInViewModelTests.testEmailValidationRejectsMalformedAddresses`）
- [x] 性能：播放位置独立成 `PlaybackClock`，刷新去重，根模型只转发当前帖变化，卡片 `Equatable`；搜索改 `.task(id:)` 防抖
- [x] 一类一文件：Features/AppShell 下已无多类型文件
- [x] 多语言：简体中文 + 英文，跟随系统语言，其余语言回落英文 — `AppShell/Localizable.xcstrings`、`ShareExtension/Localizable.xcstrings`、`project.yml`（developmentLanguage=en；用户已确认改动）。英文翻译为开发者撰写，待产品复核
- 证据：`xcodebuild test`（FeaturesTests 83 例 0 失败）；swiftlint --strict、swift-format --strict 0 条；模拟器中英文截图
- [x] 新增语言：繁体中文、日语、韩语、德语、法语、西班牙语（共 8 种，跟随系统语言，其余回落英文）— `ios/App/AppShell/Localizable.xcstrings`、`ios/ShareExtension/Localizable.xcstrings`、`ios/App/AppShell/InfoPlist.xcstrings`；复数键按语种分档（ja/ko/zh-Hant 仅 other，de/fr/es 含 one）— 证据：构建产物含 8 个 lproj；模拟器 `-AppleLanguages (de)/(fr)/(zh-Hant)` 首页与设置页无截断

## 第五轮：共享协议补齐与全链路真实服务对接（方向 A）
- [x] 共享协议扩展：`PlaybackControlling` 补齐 `resumePlayback`/`setPlaybackRate`/`seek`/`transcriptEntries`/`startOfflineReading`、`PostCardModel` 补齐原文链接/缩略图/媒体数/预计时长/需登录标记、`PostCapturing` 补齐预取参数与收件箱导入 — `ios/SharedKit/Protocols/ServiceProtocols.swift`、`LibraryProtocols.swift`、`CaptureProtocols.swift`
- [x] `IngestKit` 后台原生网络栈采集与真实 `PostCaptureService`：后台音频播放期间仅走 `BoundedHTTPClient` 零 WebKit 创建，未播音或需站点登录标 `.awaitingForegroundCapture` 回前台自动续抓，支持收件箱加密信封消费 — `ios/IngestKit/PostCaptureService.swift`、`PostCaptureService+Execution.swift`、`PostCaptureRecord.swift`；`PostCaptureServiceTests`（5 例全过）
- [x] `ShareExtensionEntrypoint` 接入 `ShareOverlayView` 与 App Groups 登录态/收件箱闭环，主 App 注册 `pcr://` 深链与 `InboxKeyBootstrap` ECDH 公钥导出 — `ios/ShareExtension/ShareExtensionEntrypoint.swift`、`ios/App/AppShell/Services/InboxKeyBootstrap.swift`、`ios/project.yml`
- [x] 真实 `backend-bff` 客户端与主应用组合根：`BffAccountAuthenticator`（Keychain 会话与 HMAC 注销擦除）、`BffPostLibrary`（推荐流 + 规范化全文 SHA-256 校验）、`PersistentPlaybackQueue`、`BffQuotaGateService`、`AppNoticeStore`、`PlaybackEngine` 真实转录与动态 HMAC 密钥 — `ios/App/AppShell/Services/*`、`AppRootModel.swift`、`AppRootView.swift`、`PostCommentsReaderApp.swift`；`PlaybackEngineIntegrationTests` + `BffLiveServicesIntegrationTests`
- 证据：`make check-contracts && make lint-redlines && IOS_SIM_NAME="iPhone 18 Pro" make test-ios` 全绿（SwiftLint Strict、swift-format Strict、XcodeGen、Simulator 全套 4 个测试包共 143 例 0 失败）
- [x] App 语言设置页：跟随系统 + 8 种语言（各以本语种命名），选择写入 `AppleLanguages`，重开 App 生效并给出提示 — `ios/App/Features/Settings/AppLanguage.swift`、`AppLanguagePage.swift`、`SettingsSection/Pages/View.swift`、`SettingsPreferences.swift`；`SettingsTests`（分区数 10）— 证据：模拟器选 한국어 后重启即为韩语
- [x] App 语言即时切换：文案经 `String(appLocalized:)` 按所选语言包查找（`ios/App/AppShell/Localization/`），静态文案改为计算属性，根视图随语言重建并注入 locale，不再需要重开 App — `AppRootView.swift`、各 `*Copy.swift` — 证据：模拟器选 Deutsch 后设置页立即变德语
- [x] FeaturesTests 迁移到 Swift Testing（10 个文件，63 例，`@Test`/`#expect`/`#require`，InAppBrowser 套件 `.serialized`）；QuotaGateTests、SignInViewModelTests、BffLiveServicesIntegrationTests 已被他人暂存，未动，仍为 XCTest — 证据：干净副本 `xcodebuild test -only-testing:FeaturesTests` 63 例全过
- [x] QuotaGateTests、SignInViewModelTests 迁移到 Swift Testing，FeaturesTests 已无 XCTest（BffLiveServicesIntegrationTests 原本即为 Swift Testing）— 证据：`xcodebuild test -only-testing:FeaturesTests` 87 例全过
