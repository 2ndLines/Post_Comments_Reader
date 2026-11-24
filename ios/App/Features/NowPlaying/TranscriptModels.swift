import Foundation

/// One selectable block of the player's script: the post body, or a host/comment line.
struct TranscriptLine: Identifiable, Equatable {
  enum Role: Equatable { case postBody, host, commenter, reply, imageOnly }
  let id: Int
  let speaker: String
  let text: String
  let role: Role
  /// Where this line starts in the audio.
  let startMs: Int
  /// The untranslated source text, shown under the translation by 翻译. Stub data for now.
  var sourceText = ""

  var isImageOnly: Bool { role == .imageOnly }
  var isIndented: Bool { role == .reply }
}
