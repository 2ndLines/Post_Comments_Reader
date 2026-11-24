import Foundation
import SharedKit

/// How the current post is read aloud in 播放选项.
enum ReadingMode: String, CaseIterable, Sendable, Equatable {
  case auto
  case translated
  case original

  var title: String {
    switch self {
    case .auto: return String(appLocalized: "自动")
    case .translated: return String(appLocalized: "译文")
    case .original: return String(appLocalized: "原文")
    }
  }
}

/// One selectable block of the player's script: the post body, or a host/comment line.
struct TranscriptLine: Identifiable, Equatable {
  enum Role: Equatable { case postBody, host, commenter, reply, imageOnly }
  let id: Int
  let speaker: String
  let text: String
  let role: Role
  /// Where this line starts in the audio.
  let startMs: Int
  /// The untranslated source text, shown under the translation by 翻译.
  var sourceText = ""

  var isImageOnly: Bool { role == .imageOnly }
  var isIndented: Bool { role == .reply }
}

extension TranscriptLine {
  init(entry: PlaybackTranscriptEntry) {
    let mappedRole: Role =
      switch entry.role {
      case .postBody: .postBody
      case .host: .host
      case .commenter: .commenter
      case .reply: .reply
      case .imageOnly: .imageOnly
      }
    self.init(
      id: entry.id, speaker: entry.speaker, text: entry.text, role: mappedRole,
      startMs: entry.startMs, sourceText: entry.sourceText)
  }
}
