import SwiftUI

/// The post body: avatar and author, text over `TextFold.limitChars` folded, 展开全文 and 查看原帖.
/// The whole block is one button: tapping it plays from the start of the post.
struct PostBodyBlockView: View {
  let author: String
  let text: String
  let isActive: Bool
  let isSpeaking: Bool
  var isAwaitingAudio = false
  var sourceText = ""
  var showsSource = false
  let onSelect: () -> Void
  let onOpenOriginal: (() -> Void)?
  @State private var isExpanded = false

  private var isLong: Bool { TextFold.isLong(text) }

  var body: some View {
    ZStack(alignment: .topTrailing) {
      VStack(alignment: .leading, spacing: 0) {
        Button(action: onSelect) { content }.buttonStyle(.plain)
        if isLong { TextFoldToggle(isExpanded: $isExpanded) }
      }
      if let onOpenOriginal {
        Button(action: onOpenOriginal) {
          Text(NowPlayingCopy.viewOriginalPost).dsText(.secondary).fontWeight(.medium)
            .foregroundStyle(DSColor.primary).padding(.horizontal, 12).frame(height: 32)
            .background(DSColor.primary.opacity(0.1), in: Capsule())
        }
        .buttonStyle(.plain).padding(.top, 12).padding(.trailing, 12)
      }
    }
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(activeRing(isActive))
    .modifier(FoldWhenScrolledAbove(isExpanded: $isExpanded))
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        Text(String(author.prefix(1)).uppercased()).dsText(.secondary).fontWeight(.semibold)
          .foregroundStyle(DSColor.foreground).frame(width: 32, height: 32)
          .background(DSColor.secondary, in: Circle())
        Text(author).dsText(.listRow).fontWeight(.semibold)
          .foregroundStyle(isActive ? DSColor.primary : DSColor.foreground).lineLimit(1)
        SpeakingStatusMark(isSpeaking: isSpeaking, isAwaitingAudio: isAwaitingAudio)
      }
      .padding(.trailing, 88)
      Text(TextFold.displayed(text, isExpanded: isExpanded)).dsText(.cardTitle)
        .fontWeight(.regular).lineSpacing(5)
        .foregroundStyle(DSColor.foreground)
        .multilineTextAlignment(.leading)
      if showsSource, !sourceText.isEmpty {
        Text(TextFold.displayed(sourceText, isExpanded: isExpanded)).dsText(.body).foregroundStyle(
          DSColor.mutedForeground
        )
        .multilineTextAlignment(.leading)
      }
    }
    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, isLong ? 4 : 16)
    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
  }
}
