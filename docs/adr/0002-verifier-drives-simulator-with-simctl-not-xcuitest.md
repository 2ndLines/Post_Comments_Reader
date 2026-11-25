# 0002 界面回归策略：由 simctl 演进为引入 XCUITest 覆盖真实交互链路

* 状态：已修订（2026-11-24，按用户决策启用 `XCUITest` 覆盖真实点击、输入、滚动与手势链路）
* 原背景：早期版本因编写者与验证者目录白名单物理分离，曾暂以 `eval/` 下的 `xcrun simctl` 替代 `XCUITest`。
* 修订决定：在 `ios/Tests/UITests/` 下建立独立的 `PostCommentsReaderUITests`（`bundle.ui-testing`）目标与同名 Scheme，通过 `#if DEBUG` 限定的 `--uitest` 确定性本地桩启动，使用 `XCUIApplication` 验证真实点击、文本输入、列表/逐字稿滚动与滑动手势；`Makefile` 提供 `make test-ios-ui` 独立入口。
* 影响：补齐了 `simctl` 无法点击/输入/滚动的交互盲区（并在首轮运行即暴露并修复了 `CodeSlotsView` 验证码输入框在无障碍树中不可见的缺陷）；Release 构建不包含任何 `--uitest` 桩逻辑。
