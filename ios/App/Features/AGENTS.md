# iOS 功能视图、状态模型与商店购买规约（`ios/App/Features/`）

> 端侧通用规约见 [ios/AGENTS.md](../../AGENTS.md)；界面冻结基线与设计常量见 [docs/ios_ui_freeze.md](../../../docs/ios_ui_freeze.md)；产品交互依据见 [docs/prd/prd.md](../../../docs/prd/prd.md)；测试纪律见 [testing-discipline.md](../../../.agents/rules/testing-discipline.md)。

## 1. 常用验证命令
- 静态与红线：`make lint-redlines && make lint-ios`
- 功能与购买单测：运行 `FeaturesTests`/`FeaturesTestsIntl`、`StoreKitTests`/`StoreKitTestsIntl` 双宿主测试及 `PostCommentsReaderUITests`（或执行全量 `make test-ios`）；手动执行 `xcodebuild` 须附带 `-skipPackagePluginValidation`

## 2. 依赖边界与 `@Observable` 状态模型
- **单向依赖约束**：View 仅持有 ViewModel，仅依赖 Features 层小协议与 `SharedKit`，严禁直接引用其他兄弟模块实现；具体服务实现落在 `App/AppShell/Services/` 并经 `AppServiceContainer` 装配（新增服务同步补齐 `--uitest` 确定性桩）。
- **状态模型标准**：ViewModel 与协调模型统一使用 `@MainActor @Observable final class`：自有模型用 `@State private var`，外部传入用 `let`/`var`，双向绑定用 `@Bindable`，非渲染属性标 `@ObservationIgnored`，被观察类型尽量实现 `Equatable`。
- **视图外观察与静态禁令**：视图外观察统一走 `App/AppShell/ObservationLoop.swift`；SwiftLint 强制阻断旧 `ObservableObject`、`!`/`try!`/`as!`/`fatalError` 与 `@unchecked Sendable`。

## 3. 视觉冻结规范、隐私交互与 StoreKit 2
- **设计系统与规模上限**：统一复用 `App/AppShell/Design/` 下的 `DS` 命名空间与 Asset Catalog 语义色（`DSTextStyle`、`DSColor`、`DSRadius`、`DSButtonStyle`、`DSNavBar`、`DSSheetHeader`），业务视图严禁出现十六进制颜色字面量；按钮最小高度 `44`，遵循 SwiftLint 单文件 `<= 300` 行、单函数 `<= 50` 行约束；原型与 PRD 冲突时以 PRD 为准。
- **隐私与无虚荣指标红线**：剪贴板读取仅响应用户显式点击，严禁前台静默读取；无虚荣指标红线见根 [AGENTS.md](../../../AGENTS.md) §2。
- **StoreKit 2 购买与测试隔离**：购买调用统一使用 `purchase(confirmIn:)`（SwiftLint 拦截无场景调用）；商店测试集中于 `StoreKitTests`（守卫 G6 唯一警告白名单 target），套件标注 `.serialized` 与 `.timeLimit`。
