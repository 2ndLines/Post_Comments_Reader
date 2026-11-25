import SwiftUI

/// One host or comment line. The card is a button: tapping it plays from this line.
/// Text over `TextFold.limitChars` folds behind 展开全文.
struct TranscriptLineView: View {
  let line: TranscriptLine
  let isActive: Bool
  let isSpeaking: Bool
  /// Tapped, but its audio is still being synthesized: a spinner stands in for the wave.
  var isAwaitingAudio = false
  var showsSource = false
  let onSelect: () -> Void
  @State private var isExpanded = false

  private var isLong: Bool { !line.isImageOnly && TextFold.isLong(line.text) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button(action: onSelect) { content }.buttonStyle(.plain)
      if isLong { TextFoldToggle(isExpanded: $isExpanded) }
    }
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(activeRing(isActive))
    .modifier(FoldWhenScrolledAbove(isExpanded: $isExpanded))
    .padding(.leading, line.isIndented ? 20 : 0)
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Text(line.speaker).dsText(.secondary).fontWeight(.medium)
          .foregroundStyle(isActive ? DSColor.primary : DSColor.mutedForeground)
        SpeakingStatusMark(isSpeaking: isSpeaking, isAwaitingAudio: isAwaitingAudio)
      }
      if line.isImageOnly {
        Label(NowPlayingCopy.imageOnlyComment, systemImage: "photo").dsText(.input)
          .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
      } else {
        Text(TextFold.displayed(line.text, isExpanded: isExpanded)).dsText(.cardTitle)
          .fontWeight(.regular).lineSpacing(5)
          .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
          .multilineTextAlignment(.leading)
        if showsSource, !line.sourceText.isEmpty {
          Text(TextFold.displayed(line.sourceText, isExpanded: isExpanded)).dsText(.body)
            .foregroundStyle(DSColor.mutedForeground)
            .multilineTextAlignment(.leading)
        }
      }
    }
    .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, isLong ? 0 : 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
  }
}
