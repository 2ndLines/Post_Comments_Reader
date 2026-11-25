# mistakes_ios-audio

## pattern_id: audio-parallel-transport-clocks
- 现象：点播放有时不播放，有时不能暂停，有时进度在走但没有声音（用户在模拟器里发现）。第一轮只修了渲染后端的两处症状（`bc4d2ca`、`e283be2`），评审又找出 7 个问题，最终整体重构（`6272d22`）。
- 根因：播放状态有三个互不同步的真相源：
  - `PlaybackEngine.state` 在十几个地方被直接改写；
  - `PlaybackTimelineTracker` 自带墙钟（`clockAnchorEpochMs`），每来一条语句就重启，暂停时也不例外，时长还用的是服务端声明值而不是解码后的实际长度；
  - `AVAudioPlayerNode` 只听最后一次调用。
  
  跳转、上一章和下一章只拨了墙钟，音频根本没动。系统打断和引擎配置变化没有监听。锁屏的播放速率永远是 1.0。离线朗读在暂停之后、新开一篇之后都会继续读下去。
- 措施：
  - 渲染后端成为唯一真相：`RenderTransportSnapshot` 的位置来自已渲染的采样数。
  - 引擎只保存意图、流阶段和来源模式（`PlaybackSessionModel`），对外状态一律由这两者推导，不再存储。
  - 播放/暂停的判定权收归引擎（`PlaybackToggleOutcome`）。
  - 离线朗读按代次取消；暂停时把循环挂住，而不是让它继续往下读。
  - 播放器节点饥饿后暂停，先重锚再暂停。
  - 语音回调用令牌匹配到具体的那一次 `speak`。
- 复盘：
  - 凡"进度、时长、位置"，只允许来自出声的那一层。禁止在上层另起计时器估算。
  - 测试用的假后端必须模拟"只有可听见时播放头才前进"，否则任何上层自走的时钟都测不出来。
  - 修症状之前先数一数状态有几个写入点。

## pattern_id: ios-gate-timing-flake
- 现象：预提交门禁在 iPhone 18 Pro Max 冷启动后失败了一次，复跑通过；新增的实时引擎测试在并行负载下也偶发失败过一次。
- 根因：一处测试里，等待首条语句调度的超时只有 2 秒，被并行负载耗尽，导致后续断言测的是空轨道。冷启动那次失败的根因没有查实。
- 措施：等待超时放宽到 10 秒，并用 `#require` 断言前置条件，以后失败时能直接看出原因。当前 `AudioEngineTests` 连跑 5 次全部通过。
- 复盘：依赖真实时间的测试，必须先显式确认前置状态已经达成，再断言结果。

## pattern_id: ios-format-before-commit
- 现象：预提交门禁的 `iOS Swift-Format Strict` 拦下了一次提交：新测试文件里有一行超过 100 列。
- 根因：本地自查只跑了 SwiftLint。swift-format 没有放进 PATH，需要用 `xcrun swift-format` 调用，结果漏跑。
- 措施：用 `xcrun swift-format format -i` 修正后重新提交，门禁全部通过（`6358c4a`）。
- 复盘：提交前对改动文件跑 `xcrun swift-format lint --strict`，和 SwiftLint 一起作为自查的固定步骤。
