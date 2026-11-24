import Foundation

/// One line of the player's script view.
struct TranscriptLine: Identifiable, Equatable {
  enum Role: Equatable { case host, commenter, reply }
  let id: Int
  let speaker: String
  let text: String
  let role: Role
}

/// Development script content until the real transcript stream is wired into the player.
enum StubTranscript {
  static let platformName = "Hacker News"
  static let chapterTitle = "跨进程文件锁的根因与替代方案"
  static let totalDurationMs = 222_000
  static let lines: [TranscriptLine] = [
    TranscriptLine(id: 0, speaker: "主持人", text: "接下来进入评论区围绕单向追加信封与主进程合并入库的实测讨论。", role: .host),
    TranscriptLine(
      id: 1, speaker: "ios_dev_lin",
      text: "绝对不要在分享扩展进程内打开 SQLite。应当先写入不可变临时文件，执行 fsync 刷盘后原子重命名投递至共享收件箱。",
      role: .commenter),
    TranscriptLine(
      id: 2, speaker: "mkaplan_dev",
      text: "生产环境已验证这一做法。同时使用 Curve25519 公钥密封每封投递文件，还能把解密私钥严格隔离在主程序内部。",
      role: .reply),
  ]
}
