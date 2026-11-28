# Post&Comments Reader iOS PRD v1.4 功能缺口补齐与端云闭环实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐当前 iOS 客户端及配套服务端、管理后台相对《主 PRD》v2.7.1、《iOS 客户端 PRD》v1.4 与《管理后台 PRD》v1.5 的全部功能缺口，建立覆盖单元测试、真实进程冒烟测试、跨模块集成测试与全量回归门禁的完整交付闭环。

**Architecture:** 采用“契约先行、按依赖分波次、目录白名单隔离并行”的架构策略。先在 `packages/contracts/` 锁定全部新增与扩充的 v3 契约并通过 `pnpm contracts:gen` 自动生成 OpenAPI 与 Swift 双端常量；随后在无跨端依赖的独立工作副本（`Workspace: "share"`）中并行推进纯 iOS 端侧能力，再按业务域并行实施服务端、管理后台与 iOS 端云联调模块，最后独立收口 CarPlay 系统扩展并在每个波次合并节点执行全量回归。

**Tech Stack:** TypeScript (Node.js 25, Zod, Hono, Vitest, Biome), React + Vite (`apps/admin-web`), Swift 6 + SwiftUI + StoreKit 2 + UserNotifications + VisionKit + CarPlay (`ios/`), XcodeGen (`ios/project.yml`), SwiftLint / swift-format.

**Spec:**
- 主需求文档：`docs/prd/prd.md`（v2.7.1）
- iOS 客户端需求：`docs/prd/prd-ios.md`（v1.4）
- 管理后台需求：`docs/prd/prd-admin-console.md`（v1.5）
- 测试台架参考：`docs/prd/prd-testbench.md`（v1.6.1）
- 全局研发红线：`AGENTS.md`、`.agents/mistakes/MISTAKE_LEDGER.md`、`.agents/specs/task_manifest.json`

## Global Constraints

- **契约与路由唯一事实源**：所有正式客户端与管理端路径必须在 `packages/contracts/src/routes.ts` 声明并通过 `pnpm contracts:gen` 生成双端常量；严禁在 `ios/` 或 `apps/admin-web/src` 手写路径字面量；旧版 `contracts/bff_streams_v2.openapi.yaml` 已废弃，不再改动。
- **全栈绝对红线**：严禁引入截图 OCR；严禁修改原帖与评论语义；正式契约严禁开放自由文本提示词；严禁展示点赞/收藏/浏览/热度/排名等虚荣指标；第三方站点凭证严禁离开主 App Keychain；应用日志、异常、审计与诊断上报严禁出现原帖正文、完整外链、明文邮箱、密钥、Cookie 或用户自填的意见/投诉正文；编排与模型基座严禁出现 `userId` / `user_id`。
- **物理量纲与命名约束**：JSON 与数据库列名使用 `snake_case`，TypeScript/Swift 属性使用 `camelCase`；时间、容量、偏移、响度、毫点与货币微单位必须携带显式后缀（`Ms`/`_ms`、`Sec`/`_sec`、`Min`/`_min`、`Hours`/`_hours`、`Bytes`/`_bytes`、`Lufs`/`_lufs`、`Dbtp`/`_dbtp`、`Mc`/`_mc`、`Micros`/`_micros`）。
- **静态质量与复杂度硬线**：TypeScript 禁用 `any`、非空断言 `!` 与抑制注释，Biome 认知复杂度 `<= 12`；Swift 遵循 `file_length <= 260`、`function_body_length <= 45`、`cyclomatic_complexity <= 9`，禁用 `!`/`try!`/`as!`/`@unchecked Sendable` 与抑制注释。
- **测试命名与端口隔离**：使用 `MockTransport` 或内存替身的测试必须命名为 `*ComponentTests` 或 `*MockTransport*Tests`，严禁命名为 `*IntegrationTests`；真实进程联调冒烟测试置于 `apps/server/tests/e2e/` 并使用动态端口 `127.0.0.1:0`（严禁占用 `8787`、`8791`、`5181`）。
- **版本与提交纪律**：本地提交严禁使用 `--no-verify`，未经用户明确指令不执行 `git push`；严禁触碰工作区中既有的无关变更文件（`docs/PRD-SDD-评审报告.md`、`docs/后端代码评审优化报告.md`、`.playwright-cli/` 等）。

## Review Focus

以下高危失败模式在 PRD 隐含要求中极易遗漏，已强制绑定至对应任务的测试用例：

1. **卸载重装后 Keychain 残留导致跨用户凭证复活（`IOS-AUTH-06`）**：iOS 删除 App 不清理 Keychain，若全新安装仅清内存而不清 Keychain，旧登录态与第三方站点 Cookie 会自动复活。→ 绑定至 **Task 1.3**。
2. **强制升级弹窗期间锁屏/耳机/CarPlay 仍可继续起播（`IOS-VER-01`）**：仅在 UI 覆盖全屏弹窗而不拦截 `RemoteCommandRouter` 与后台音频播放，用户仍可通过耳机或控制中心恢复播放。→ 绑定至 **Task 2.3** 与 **Task 3.1**。
3. **意见与建议 / 投诉自填文字泄漏到常规日志、越权角色或账号注销后残留（`ADM-FBK-04`、`IOS-HELP-02`）**：用户自填文本与复现链接容易被中间件请求日志打印或对 `viewer`/`publisher`/`compliance` 暴露，且账号注销时容易遗漏清理。→ 绑定至 **Task 2.1**。
4. **剩余额度为负值或换算取整导致展示负数或暴露绝对总额（`IOS-BILL-01`）**：单篇超额时 `remaining_mc` 可能为负，UI 必须钳制为 `0%` 且绝不回退显示绝对点数或总额；自动续播在后台遇额度 ≤ 0 时不得偷偷切本机朗读。→ 绑定至 **Task 2.2**。
5. **共享扩展未登录意图跨进程丢失或主 App 登录后未校验直接入队（`IOS-SHARE-01`、`04`）**：扩展与主 App 属于不同进程，使用内存容器无法承接冷启后的登录回流；用户放弃登录时意图必须彻底丢弃。→ 绑定至 **Task 1.4**。

---

## Wave 0：公共契约定义与全端代码生成（串行锁定）

> **波次目标**：一次性补齐全部新增与扩充的 v3 接口契约，生成 OpenAPI 与 Swift 常量并提交锁定，作为后续所有端云任务的唯一事实源。
> **风险分级**：中（影响全栈契约边界）｜**审查策略**：确定性契约门禁 + 人工核对路由表。

### Task 0.1: 扩充 v3 契约 Schema、路由表并生成双端产物

