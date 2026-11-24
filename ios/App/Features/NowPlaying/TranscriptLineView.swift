import SwiftUI

/// One host or comment line. The whole card is a button: tapping it plays from this line.
struct TranscriptLineView: View {
  let line: TranscriptLine
  let isActive: Bool
  let isSpeaking: Bool
  var showsSource = false
  let onSelect: () -> Void

  var body: some View {
    Button(action: onSelect) {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          Text(line.speaker).dsText(.secondary).fontWeight(.medium)
            .foregroundStyle(isActive ? DSColor.primary : DSColor.mutedForeground)
          if isSpeaking {
            DSSpeakingWave()
          }
        }
        if line.isImageOnly {
          Label(NowPlayingCopy.imageOnlyComment, systemImage: "photo").dsText(.input)
            .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
        } else {
          Text(line.text).dsText(.cardTitle).fontWeight(.regular).lineSpacing(5)
            .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
            .multilineTextAlignment(.leading)
          if showsSource, !line.sourceText.isEmpty {
            Text(line.sourceText).dsText(.body).foregroundStyle(DSColor.mutedForeground)
              .multilineTextAlignment(.leading)
          }
        }
      }
      .padding(.horizontal, 16).padding(.vertical, 12).frame(
        maxWidth: .infinity, alignment: .leading
      )
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      .overlay(activeRing(isActive))
      .contentShape(RoundedRectangle(cornerRadius: DSRadius.card))
    }
    .buttonStyle(.plain)
    .padding(.leading, line.isIndented ? 20 : 0)
  }
}
