# iOS 音频引擎、流式编排与加密缓存规约（`ios/App/AudioEngine/`）

> 适用架构决策：D-B、D-I（见 [architecture-decisions.md](../../../.agents/rules/architecture-decisions.md)）；端侧通用规约见 [ios/AGENTS.md](../../AGENTS.md)；详设见 [docs/lld/ios.md](../../../docs/lld/ios.md)；跨端清洗与指纹规格见 [SPEC.md](../../../packages/canonical-spec/SPEC.md)。

## 1. 常用验证命令
- 静态与红线：`make lint-redlines && make lint-ios`
- 引擎单测：运行 `AudioEngineTests` 与 `AudioEngineTestsIntl` 双宿主测试（或执行全量 `make test-ios`）；手动执行 `xcodebuild` 须附带 `-skipPackagePluginValidation`

## 2. 播放状态、混音管线与本地加密缓存
- **并发与唯一进度真值**：`PlaybackEngine` 为 `actor`；播放进度位置的唯一权威真值是 `AudioRenderBackend` 报告的渲染位置，严禁在引擎、ViewModel 或视图中另起计时器推算。
- **统一混音与离线兜底**：外语离线兜底接入 `iOS 18` `TranslationSession`（`SystemLocalTextTranslator`）；离线朗读由 `LocalReadingCoordinator` 驱动，经 `AVSpeechSynthesizer.write` 产出 PCM 并汇入同一 `AVAudioEngine` 混音器（`AudioMixerPipeline`），与云端音频共用 AGC 与限幅链路。
- **加密音频缓存**：`EncryptedAudioCacheStore` 维护 `100 MB` LRU 本地加密缓存；所有落盘文件必须设置 `.completeUntilFirstUserAuthentication` 文件保护并标记 `isExcludedFromBackup = true`。

## 3. 完整性双断言、SSE 滑动窗口与 ADR 0011 暂缓边界
- **文本与音频双摘要校验（`IntegrityAssertionGate`）**：文本指纹严格对齐 `computeUnitHashV2`，每条音频在送入播放管线前必须同时校验文本指纹与 `audio_sha256` 双摘要，任一失配立即阻断播放。
- **低水位续拉与暂停断流（`PlaybackEngine+SlidingWindow.swift`）**：支持按低水位缓冲阈值自动续拉与暂停超时主动断开 SSE 连接；续传必须通过 `RequestHmacSigner` 发起携带 `resumeCursor`、`controllerEpoch` 与 `demandRevision` 的新签名请求。
- **SSE 暂缓迁移边界（[ADR 0011](../../../docs/adr/0011-ios-network-swift-openapi-generator.md)）**：在 ADR 0011 关于 SSE 迁入生成客户端的待决项正式拍板前，严禁改动 `SseStreamingOrchestrationClient` 的请求编码与帧解析逻辑；底层流传输复用带 `SpkiPinnedSessionDelegate` 的锁链 `URLSession`，禁止自建未锁定会话。