**PRD 追溯**：`IOS-AUTH-04`、`IOS-AUTH-05`、`IOS-BILL-01`、`IOS-BILL-02`、`IOS-BILL-04`、`IOS-BILL-08`、`IOS-HELP-01..06`、`IOS-PRIV-02..03`、`IOS-VER-01..04`、`IOS-DIAG-01..03`、`ADM-FBK-01..04`。
**Non-Goals**：本任务仅定义契约与生成产物，不修改 `apps/server`、`apps/admin-web` 或 `ios/App` 业务逻辑。

**Files:**
- Modify: `packages/contracts/src/common.ts`
- Modify: `packages/contracts/src/admin.ts`
- Modify: `packages/contracts/src/routes.ts`
- Modify: `packages/contracts/src/codegen.ts`
- Generated (via CLI): `packages/contracts/generated/converged-v3.openapi.json`
- Generated (via CLI): `ios/SharedKit/Protocols/GeneratedConvergedContracts.swift`
- Generated (via CLI): `ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift`
- Test: `packages/contracts/tests/codegen-sync.test.ts`

**Interfaces:**
- Produces (新增错误码 in `ErrorCodeSchema`): `CLIENT_UPGRADE_REQUIRED`, `SERVICE_MAINTENANCE`, `CROSS_LANG_DISABLED`, `DATA_EXPORT_IN_PROGRESS`, `COMPLAINT_NOT_SUPPORTED_IN_REGION`.
- Produces (扩充现有 Schema):
  - `SendEmailCodeRequestSchema` / `VerifyEmailCodeRequestSchema` / `AppleSignInRequestSchema`：新增可选 `storefront_country_code: z.string().length(2).optional()`（ISO-3166 alpha-2，读不到时不传）。
  - `ClientAccountSummarySchema`：保留 `remaining_mc`、`granted_mc`（内部与对账口径），新增 `remaining_quota_pct: z.number().int().min(0).max(100)` 与 `quota_reset_at_epoch_ms: z.number().int().min(0)`。
  - `AccountMeResponseSchema`：新增 `quota_reference_rates: z.array(QuotaReferenceRateItemSchema)`（含 `category`、`label_key`、`points_per_unit`、`unit_key`，供「额度说明」渲染参考消耗）。
- Produces (新增路由 in `CLIENT_API_ROUTES`):
  - `auth_refresh`: `POST /v3/auth/refresh` (`auth: "bearer"`, `hmacRequired: false`)
  - `account_subscription_sync`: `POST /v3/account/subscription/sync` (`auth: "bearer"`, `hmacRequired: true`，接收 `signed_transaction_jws`、`environment`)
  - `account_feedback_submit`: `POST /v3/account/feedback` (`auth: "bearer"`, `hmacRequired: true`，`content` 1..500 字、`app_version`、`os_version`、`recent_task_ids` 0..5 条)
  - `compliance_complaint_submit`: `POST /v3/compliance/complaints` (`auth: "bearer"`, `hmacRequired: true`，封闭类别 `ILLEGAL_CONTENT | INFRINGEMENT | SYNTHESIS_LABEL | OTHER`、可选 `task_id`、可选 `description` ≤ 500 字)
  - `compliance_complaints_list`: `GET /v3/compliance/complaints` (`auth: "bearer"`, `hmacRequired: false`)
  - `account_data_export_create`: `POST /v3/account/data-exports` (`auth: "bearer"`, `hmacRequired: true`)
  - `account_data_export_latest`: `GET /v3/account/data-exports/latest` (`auth: "bearer"`, `hmacRequired: false`)
  - `account_data_export_download`: `GET /v3/account/data-exports/:exportId/download` (`auth: "bearer"`, `hmacRequired: false`, `responseContentType: "application/octet-stream"`)
  - `client_config_bundle`: `GET /v3/client/config-bundle` (`auth: "none"`, `hmacRequired: false`，Query `client_version` / `region_code`，返回 `upgrade_policy: NONE | RECOMMENDED | FORCE`、`min_supported_version`、`recommended_version`、`runtime_flags`、`signed_bundle_jws`、`bundle_version`)
  - `client_diagnostics_batch`: `POST /v3/diagnostics/events` (`auth: "bearer"`, `hmacRequired: false`，仅允许封闭枚举事件类型 `CAPTURE_RESULT | INTEGRITY_RESULT | PLAYBACK_PROGRESS | FALLBACK` 及白名单字段)
- Produces (新增路由 in `ADMIN_API_ROUTES`):
  - `admin_feedback_list`: `GET /v3/admin/feedback` (`auth: "admin_bearer"`)
  - `admin_feedback_update`: `PATCH /v3/admin/feedback/:feedbackId` (`auth: "admin_bearer"`，更新状态 `OPEN | IN_PROGRESS | CLOSED`、内部备注 `internal_note`、可选 `external_ticket_ref`、可选 `redact_repro_url: boolean`)

- [ ] **Step 1: 编写失败的契约同步与 Schema 校验测试**
  在 `packages/contracts/tests/codegen-sync.test.ts` 新增断言：验证上述全部新增路由 ID、路径、鉴权标志存在于 `CLIENT_API_ROUTES` / `ADMIN_API_ROUTES`，验证 `account_feedback_submit` 超过 500 字或超过 5 个任务编号时 Zod 拒绝，验证 `client_diagnostics_batch` 传入未知字段（如 `url`/`body`/`cookie`）时 `.strict()` 拒绝，验证 `remaining_quota_pct` 越界拒绝。
- [ ] **Step 2: 运行测试确认红灯**
  Run: `pnpm --filter @pcr/contracts test`
  Expected: FAIL（缺失新增路由与 Schema 定义）。
- [ ] **Step 3: 实施 Schema 与路由定义并注册代码生成器导出**
  在 `packages/contracts/src/{common,admin,routes,codegen}.ts` 中按上述 `Interfaces` 定义完整类型与路由，确保全部带物理量纲后缀且使用 `.strict()`。
- [ ] **Step 4: 生成全端契约产物并执行校验**
  Run: `pnpm contracts:gen && pnpm contracts:check && pnpm --filter @pcr/contracts lint && pnpm --filter @pcr/contracts typecheck && pnpm --filter @pcr/contracts test`
  Expected: 全部 PASS，且 `ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift` 与 `GeneratedConvergedContracts.swift` 已更新同步。
- [ ] **Step 5: 提交锁定 Wave 0**
  Run: `git add packages/contracts ios/SharedKit/Protocols/GeneratedConverged*.swift && git commit -m "feat(contracts): add v3 schemas and routes for iOS PRD v1.4 and admin feedback"`

---

## Wave 1：纯 iOS 端侧独立能力（目录互不重叠，可并行执行）

> **波次目标**：在不依赖新服务端部署的前提下，通过独立工作副本（`Workspace: "share"`）并行补齐纯 iOS 端侧缺口。
> **并行安全约束**：各任务写白名单完全互斥；合并回主分支时执行 Wave 1 收口集成与双 Target 模拟器回归。

### Task 1.1: 播放倍速补齐 `0.75×` 与耳机线控三击直接切章

