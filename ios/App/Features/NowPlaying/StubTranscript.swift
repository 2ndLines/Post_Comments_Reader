import Foundation

/// Development script content until the real transcript stream is wired into the player.
enum StubTranscript {
  static let platformName = "Hacker News"
  static let chapterTitle = "跨进程文件锁的根因与替代方案"
  static let totalDurationMs = 222_000
  static let postAuthor = "mkaplan_dev"
  /// The post body is shown from the post itself; its text is filled in by the view.
  static let lines: [TranscriptLine] = [
    TranscriptLine(
      id: 0, speaker: postAuthor, text: "", role: .postBody, startMs: 0,
      sourceText:
        "Holding an open SQLite descriptor across iOS app suspension triggers system termination 0xdead10cc when an extension shares the container."
    ),
    TranscriptLine(
      id: 1, speaker: "主持人", text: "接下来进入评论区围绕单向追加信封与主进程合并入库的实测讨论。", role: .host,
      startMs: 30_000,
      sourceText:
        "Next, the comments: single-direction append envelopes merged into the store by the main process."
    ),
    TranscriptLine(
      id: 2, speaker: "ios_dev_lin",
      text: "绝对不要在分享扩展进程内打开 SQLite。应当先写入不可变临时文件，执行 fsync 刷盘后原子重命名投递至共享收件箱。",
      role: .commenter, startMs: 50_000,
      sourceText:
        "Never open SQLite inside the share extension. Write an immutable temp file, fsync it, then atomically rename it into the shared inbox."
    ),
    TranscriptLine(
      id: 3, speaker: "mkaplan_dev",
      text: "生产环境已验证这一做法。同时使用 Curve25519 公钥密封每封投递文件，还能把解密私钥严格隔离在主程序内部。",
      role: .reply, startMs: 80_000,
      sourceText:
        "Verified in production. We also seal every drop with a Curve25519 public key so the private key stays inside the main app."
    ),
    TranscriptLine(id: 4, speaker: "rustacean_lee", text: "", role: .imageOnly, startMs: 110_000),
  ]
}
