# iOS 界面冻结对照与 WBS-C2 实施决定

* **冻结基线**：git tag `prototype-frozen-2026-11-23`（提交 `a31907e`），范围仅 `prototype/ios-app/`。
* **行为依据**：[docs/prd/prd.md](prd/prd.md)（历史冻结基线对齐 PRD 第 7.3 节）。原型只作视觉与交互参照；与 PRD 冲突时以 PRD 为准，并由 `ios-ui` 在看板回报 `uiux` 角色。
* **仍然作废**：`prototype/post_comments_reader_ios_v2_6.html` 与各 `prototype/*-variants` 分支（被否决的方案，不得作为依据）。
* **产生方式**：本文件由 grill 会话（2026-11-23）形成，记录决定与对照关系，不复制 UI 细节。

## 1. 屏幕对照

| 屏幕 / 组件 | 原型文件（`prototype/ios-app/src/components/ios/`） | 依据 |
| :--- | :--- | :--- |
| 介绍页、欢迎页、邮箱登录 | `auth-gate.tsx` | PRD 7.1、7.3 |
| 首页（推荐 / 收藏） | `home-screen.tsx`、`empty-state.tsx` | PRD 7.3 |
| 帖子卡片与「更多」菜单 | `post-card.tsx`、`post-actions-sheet.tsx` | PRD 7.3 |
| 添加链接、扫码 | `add-link-sheet.tsx`、`qr-scan-sheet.tsx` | PRD 7.1 |
| 正在播放与播放选项 | `now-playing-sheets.tsx` | PRD 8 |
| 播放列表弹层 | `playlist-sheet.tsx` | PRD 7.3 |
| 搜索、通知 | `search-sheet.tsx`、`notifications-sheet.tsx` | PRD 7.3 |
| 设置与站点登录 | `settings-frame.tsx`、`settings-screens.tsx`、`grouped-list.tsx` | PRD 7.1、7.3 |
| 应用内浏览器、站点登录弹层 | `now-playing-sheets.tsx`（`InAppBrowserSheet`）、`settings-screens.tsx` | PRD 7.1、9.1 |
| 订阅页、配额拦截 | `subscription-page.tsx`、`quota-gate.tsx` | PRD 11（载体待确认，见 7.3） |
| 设备外框 | `ios-device-viewport.tsx` | 仅原型用，原生不实现 |

## 2. 设计常量（对应 DESIGN.md，供所有票复用）

* 位置：`ios/App/AppShell/Design/`（`ios-ui` 白名单内），模块内一个 `DS` 命名空间，不新建兄弟模块依赖。
* **文字**：`DSTextStyle { size, lineHeight, weight, tracking }`，十一档与 DESIGN.md 字号表一一对应（营销大标题 28/34 … 角标 11/14）；通过一个 `ViewModifier` 应用，并用 `UIFontMetrics` 随动态字体缩放。播放器字幕与锁屏时钟是专用样式，不入表。
* **圆角**：弹层 34、卡片 24、内嵌块 16、小块 12、按钮 `Capsule`。
* **颜色**：Asset Catalog 语义颜色，名称与原型主题变量同名（background、foreground、card、primary、secondary、muted、mutedForeground、destructive、border 等）；明暗两套取值直接取 `prototype/ios-app/src/styles/globals.css` 的 `:root` 与 `.dark`。业务代码里不得出现十六进制颜色。
* **标题栏**：`DSNavBar`（左圆形玻璃返回键、居中 17/22 标题）。原型的「顶部留 54」是模拟器状态栏，原生用安全区，不写死 54。底部弹层用统一 `DSSheetHeader`（抓手、标题、关闭键）。
* **按钮**：`DSButtonStyle` 四种变体（default、secondary、outline、glass），最小高度 44，按下缩放 0.97。
* **物理量纲后缀**：任何新增的时间、字节常量必须带 `Ms` / `Sec` / `Bytes` 后缀（例如 `codeResendCooldownSec = 120`）。
* **单文件 ≤ 300 行、函数 ≤ 50 行**（`ios/.swiftlint.yml`）。原型 `now-playing-sheets.tsx` 有 1407 行，必须拆成多个视图文件，不得照搬。

## 3. 原生独有行为的验证分层