**PRD 追溯**：`IOS-PLAY-04`、`IOS-SYS-01`。
**Non-Goals**：不修改播报音频管线混音与响度逻辑，不触碰 CarPlay Scene。
**风险分级**：低（自动门禁直出）｜**建议模型**：`flash`。

**Files:**
- Modify: `ios/SharedKit/Protocols/ServiceProtocols.swift`（清理或收敛 `handleRemotePreviousOrRewind` 为直接上一章契约）
- Modify: `ios/App/AudioEngine/RemoteCommandRouter.swift`
- Modify: `ios/App/AudioEngine/PlaybackEngine+Controls.swift`
- Modify: `ios/App/AudioEngine/PlaybackTimelineState+Transitions.swift`
- Modify: `ios/App/AudioEngine/PlaybackEngineStub.swift`
- Modify: `ios/App/Features/NowPlaying/NowPlayingViewModel.swift`
- Modify: `ios/App/Features/NowPlaying/PlaybackStubs.swift`
- Test: `ios/Tests/AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests.swift`
- Test: `ios/Tests/FeaturesTests/NowPlayingTests.swift`

**Interfaces:**
- Produces:
  - `PlaybackControlling.handleRemotePreviousChapter() async`（替代原带倒退参数接口：位于非首章时直接切至上一章开头；位于首章时回到当前章 `0 ms`，绝不执行 10s/15s 段内倒退）。
  - `NowPlayingViewModel.rateChoices: [Double] = [0.75, 1.0, 1.25, 1.5, 2.0]`（默认 `1.0`，同时作用于云端音频与本机朗读且跨帖保持）。

- [ ] **Step 1: 编写失败的单元测试**
  - 在 `OfflineFallbackRemoteAndPrivacyTests.swift` 新增用例：`testTripleClickAlwaysSwitchesToPreviousChapterRegardlessOfElapsedTime`（当前章节已播 `20_000 ms` 时触发 `handleTripleClickPreviousChapter()`，断言切到上一章首单元且不倒退）；`testTripleClickOnFirstChapterRestartsChapterFromZero`（首章已播 `20_000 ms` 时回到 `0 ms`）。
  - 在 `NowPlayingTests.swift` 新增用例：`testRateChoicesMatchPrdV14FiveTiers`（断言精确等于 `[0.75, 1.0, 1.25, 1.5, 2.0]`，验证选择 `0.75` 后切换下一帖仍保持 `0.75`）。
- [ ] **Step 2: 运行定向测试确认失败**
  Run: `IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:AudioEngineTests/OfflineFallbackRemoteAndPrivacyTests -only-testing:FeaturesTests/NowPlayingTests`
  Expected: FAIL。
- [ ] **Step 3: 实施倍速五档与直接切章逻辑**
  - 移除 `NowPlayingViewModel.previousGuardSec`、`rewindStepSec` 与倒退跳转分支；
  - 将 `RemoteCommandRouter` 的 `previousTrackCommand` 绑定到 `handleTripleClickPreviousChapter()`，直接调用 `engine.handleRemotePreviousChapter()`；
  - 更新 `NowPlayingViewModel.rateChoices` 并确保倍速持久化至 `PersistedUserPreferences` 且透传给 `LocalReadingCoordinator` 与 `AudioMixerPipeline`。
- [ ] **Step 4: 运行增量校验确认通过**
  Run: `make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:AudioEngineTests -only-testing:FeaturesTests/NowPlayingTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 提交任务产物**
  Run: `git add ios/SharedKit/Protocols/ServiceProtocols.swift ios/App/AudioEngine ios/App/Features/NowPlaying ios/Tests && git commit -m "feat(ios): support 0.75x playback rate and direct previous-chapter triple click"`

---

### Task 1.2: 粘贴链接三项操作语义与扫码添加完整体验

**PRD 追溯**：`IOS-HOME-05`、`IOS-HOME-08`。
**Non-Goals**：不修改底层采集网络栈与 SSRF 校验逻辑。
**风险分级**：低（自动门禁直出）｜**建议模型**：`flash`。

**Files:**
- Modify: `ios/App/Features/AddLink/AddLinkView.swift`
- Modify: `ios/App/Features/AddLink/AddLinkViewModel.swift`
- Modify: `ios/App/Features/AddLink/AddLinkCopy.swift`
- Modify: `ios/App/Features/AddLink/QRScannerView.swift`
- Modify: `ios/App/Features/AddLink/ScannerRepresentable.swift`
- Modify: `ios/App/AppShell/Services/PersistentPlaybackQueue.swift`（新增/对齐「插入当前位置并将被打断帖顺移为下一篇」的队列语义）
- Test: `ios/Tests/FeaturesTests/AddLinkTests.swift`

**Interfaces:**
- Produces:
  - `AddLinkConfirmAction`: `.playNow` / `.playNext` / `.appendToPlaylist`（另保留取消关闭）。
  - `AddLinkViewModel.confirmAdd(action: AddLinkConfirmAction) async`（校验链接已在队列时提示「已在播放列表中」且不重复入队；`.playNow` 插入当前播放位置、将原当前帖顺移为下一篇并保留断点、视同点击起播触发配额拦截；`.playNext` 与 `.appendToPlaylist` 仅入队不触发拦截）。
  - `QRScannerView`：首次进入请求相机权限；拒绝后展示用途说明与「前往设置」按钮（打开 `UIApplication.openSettingsURLString`）；支持手电筒开关（`AVCaptureDevice.torchMode`）；识别到非 HTTP/HTTPS 二维码时展示浮层提示「未识别到帖子链接」并保持继续取景不退出；悬浮按钮响应 `accessibilityReduceTransparency` 实色背景（`IOS-A11Y-04`）。

- [ ] **Step 1: 编写失败的单元测试**
  在 `AddLinkTests.swift` 新增用例：
  - `testConfirmAddPlayNextInsertsAfterCurrentWithoutStartingPlayback`
  - `testConfirmAddPlayNowInsertsAtCurrentAndShiftsInterruptedPostNext`
  - `testDuplicateLinkShowsAlreadyInPlaylistNotice`
  - `testQrScannerNonHttpPayloadShowsNoticeAndContinuesScanning`
  - `testQrScannerDeniedCameraPermissionShowsOpenSettingsAction`
- [ ] **Step 2: 运行测试确认失败**
  Run: `IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/AddLinkTests`
  Expected: FAIL。
- [ ] **Step 3: 实施粘贴三项操作与扫码增强**
  更新 `AddLinkView`、`AddLinkViewModel`、`PersistentPlaybackQueue` 与 `QRScannerView`/`ScannerRepresentable`，遵循 SwiftLint 文件行数上限（必要时拆分 `CameraAuthorizationGuideView.swift`）。
- [ ] **Step 4: 运行增量校验确认通过**
  Run: `make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/AddLinkTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 提交任务产物**
  Run: `git add ios/App/Features/AddLink ios/App/AppShell/Services/PersistentPlaybackQueue.swift ios/Tests/FeaturesTests/AddLinkTests.swift && git commit -m "feat(ios): add play-next queue option and complete QR scanner UX"`

