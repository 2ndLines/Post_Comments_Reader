# 0002 界面回归由 verifier 用 simctl 脚本驱动，不用 XCUITest

* 状态：已采纳（2026-11-23）
* 背景：`verifier` 只能写 `eval/`，`ios/Tests/UITests/` 归 `ios-ui`。编写者与验证者共写同一测试目录，会破坏「编写与验证物理分离」。
* 决定：界面端到端核验放在 `eval/` 下，用 `xcrun simctl` 启动、深链与截图驱动，`ios-ui` 只写单元与视图模型测试（`FeaturesTests`）。
* 备选：由 `ios-ui` 编写 XCUITest（更原生，但编写者自测自验）；给 `verifier` 开 `ios/Tests/UITests/` 写权限（扩大白名单，需改 manifest）。
* 后果：`simctl` 不能点击元素，交互核验深度低于 XCUITest；需要点击的路径靠深链与应用内可观察状态补足，复杂交互记入 WBS-C3 人工清单。若日后覆盖不足，可重议。
