import SwiftUI

struct VoicesArt: View {
  private let rows = [
    (String(appLocalized: "原帖作者"), false), (String(appLocalized: "评论者 A"), true),
    (String(appLocalized: "评论者 B"), false),
  ]

  var body: some View {
    VStack(spacing: 8) {
      ForEach(rows, id: \.0) { name, isSpeaking in
        HStack(spacing: 10) {
          Text(String(name.suffix(1))).dsText(.secondary).fontWeight(.semibold)
            .foregroundStyle(DSColor.foreground).frame(width: 28, height: 28)
            .background(DSColor.secondary, in: Circle())
          Text(name).dsText(.body).fontWeight(.medium)
            .foregroundStyle(isSpeaking ? DSColor.primary : DSColor.mutedForeground)
          Spacer()
          if isSpeaking { DSSpeakingWave() }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
        .overlay(
          RoundedRectangle(cornerRadius: DSRadius.inset)
            .strokeBorder(isSpeaking ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5))
      }
    }
  }
}
