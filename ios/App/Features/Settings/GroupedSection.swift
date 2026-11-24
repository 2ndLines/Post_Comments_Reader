import SwiftUI

/// Rounded white group with an optional heading above and footnote below (prototype `GroupedSection`).
struct GroupedSection<Content: View>: View {
  var title: String?
  var footer: String?
  @ViewBuilder let content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let title {
        Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 16)
      }
      VStack(spacing: 0) { content() }
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      if let footer {
        Text(footer).dsText(.caption).foregroundStyle(DSColor.mutedForeground).padding(
          .horizontal, 16)
      }
    }
  }
}
