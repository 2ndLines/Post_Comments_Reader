import SharedKit
import SwiftUI

/// The one post card used in 推荐, 收藏 and search. Tapping the card plays it; no counts, heat or rank.
struct PostCardView: View, Equatable {
  let card: PostCardModel
  let onSelect: () -> Void
  let onMore: () -> Void

  /// Only the card decides what this view shows. The two closures are rebuilt on every parent pass and
  /// cannot be compared, so leaving them out lets an unrelated change in the feed skip every row.
  nonisolated static func == (lhs: PostCardView, rhs: PostCardView) -> Bool {
    lhs.card == rhs.card
  }

  var body: some View {
    ZStack(alignment: .topTrailing) {
      VStack(alignment: .leading, spacing: 0) {
        Button(action: onSelect) { content }
          .buttonStyle(CardPressStyle())
          .accessibilityIdentifier("home.postCard.\(card.postId)")
        footer
      }
      if card.isSample { ribbon }
    }
    .background(DSColor.card)
    .clipShape(RoundedRectangle(cornerRadius: DSRadius.card))
    .shadow(color: .black.opacity(0.035), radius: 1, y: 1)
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(card.title).dsText(.cardTitle).foregroundStyle(DSColor.foreground)
        .lineLimit(2).multilineTextAlignment(.leading)
        .padding(.trailing, card.isSample ? 36 : 0)
      Text(card.excerpt ?? "").dsText(.body).foregroundStyle(DSColor.mutedForeground)
        .lineLimit(3).multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
  }

  private var footer: some View {
    HStack(spacing: 8) {
      Text(PlatformName.display(for: card.sourceDomain)).dsText(.caption).fontWeight(.medium)
        .foregroundStyle(DSColor.mutedForeground).lineLimit(1)
      if card.mediaKind == .image {
        Text(HomeCopy.imageAttachmentBadge).dsText(.caption)
          .foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 6).padding(.vertical, 2)
          .background(DSColor.secondary, in: Capsule())
      }
      Spacer(minLength: 8)
      Button(action: onMore) {
        Image(systemName: "ellipsis").font(.system(size: 18))
          .foregroundStyle(DSColor.mutedForeground).frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(DSPressStyle())
      .accessibilityLabel(HomeCopy.moreLabel)
      .accessibilityIdentifier("home.postCardMore.\(card.postId)")
    }
    .padding(.leading, 16).padding(.trailing, 6).frame(minHeight: 44)
  }

  /// Diagonal ribbon across the top-right corner.
  private var ribbon: some View {
    Text(HomeCopy.sampleBadge).dsText(.badge).tracking(0.5)
      .foregroundStyle(DSColor.primaryForeground)
      .frame(width: 124, height: 18).background(DSColor.primary)
      .overlay(alignment: .top) { Rectangle().fill(.white.opacity(0.85)).frame(height: 1) }
      .overlay(alignment: .bottom) { Rectangle().fill(.white.opacity(0.85)).frame(height: 1) }
      .rotationEffect(.degrees(45)).offset(x: 42, y: 6)
      .allowsHitTesting(false)
  }
}