---

### Task 1.3: 重装首次启动钥匙串清理、退出登录完整擦除与隐私清单

**PRD 追溯**：`IOS-AUTH-06`、`IOS-PRIV-04`、`IOS-PRIV-05`、第 7.2 节（`PrivacyInfo.xcprivacy`）、v1.3 文案对齐。
**Non-Goals**：不改动账号注销远端接口（已在现有 `eraseAccountAndLocalData` 实现）。
**风险分级**：高（涉及密码学擦除与凭证防残留，必须独立对抗审查）｜**建议模型**：`inherit`。

**Files:**
- Create: `ios/App/AppShell/Services/FreshInstallKeychainCleaner.swift`
- Create: `ios/App/Resources/PrivacyInfo.xcprivacy`
- Modify: `ios/project.yml`（将 `PrivacyInfo.xcprivacy` 挂载至 `PostCommentsReaderCN` 与 `PostCommentsReaderIntl` 两个 Target）
- Modify: `ios/App/AppShell/Services/AppServiceContainer+Production.swift`（启动最前置调用 `FreshInstallKeychainCleaner.cleanIfFreshInstall()`；向 `BffAccountAuthenticator` 注入站点凭证清理与本地密钥擦除回调）
- Modify: `ios/App/AppShell/Services/BffAccountAuthenticator.swift`（`signOut()` 执行一键清理 + 清除全部站点凭证 + 清除会话令牌 + 清理共享容器登录标记）
- Modify: `ios/App/Features/Settings/HelpPage.swift`（修复 FAQ 中遗留的「本月合成时长已用完」为「本期额度已用完」）
- Test: `ios/Tests/FeaturesTests/FreshInstallAndSignOutCleanupTests.swift`

**Interfaces:**
- Produces:
  - `FreshInstallKeychainCleaner.cleanIfFreshInstall(markerStore: KeyValueMarking, keychain: KeychainClearing, siteSessions: SiteSessionManaging, onEraseLocalCrypto: () async -> Void) async -> Bool`（利用随卸载自动清除的 `UserDefaults` 安装哨兵键 `pcr.install.sentinel.v1`：首次启动不存在哨兵时，先同步清空全部 Keychain 登录令牌、站点凭证、数据库与音频缓存主密钥，再写入哨兵）。
  - `BffAccountAuthenticator.signOut()`：执行 `postStore.performCryptoShredding(scope: .allLocalUserData)`、`siteSessions.clearAllSessions()`、`onEraseLocalState?()` 与 `sessionStore.clearSession()`，保证退出后本地零残留。

- [ ] **Step 1: 编写失败的安全清理测试（绑定 Review Focus #1）**
  新建 `FreshInstallAndSignOutCleanupTests.swift`：
  - `testFreshInstallClearsPreExistingKeychainTokensAndSiteCookiesBeforeSessionLoad`（模拟卸载重装后 `UserDefaults` 为空但 Keychain 遗留 BFF token 与站点 Cookie，验证启动清理后全部归零且进入未登录态）；
  - `testSubsequentLaunchWithSentinelPreservesKeychainSession`（正常冷启不误清登录态）；
  - `testSignOutPerformsCryptoShreddingAndClearsAllSiteCredentials`（验证登出后本地库密钥、音频缓存、站点凭证、登录令牌全部清空）。
- [ ] **Step 2: 运行测试确认失败**
  Run: `make generate-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/FreshInstallAndSignOutCleanupTests`
  Expected: FAIL。
- [ ] **Step 3: 实现重装清理器、完整退出清理、`PrivacyInfo.xcprivacy` 与文案修复**
  - 按 Apple 规范编写 `PrivacyInfo.xcprivacy`（声明 `NSPrivacyTracking = false`、声明 Required Reason API 如 `UserDefaults` `CA92.1`、文件时间戳/磁盘空间 API 原因码，以及第 7.2 节 6 类采集数据类型）；
  - 在 `AppServiceContainer.makeProduction` / `performAppLaunch` 最早阶段（读取 `BffSessionStore` 之前）执行重装清理；
  - 完善 `signOut()` 清理链路并更新 `HelpPage.swift` FAQ 文案。
- [ ] **Step 4: 运行增量门禁与 CN 二进制隔离检查**
  Run: `make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/FreshInstallAndSignOutCleanupTests && node scripts/harness/run-gate.mjs --suite redlines`
  Expected: 全部 PASS，且 `PrivacyInfo.xcprivacy` 合法可解析（`plutil -lint ios/App/Resources/PrivacyInfo.xcprivacy` 返回 OK）。
- [ ] **Step 5: 独立对抗审查并提交**
  验证卸载重装边界（先清再读，避免竞态缓存旧 Session）与日志零凭证泄漏后提交：
  `git add ios/project.yml ios/App/Resources/PrivacyInfo.xcprivacy ios/App/AppShell ios/App/Features/Settings/HelpPage.swift ios/Tests/FeaturesTests/FreshInstallAndSignOutCleanupTests.swift && git commit -m "feat(ios): enforce fresh-install keychain wipe, full sign-out cleanup, and PrivacyInfo"`

---

### Task 1.4: 本地系统通知派发、通知点击路由与共享扩展合规化

**PRD 追溯**：`IOS-SN-02`、`IOS-SN-03`、`IOS-SN-04`、`IOS-SHARE-01`、`IOS-SHARE-03`、`IOS-SHARE-04`。
**Non-Goals**：不接入远程 APNs 服务端推送，不推送营销通知。
**风险分级**：中（涉及跨进程 App Group 意图交接与去重）｜**建议模型**：`flash`。

**Files:**
- Create: `ios/App/AppShell/Services/LocalNotificationDispatcher.swift`
- Create: `ios/App/Features/AddLink/AppGroupPendingShareIntentStore.swift`
- Modify: `ios/App/AppShell/Services/AppNoticeStore.swift`（写入本机通知时按权限与用户偏好开关触发 `LocalNotificationDispatcher`）
- Modify: `ios/App/Features/Search/NoticesSheet.swift`
- Modify: `ios/App/Features/Search/NoticesViewModel.swift`
- Modify: `ios/App/AppShell/AppRootModel.swift` & `AppRootView.swift`（接入通知点击跳转回调与持久化待登录意图存储）
- Modify: `ios/ShareExtension/UI/ShareOverlayModel.swift`
- Modify: `ios/ShareExtension/UI/ShareOverlayView.swift`
- Modify: `ios/ShareExtension/ShareExtensionEntrypoint.swift`
- Test: `ios/Tests/FeaturesTests/SearchNoticesTests.swift`
- Test: `ios/Tests/FeaturesTests/ShareOverlayTests.swift`

