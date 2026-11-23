# worker_ios-ui TODO

环境快照（2026-11-23）：Xcode 模拟器 iPhone 18 Pro；工单来源 `.scratch/ios-native-ui/issues/`（本地、未入库）。

## 票 01 共享协议与工程配置
- [x] 展示层协议与 FeaturesTests — `ios/SharedKit/Protocols/*.swift`、`ios/Tests/SharedKitTests/PresentationProtocolsTests.swift`；提交 4410131

## 票 02 外壳、设计常量与登录门禁
- [x] 十一档文字、五档圆角、明暗语义色、按钮/标题栏/弹层头 — `ios/App/AppShell/Design/*.swift`、`Assets.xcassets/DS/`；`DesignTokensTests`
- [x] 登录流程：介绍、欢迎、邮箱验证码、Apple — `ios/App/Features/SignIn/*.swift`、`ios/App/AppShell/AppRootModel.swift`；`SignInViewModelTests`（假时钟 120 秒、验证码错误/过期/网络、Apple 成功/取消/失败）
- [x] 明暗模式截图人工核对（模拟器 iPhone 18 Pro）；swiftlint、swift-format --strict 均无告警
