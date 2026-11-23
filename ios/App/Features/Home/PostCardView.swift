import SharedKit
import SwiftUI

/// One post card; the same layout wherever it appears. No counters, no rankings.
struct PostCardView: View {
  let card: PostCardModel
  let actions: [PostMenuAction]
  let isExpanded: Bool
  let onToggleExpanded: () -> Void
  let onAction: (PostMenuAction) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top) {
        VStack(alignment: .leading, spacing: 4) {
          if card.isSample {
            Text(HomeCopy.sampleBadge).dsText(.badge).foregroundStyle(DSColor.primary)
          }
          Text(card.title).dsText(.cardTitle).foregroundStyle(DSColor.foreground)
          Text(card.sourceDomain).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
        }
        Spacer(minLength: 8)
        moreMenu
      }
      if card.mediaKind != .none { mediaPlaceholder }
      if let excerpt = card.excerpt { excerptBlock(excerpt) }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private var moreMenu: some View {
    Menu {
      ForEach(actions, id: \.self) { action in
        Button(
          HomeCopy.title(for: action), role: action == .delete ? .destructive : nil
        ) { onAction(action) }
      }
    } label: {
      Image(systemName: "ellipsis").frame(width: 44, height: 44)
    }
    .foregroundStyle(DSColor.foreground)
    .accessibilityLabel(HomeCopy.moreLabel)
  }

  private var mediaPlaceholder: some View {
    RoundedRectangle(cornerRadius: DSRadius.inset)
      .fill(DSColor.secondary)
      .frame(height: 140)
      .overlay(
        Image(systemName: card.mediaKind == .video ? "play.rectangle" : "photo")
          .foregroundStyle(DSColor.mutedForeground)
      )
      .accessibilityHidden(true)
  }

  private func excerptBlock(_ text: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(text).dsText(.body).foregroundStyle(DSColor.foreground)
        .lineLimit(isExpanded ? nil : 3)
      Button(isExpanded ? HomeCopy.collapse : HomeCopy.expand, action: onToggleExpanded)
        .dsText(.secondary).foregroundStyle(DSColor.primary)
        .frame(minHeight: DSButtonStyle.minHeightPt, alignment: .leading)
    }
  }
}