**Interfaces:**
- Produces:
  - `LocalNotificationDispatching.dispatch(notice: AppNotice) async`（校验 `UNUserNotificationCenter` 授权状态与 `SettingsPreferences` 对应类别开关后调度本地 `UNNotificationRequest`，正文严格脱敏不含原帖正文或外链）。
  - `NoticeDestination`: `.post(postId: String)` / `.siteLogin(domain: String)` / `.subscription` / `.complaints` / `.dataExport`；点击 `NoticesSheet` 任一项均标记已读并关闭弹层跳转至目标页。
  - `AppGroupPendingShareIntentStore`（写入 App Group 轻量加密/临时意图文件，登录后自动校验抓取并清除；放弃登录或冷启停留在欢迎页退出时丢弃）。
  - `ShareOverlayState` 新增 `.alreadyQueued`（「已在播放列表中」），并移除 `ShareOverlayView` 中的「一键唤起主 App」按钮（仅保留提示文案与「完成 / 取消」）。

- [ ] **Step 1: 编写失败的单元测试（绑定 Review Focus #5）**
  - 在 `SearchNoticesTests.swift` 新增：`testDispatchLocalNotificationRespectsPreferenceToggleAndAuthorization`、`testNoticeTapRoutesToExpectedDestinationForAllKinds`。
  - 在 `ShareOverlayTests.swift` 新增：`testShareOverlayHasNoOpenHostAppButton`、`testAlreadyQueuedUrlShowsDuplicatePromptWithoutRequeue`、`testPendingShareIntentSurvivesAppRestartAndDropsOnAbandonedLogin`。
- [ ] **Step 2: 运行定向测试确认失败**
  Run: `IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/SearchNoticesTests -only-testing:FeaturesTests/ShareOverlayTests`
  Expected: FAIL。
- [ ] **Step 3: 实施本地通知派发、通知跳转路由与共享扩展更新**
  实现上述文件并严格控制 `ShareExtension` 内存峰值 `< 15 MB`（不引入 WebKit 或重型依赖）。
- [ ] **Step 4: 运行增量校验确认通过**
  Run: `make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/SearchNoticesTests -only-testing:FeaturesTests/ShareOverlayTests -only-testing:IngestKitTests/ShareExtensionGrabCoordinatorTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 提交任务产物**
  Run: `git add ios/App/AppShell ios/App/Features/Search ios/App/Features/AddLink ios/ShareExtension ios/Tests && git commit -m "feat(ios): add local notification dispatch, notice routing, and PRD v1.4 share overlay"`

---

### Wave 1 收口集成与回归门禁（主分支合入节点必跑）

- [ ] 合入 Task 1.1 ~ 1.4 全部工作副本分支前，对每个分支执行 `node scripts/verify-worktree-deliverable.mjs` 校验白名单与有效落盘。
- [ ] 合并完成后运行双 Target 模拟器全量单测与静态红线预检：
  ```bash
  make precheck
  IOS_SIM_NAME="iPhone 18 Pro" make test-ios
  ```
- [ ] 确认 `PostCommentsReaderCN`、`PostCommentsReaderIntl` 与 `CN Binary Isolation Gate` 全部 PASS 后再启动 Wave 2。

---

## Wave 2：端云全栈闭环（依赖 Wave 0 契约，按业务域并行）

> **波次目标**：补齐全部涉及服务端、管理后台与 iOS 端联动的业务闭环，并为每条新接口补齐真实进程冒烟测试与权限/隐私负向用例。
> **风险分级**：高（涉及鉴权、计费、隐私合规与数据擦除，每项任务完成后执行独立对抗审查）｜**建议模型**：`inherit`。

### Task 2.1: 意见与建议直发后端与管理后台展示 + 国内区投诉闭环

**PRD 追溯**：`IOS-HELP-01..06`、主 PRD 7.5 & 9.5 & 9.6、`ADM-FBK-01..04`。
**Non-Goals**：后台不向用户直接发送回复消息或推送。

**Files:**
- Create: `apps/server/src/modules/ops-closure/feedback-service.ts`
- Modify: `apps/server/src/modules/ops-closure/index.ts`
- Modify: `apps/server/src/modules/admin/permissions.ts`（新增 `feedback:read` / `feedback:write`，严格仅授权 `support`、`ops`、`owner`）
- Modify: `apps/server/src/modules/admin/index.ts`（挂载 `GET /v3/admin/feedback`、`PATCH /v3/admin/feedback/:feedbackId`，所有写操作入操作审计）
- Modify: `apps/server/src/modules/client-gateway/routes.ts` & `apps/server/src/entry/bff.ts`（挂载 `POST /v3/account/feedback`、`POST /v3/compliance/complaints`、`GET /v3/compliance/complaints`；国内区开放投诉，海外区返回 `COMPLAINT_NOT_SUPPORTED_IN_REGION`）
- Modify: `apps/server/src/modules/erasure/account-erasure-service.ts`（注销时将意见与建议记录去标识化或提前清理）
- Create: `apps/admin-web/src/views/feedback/FeedbackView.tsx`
- Create: `apps/admin-web/src/i18n/zh-CN/feedback.ts`
- Modify: `apps/admin-web/src/lib/admin-api-client.ts`、`apps/admin-web/src/App.tsx`、`apps/admin-web/src/i18n/zh-CN/index.ts`
- Create: `ios/App/Features/Settings/FeedbackFormView.swift`
- Create: `ios/App/Features/Settings/ComplaintsView.swift`
- Modify: `ios/App/Features/Settings/HelpPage.swift`、`SettingsViewModel.swift`、`ios/App/Features/NowPlaying/PlaybackOptionsView.swift`（国内区播放页「更多 → 投诉此内容」自动携带当前 `taskId`）
- Test: `apps/server/tests/feedback-and-complaints.test.ts`
- Test (Real Process Smoke): `apps/server/tests/e2e/bff-real-process.smoke.test.ts`（新增意见提交→管理后台查出→权限越权拦截→注销去标识化冒烟用例）
- Test: `apps/admin-web/tests/feedback-view.test.tsx`
- Test: `ios/Tests/FeaturesTests/HelpFeedbackAndComplaintsTests.swift`

**Interfaces:**
- Consumes: Wave 0 生成的 `account_feedback_submit`、`admin_feedback_list`、`admin_feedback_update`、`compliance_complaint_submit`、`compliance_complaints_list`。
- Produces:
  - `FeedbackService.submitFeedback(...)`（校验正文 1..500 字、任务编号 ≤ 5 条、按支持码绑定区域记录、日志严禁打印正文）
  - `FeedbackService.updateFeedback(...)`（状态流转 + 内部备注 + 可选清除复现链接 + 写入不可变审计日志）
  - iOS `HelpPage`：展示可一键复制的支持码；进入 `FeedbackFormView`（提交失败保留已填文本）；国内区展示「投诉举报」与「我的投诉」。

- [ ] **Step 1: 编写失败的后端、管理端与 iOS 测试（绑定 Review Focus #3）**
  - 后端单测与真实进程冒烟：验证提交意见成功入库后管理后台 `support`/`ops`/`owner` 可查、`viewer`/`publisher`/`compliance` 返回 `403 ADMIN_RBAC_FORBIDDEN`、应用日志捕获器检出意见正文次数 `= 0`、注销后明文账户与支持码关联残留 `= 0`、手动清除复现链接生效；国内区提交投诉→「我的投诉」可查→后台裁决后状态更新。
  - 管理端单测：验证列表筛选、详情展示与一键跳查支持码、无权限角色隐藏入口。
  - iOS 组件测试：验证支持码复制、勾选 ≤ 5 任务编号提交、网络失败保留已填文字、国内区显示投诉入口而海外区隐藏。
- [ ] **Step 2: 运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/feedback-and-complaints.test.ts`
  Expected: FAIL。