| 行为 | 自动化可证明（XCTest / 静态扫描） | 只能真机或人工（WBS-C3 人工清单） |
| :--- | :--- | :--- |
| Sign in with Apple | 认证服务协议的假实现覆盖成功、取消、失败 | 真实授权弹窗与 Apple ID |
| 站点会话进 Keychain | `KeychainStoring` 断言只写主程序访问组；`lint-redlines` 扫描不写 SQLite、`UserDefaults`、App Groups | 真机签名下的访问组权限 |
| 锁屏与后台播放 | `PlaybackControlling` 状态断言；`MPNowPlayingInfoCenter` 元数据内容断言 | 真实锁屏、耳机线控、后台内存 $M_{\text{bg\_ram}}$ |
| 分享扩展限制 | `lint-redlines`（无 WebKit、无 SQLite）与 `XCTMemoryMetric` | 真实宿主 App 里的分享面板 |
| 待处理分享链接跨登录 | 单元测试：登录前信封不入队，完整登录后才处理，中途放弃则丢弃 | 从 Safari 分享到登录完成的端到端手感 |

真机项在本阶段记为「已知未验证」：是否有 Apple 开发者账号与真机，用户未答复，不作为任何单票的合入前提。

## 4. 工作方法

* 全部界面票走角色 `ios-ui`，按单票使用 `/implement`（不用 `/implement-spec`，以保证逐票经 `verifier` 验收后才由 Coordinator 勾选 `MASTER_TODO.md`）。
* `ios-ui` 白名单缺口须先由 Coordinator 处理（见票 T0）。
* 自测只用内存实现、`URLProtocol` 假后端或动态随机端口，不占 `8787`、`8788`、`5179`。
* `verifier` 的界面核验使用 `eval/` 下的 `xcrun simctl` 驱动脚本，不使用 XCUITest（见 `docs/adr/0002`）。
* 提交：每张票验证通过后由 Coordinator 本地提交，不推送，不使用 `--no-verify`。

## 5. 修订后的首批票（取代 grill 提案）

| 票 | 内容 | 角色 | 依赖 |
| :--- | :--- | :--- | :--- |
| **T0** | `[contract-request]`：补 `SharedKit/Protocols`（认证与账号会话、站点会话、帖子列表与播放队列、搜索、通知的只读状态流与控制接口，具体形态由 `/to-spec` 定）；`ios/project.yml` 增加 `FeaturesTests` 测试目标与资源目录（颜色 Asset Catalog）；`ios-ui` 白名单加入 `ios/Tests/FeaturesTests/` | Coordinator | 无 |
| **T1** | `AppShell` + `DS` 设计常量 + 介绍页、欢迎页、邮箱登录、Sign in with Apple 封装；登录门禁前后的路由 | `ios-ui` | T0 |
| **T2** | 首页「推荐 / 收藏」、帖子卡片、「更多」菜单、正文折叠、删除确认（桩数据，样帖置顶） | `ios-ui` | T1 |
| **T3** | 添加链接：输入、扫码、确认；分享意图跨登录的主程序侧处理 | `ios-ui` | T2 |
| **T4** | 正在播放页（拆分多视图）、播放选项、播放列表半屏可拖全屏弹层，接 `PlaybackControlling` | `ios-ui` | T2 |
| **T5** | 设置、站点登录（每站一页、退出登录）、Keychain 站点会话 | `ios-ui` | T1 |
| **T6** | 搜索与通知全局弹层 | `ios-ui` | T2 |
| **T7** | 订阅页与配额拦截层（PRD 11.3，载体待确认部分按桩实现） | `ios-ui` | T5 |
| **T8** | 分享扩展浮层（`ios/ShareExtension/UI/`） | `ios-ui` | T3 |
| **T9** | 应用内浏览器与站点登录（`.scratch` 票 12） | `ios-ui` | T5 |
| **T10** | 需站点登录的帖子续抓与前台预取（票 13） | `ios-ui` | T3、T9 |
| **T11** | 后台采集，仅原生网络栈（票 14，PRD 7.4） | `ios-ui` | T10 |
| **V1** | `eval/` 下 `simctl` 驱动的界面回归脚本（登录门禁、首页、播放、分享） | `verifier` | T1 起逐步扩充 |
| **C3** | 签名归档与真机人工清单 | Coordinator | 全部 |

与原提案的差别：补了 T0（协议与工程配置缺口，不先补则 T1 无法按「现有协议」开工）、把原 (e) 拆成设置、搜索通知、订阅三票、补入原提案漏掉的订阅页与配额拦截、把 XCUITest 回归改为 `verifier` 的 `simctl` 脚本。

## 6. 未决事项

* 合规：音频提示是否满足国内《人工智能生成合成内容标识办法》与海外披露要求（PRD 9.3，待合规负责人）。不预留界面标识开关，结论若要求界面标识再增量实现。
* 订阅页与配额拦截的界面载体与额度恢复口径（PRD 11.3）。
* 后台采集的触发时机、系统后台任务额度、后台预取篇数与是否写入加密库（PRD 7.4 待确认）。
* 是否有 Apple 开发者账号与真机（决定 C3 真机项能否执行）。