- [ ] **Step 3: 实现服务端、管理后台与 iOS 端代码**
  按 `Files` 列表逐层实现，确保所有路径引用 `ConvergedApiRoute` / `@pcr/contracts` 常量，日志严禁记录用户输入正文。
- [ ] **Step 4: 运行跨端增量门禁与路由对齐检验**
  Run: `pnpm --filter @pcr/server test && pnpm --filter @pcr/admin-web test && make verify-api-routes && make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/HelpFeedbackAndComplaintsTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 独立对抗审查并提交**
  核查 RBAC 矩阵、日志零泄漏与注销去标识化后提交。

---

### Task 2.2: StoreKit 2 订阅内购、剩余额度百分比与后台续播拦截

**PRD 追溯**：`IOS-BILL-01..08`、`IOS-QUEUE-03`、主 PRD 11.2–11.4。
**Non-Goals**：不收集任何自定义支付信息，不实现单篇预估消耗（MVP 明确不做）。

**Files:**
- Modify: `apps/server/src/modules/client-gateway/account-service.ts`、`routes.ts`、`apps/server/src/entry/bff.ts`（计算并下发 `remaining_quota_pct`、`quota_reset_at_epoch_ms`、`quota_reference_rates`；新增 `POST /v3/account/subscription/sync` 校验 Apple 签名交易并幂等更新档位与额度）
- Create: `ios/App/AppShell/Services/StoreKitSubscriptionManager.swift`
- Modify: `ios/App/AppShell/Services/BffAccountProfileSync.swift` & `BffAccountProfileWire.swift`
- Modify: `ios/App/Features/Settings/SettingsPages.swift` & `SettingsViewModel.swift`（绑定 `SubscriptionView.onUpgrade` 与 `onRestorePurchases`，监听 `Transaction.updates`，档位降低时生成本机通知）
- Modify: `ios/App/Features/Quota/SubscriptionView.swift`（改为**仅展示剩余额度百分比与本地化恢复日期**，余额 ≤ 0 显示 `0%` 并提示「本期额度已用完」，不展示本期总额与绝对点数；产品价格与周期取自 StoreKit 2）
- Modify: `ios/App/Features/Quota/QuotaUsageGuideView.swift`（渲染服务端下发的当前档位参考消耗列表）
- Modify: `ios/App/Features/Home/HomeViewModel.swift` & `ios/App/AudioEngine/PlaybackEngine+Stream.swift`（自动续播遇额度 ≤ 0：前台直接弹拦截层；后台或锁屏暂停播放并设置锁屏标题「本月额度已用完」，回前台立即弹拦截层，不自动切本机朗读）
- Test: `apps/server/tests/client-gateway.test.ts` & `apps/server/tests/e2e/bff-real-process.smoke.test.ts`
- Test: `ios/Tests/FeaturesTests/QuotaGateTests.swift` & `QuotaGuideAndFilingViewTests.swift`

**Interfaces:**
- Consumes: Wave 0 生成的 `account_me` 新字段、`account_subscription_sync`。
- Produces:
  - `StoreKitSubscriptionManaging`: `loadProducts() async`, `purchase(tier: SubscriptionTier) async throws -> String`, `restorePurchases() async throws -> [String]`, `observeTransactionUpdates() -> AsyncStream<String>`。
  - `SubscriptionView` 不再渲染任何绝对点数或总额文案，仅输出 `"\(clampedPct)%"` 与本地化恢复日期。

- [ ] **Step 1: 编写失败的后端与 iOS 测试（绑定 Review Focus #4）**
  - 后端测试：验证 `remaining_mc <= 0` 时 `remaining_quota_pct == 0`、`granted_mc > 0` 时百分比精确向下/四舍五入钳制在 `0..100`、`quota_reset_at_epoch_ms` 与 `quota_reference_rates` 非空；验证 `subscription/sync` 重复提交同一交易幂等不重复发放。
  - iOS 测试：验证 `SubscriptionView` 在余额为正/0/负时仅展示百分比不展示总额与点数；验证档位从 `Pro` 降为 `Free` 时自动写入降级通知；验证后台自动续播遇 `QUOTA_EXHAUSTED` 时暂停并挂起待前台弹窗而非切本机朗读，回到前台立即触发拦截层；验证升级成功后自动按原请求起播。
- [ ] **Step 2: 运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/client-gateway.test.ts`
  Expected: FAIL。
- [ ] **Step 3: 实现服务端与 iOS 端 StoreKit 2 与配额展示闭环**
  实现上述全部文件，并在 `AppServiceContainer+Production.swift` 注册应用启动即监听 `Transaction.updates`。
- [ ] **Step 4: 运行增量门禁与真实进程冒烟**
  Run: `pnpm --filter @pcr/server test && make verify-api-routes && make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/QuotaGateTests -only-testing:FeaturesTests/QuotaGuideAndFilingViewTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 独立对抗审查并提交**
  核查幂等性、负余额钳制与后台拦截状态机后提交。

---

### Task 2.3: 版本门控、内置与远端签名配置包、会话续期及区域校验

**PRD 追溯**：`IOS-AUTH-04`、`IOS-AUTH-05`、`IOS-VER-01..04`。
**Non-Goals**：不在客户端编辑配置包内容。

**Files:**
- Create: `apps/server/src/modules/client-gateway/client-config-service.ts`
- Modify: `apps/server/src/modules/client-gateway/routes.ts`、`session-auth.ts`、`apps/server/src/entry/bff.ts`（登录校验 `storefront_country_code` 与本区不符时返回 `403 REGION_MISMATCH`，读不到不拦截；新增 `POST /v3/auth/refresh`；新增 `GET /v3/client/config-bundle` 下发 Ed25519 签名配置包与升级策略）
- Create: `ios/App/Resources/bundled_config_bundle.json`（随包内置的已签名默认配置包）
- Create: `ios/App/AppShell/Services/ClientConfigBundleManager.swift`（15 分钟最小拉取间隔、Ed25519 验签、最低版本兼容检查、验签失败保留上一版）
- Create: `ios/App/AppShell/ForceUpgradeOverlayView.swift`（不可关闭常驻弹窗，仅「前往更新」按钮；弹出时暂停播放并锁死 `RemoteCommandRouter`）
- Create: `ios/App/Features/SignIn/RegionMismatchAlert.swift`（标题「账号区域不匹配」，按钮严格为「立即注册」与「确认」，关闭后均停留欢迎页）
- Modify: `ios/App/AppShell/Services/BffAccountAuthenticator.swift`（携带 StoreKit `Storefront.current?.countryCode`；实现 `refreshSessionIfNeeded()`，续期失败或 `401 AUTH_REVOKED` 自动执行完整退出清理并提示「登录已失效，请重新登录」）
- Modify: `ios/App/AppShell/AppRootModel.swift`、`AppRootView.swift`、`ios/App/AudioEngine/RemoteCommandRouter.swift`（新增 `setCommandsLockedForForceUpgrade(_ locked: Bool)`）
- Test: `apps/server/tests/client-config-and-region.test.ts`
- Test: `ios/Tests/FeaturesTests/VersionGateAndRegionAuthTests.swift`

**Interfaces:**
- Consumes: Wave 0 生成的 `auth_refresh`、`client_config_bundle` 与登录 `storefront_country_code` 字段。
- Produces:
  - `RemoteCommandRouter.setCommandsLockedForForceUpgrade(_ locked: Bool)`：锁定后 `play`/`pause`/`toggle`/`next`/`previous` 全部返回 `.commandFailed` 且不调用引擎。
  - `ClientConfigBundleManaging.refreshIfDue(force: Bool) async -> ClientConfigEvaluation`（含 `upgradePolicy`、`activeRuntimeFlags`）。

- [ ] **Step 1: 编写失败的后端与 iOS 测试（绑定 Review Focus #2）**
  - 后端测试：中国大陆店面 `CN` 请求海外区返回 `403 REGION_MISMATCH`，无店面码放行；旧版本号请求 `config-bundle` 返回 `FORCE`；吊销后的 Token 调 `refresh` 返回 `401 AUTH_REVOKED`。
  - iOS 测试：
    - `testForceUpgradePausesPlaybackLocksRemoteCommandsAndCannotBeDismissed`；
    - `testRecommendedUpgradePromptsAtMostOncePerVersion`；
    - `testInvalidSignatureConfigBundleFallsBackToBundledSignedConfig`；
    - `testRegionMismatchDialogPresentsRegisterNowAndConfirmButtonsOnly`；
    - `testRevokedSessionRefreshFailureTriggersFullSignOutCleanupAndBanner`。
- [ ] **Step 2: 运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/client-config-and-region.test.ts`
  Expected: FAIL。
- [ ] **Step 3: 实现服务端与 iOS 端版本门控、配置包、续期与区域校验**
  将 `bundled_config_bundle.json` 挂载进 `ios/project.yml` 资源并接入启动/回前台刷新钩子。
- [ ] **Step 4: 运行增量门禁与真实进程冒烟**
  Run: `pnpm --filter @pcr/server test && make verify-api-routes && make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/VersionGateAndRegionAuthTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 独立对抗审查并提交**
  核查强制升级无逃逸路径、远控彻底屏蔽与验签失败降级安全后提交。

---

### Task 2.4: 个人数据导出、诊断队列加密批量上报、离线横幅与运行开关呈现

**PRD 追溯**：`IOS-PRIV-02`、`IOS-PRIV-03`、`IOS-DIAG-01..03`、`IOS-OFF-04..06`、`IOS-BILL-06`、第 6 节统一错误呈现。
**Non-Goals**：不集成第三方分析或广告 SDK，不申请追踪授权。

**Files:**
- Create: `apps/server/src/modules/erasure/data-export-service.ts`
- Create: `apps/server/src/modules/client-gateway/diagnostics-ingest-service.ts`
- Modify: `apps/server/src/modules/client-gateway/routes.ts` & `apps/server/src/entry/bff.ts`（挂载数据导出三接口与 `POST /v3/diagnostics/events`；单并发约束返回 `409 DATA_EXPORT_IN_PROGRESS`；导出包严格不含帖子正文且校验下载者必须为本人）
- Create: `ios/App/AppShell/Services/DataExportService.swift`
- Create: `ios/App/Features/Settings/DataExportSheet.swift`
- Create: `ios/App/AppShell/Diagnostics/DiagnosticsBatchUploader.swift`
- Modify: `ios/App/AppShell/Diagnostics/SanitizedDiagnosticsStore.swift`（改为加密落盘队列、上限 `500` 条、满额淘汰最旧非完整性事件、完整性事件永不丢弃；支持每 `60 s` 与回前台批量上报；关闭「共享诊断数据」时立即删除未上报非完整性事件）
- Modify: `ios/App/Features/Settings/SecurityPage.swift` & `SettingsPreferences.swift`（新增「共享诊断数据」开关，默认开启；新增「导出我的数据」入口，分享面板关闭后立即删除临时副本）
- Modify: `ios/App/Features/Home/HomeView.swift` & `HomeViewModel.swift`（首页顶部无网离线横幅，恢复联网自动消失；接入 `SERVICE_MAINTENANCE`、`CROSS_LANG_DISABLED`、`DAILY_FUP_EXCEEDED` 统一错误映射）
- Test: `apps/server/tests/data-export-and-diagnostics.test.ts`
- Test: `ios/Tests/FeaturesTests/DiagnosticsAndFaultClassifierTests.swift`
- Test: `ios/Tests/FeaturesTests/DataExportAndOfflineBannerTests.swift`

**Interfaces:**
- Consumes: Wave 0 生成的 `account_data_export_*`、`client_diagnostics_batch` 与 `client_config_bundle` 中的运行时开关。
- Produces:
  - `SanitizedDiagnosticsStore`：加密持久化 500 条队列 + `setShareDiagnosticsEnabled(_ enabled: Bool) async` + `flushPendingBatch(...) async`。
  - `DataExportServicing`：发起导出、查询状态、下载至临时目录并通过 `ShareLink`/`UIActivityViewController` 导出后在 `completionWithItemsHandler` 立即物理删除临时文件。

- [ ] **Step 1: 编写失败的后端与 iOS 测试**
  - 后端测试：并发发起两次导出第二次返回 `409 DATA_EXPORT_IN_PROGRESS`；跨账号下载导出文件返回 `403`；导出 ZIP/JSON 扫描不含原帖正文；诊断批量上报拒绝白名单外字段。
  - iOS 测试：队列超 500 条时仅淘汰最旧普通诊断事件而不丢弃完整性事件；关闭「共享诊断数据」后队列中仅剩余完整性事件；数据导出分享结束后临时文件已删除；网络断开展示离线横幅、恢复后隐藏；维护开关与 `DAILY_FUP_EXCEEDED` 按第 6 节语义展示。
- [ ] **Step 2: 运行测试确认失败**
  Run: `pnpm --filter @pcr/server test tests/data-export-and-diagnostics.test.ts`
  Expected: FAIL。
- [ ] **Step 3: 实施后端与 iOS 端数据导出、诊断上报与离线/开关呈现**
  按 `Files` 列表逐一落地。
- [ ] **Step 4: 运行增量门禁与真实进程冒烟**
  Run: `pnpm --filter @pcr/server test && make verify-api-routes && make generate-ios && make lint-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/DiagnosticsAndFaultClassifierTests -only-testing:FeaturesTests/DataExportAndOfflineBannerTests`
  Expected: 全部 PASS。
- [ ] **Step 5: 独立对抗审查并提交**
  核查诊断零隐私字段、临时文件必删与导出越权阻断后提交。

---

### Wave 2 收口集成与全量回归门禁（主分支合入节点必跑）

- [ ] 校验全部 Wave 2 工作副本产物：`node scripts/verify-worktree-deliverable.mjs`。
- [ ] 执行跨端全量预检、真实进程冒烟、路由对齐与全套回归门禁：
  ```bash
  make precheck
  make verify-api-routes
  node scripts/harness/run-gate.mjs --suite all
  IOS_SIM_NAME="iPhone 18 Pro" make test-ios
  ```
- [ ] 在本地开发栈（`make dev-bff`、`make dev-admin-api`、`make dev-admin-web`）与模拟器上端到端验证：iOS 提交意见与建议 → 管理后台页面可见并完成状态更新。

---

## Wave 3：独立系统扩展收口（CarPlay）

> **波次目标**：独立完成 CarPlay 音频应用接入，避免工程配置与 Scene 生命周期改动干扰前序业务波次。
> **风险分级**：中｜**建议模型**：`inherit`。

### Task 3.1: CarPlay 音频场景（正在播放与播放列表模板）

**PRD 追溯**：`IOS-SYS-03`、`IOS-PRIV-01`、`IOS-VER-01`。
**Non-Goals**：车机端绝不显示帖子正文、评论原文或译文。

**Files:**
- Create: `ios/App/AppShell/CarPlay/CarPlaySceneDelegate.swift`
- Create: `ios/App/AppShell/CarPlay/CarPlayTemplateCoordinator.swift`
- Modify: `ios/project.yml`、`ios/App/Info-CN.plist`、`ios/App/Info-Intl.plist`（配置 `CPTemplateApplicationSceneSessionRoleApplication` 与音频类 CarPlay Entitlements）
- Test: `ios/Tests/FeaturesTests/CarPlayCoordinatorTests.swift`

**Interfaces:**
- Consumes: `PersistentPlaybackQueue`、`PlaybackEngine`、`LockScreenPrivacyGuard`、`ForceUpgradeState`。
- Produces:
  - `CarPlayTemplateCoordinator`：构建 `CPListTemplate`（播放列表，遵循锁屏隐私模式脱敏标题）与 `CPNowPlayingTemplate`（绑定上一章/下一章，与主 App 共享进度）；当强制升级生效时清空可播放项并阻断起播。

- [ ] **Step 1: 编写失败的 CarPlay 协调器测试（绑定 Review Focus #2）**
  在 `CarPlayCoordinatorTests.swift` 验证：锁屏隐私开启时播放列表项仅展示通用脱敏标题；绝不输出正文/译文字段；强制升级状态下拒绝响应车机播放点击。
- [ ] **Step 2: 运行测试确认失败**
  Run: `make generate-ios && IOS_SIM_NAME="iPhone 18 Pro" xcodebuild test -project ios/PostCommentsReader.xcodeproj -scheme PostCommentsReaderIntl -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -only-testing:FeaturesTests/CarPlayCoordinatorTests`
  Expected: FAIL。
- [ ] **Step 3: 配置 CarPlay Scene 与模板协调器**
  实现 `CarPlaySceneDelegate` 与 `CarPlayTemplateCoordinator` 并更新 `ios/project.yml` 与 Info.plist。
- [ ] **Step 4: 运行全量回归门禁**
  Run: `make generate-ios && make precheck && IOS_SIM_NAME="iPhone 18 Pro" make test-ios && node scripts/harness/run-gate.mjs --suite all`
  Expected: 全部 PASS。
- [ ] **Step 5: 提交任务产物**
  Run: `git add ios/project.yml ios/App/Info*.plist ios/App/AppShell/CarPlay ios/Tests/FeaturesTests/CarPlayCoordinatorTests.swift && git commit -m "feat(ios): add CarPlay audio templates with lock-screen privacy and force-upgrade lock"`

---

## 提审前终审与人工真机验收清单

自动化测试无法完整替代以下物理硬件与系统生态边界，须在 Wave 3 全量自动化回归绿灯后由人工在真机逐项打勾验收（对应 `docs/prd/prd-ios.md` 第 9 节验收门禁）：

- [ ] **真机卸载重装清理**：真机登录 App + 登录第三方站点 → 卸载 App → 重装冷启 → 确认直接进入介绍页且 Keychain 无残留登录态与站点 Cookie。
- [ ] **实体蓝牙耳机三击盲操**：播放至某章第 20 秒，三击耳机确认直接跳回上一章开头（不倒退）；在首章三击确认回到首章开头。
- [ ] **真机相机扫码与手电筒**：拒绝相机权限后再次点击「扫码添加」验证弹出说明并可直达系统设置；授权后扫描非链接二维码验证提示「未识别到帖子链接」并继续取景；验证手电筒开关可用。
- [ ] **StoreKit 沙盒订阅全链路**：使用 App Store Sandbox 账号完成 Free → Plus 购买、升级回流自动起播、恢复购买及「管理订阅」跳转系统页；验证订阅页仅显示剩余额度百分比与恢复日期。
- [ ] **系统通知与共享扩展跨进程交接**：开启系统通知权限，后台采集完成后确认弹出系统横幅；未登录态从 Safari 分享链接 → 打开 App 完成登录后确认自动入队；放弃登录关闭 App 后重新打开确认旧意图已丢弃。
- [ ] **两套外观与无障碍（iOS 18 & iOS 27）**：在 iOS 18 传统外观与 iOS 27 Liquid Glass 下核验浅色/深色壁纸、最大无障碍字号、「降低透明度」实色回退及 VoiceOver 全路径操作。
- [ ] **CarPlay 模拟器 / 真车联调**：启动 Xcode CarPlay 模拟器确认仅展示「正在播放」与「播放列表」，开启锁屏隐私模式后车机标题同步脱敏。
