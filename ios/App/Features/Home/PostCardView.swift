import SharedKit
import SwiftUI

/// The one post card used in 推荐, 收藏 and search. Tapping the card plays it; no counts, heat or rank.
struct PostCardView: View {
  let card: PostCardModel
  let onSelect: () -> Void
  let onMore: () -> Void

  var body: some View {
    ZStack(alignment: .topTrailing) {
      VStack(alignment: .leading, spacing: 0) {
        Button(action: onSelect) { content }.buttonStyle(CardPressStyle())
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
      HStack(alignment: .top, spacing: 12) {
        Text(card.excerpt ?? "").dsText(.body).foregroundStyle(DSColor.mutedForeground)
          .lineLimit(3).multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
        if card.mediaKind != .none { PostThumbnail(kind: card.mediaKind) }
      }
    }
    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
  }

  private var footer: some View {
    HStack {
      Text(PlatformName.display(for: card.sourceDomain)).dsText(.caption).fontWeight(.medium)
        .foregroundStyle(DSColor.mutedForeground).lineLimit(1)
      Spacer(minLength: 8)
      Button(action: onMore) {
        Image(systemName: "ellipsis").font(.system(size: 18))
          .foregroundStyle(DSColor.mutedForeground).frame(width: 44, height: 44)
      }
      .buttonStyle(DSPressStyle())
      .accessibilityLabel(HomeCopy.moreLabel)
    }
    .padding(.leading, 16).padding(.trailing, 6).frame(minHeight: 44)
  }

  /// Diagonal ribbon across the top-right corner.
  private var ribbon: some View {
    Text(HomeCopy.sampleBadge).dsText(.badge).tracking(0.5)
      .foregroundStyle(DSColor.primaryForeground)
      .frame(width: 124, height: 18).background(DSColor.primary)
      .rotationEffect(.degrees(45)).offset(x: 34, y: 14)
      .allowsHitTesting(false)
  }
}

private struct CardPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      configuration.isPressed ? DSColor.secondary.opacity(0.4) : .clear)
  }
}

/// Stand-in for the post's first image or video poster, 80x60.
struct PostThumbnail: View {
  let kind: PostMediaKind
  var width: CGFloat = 80
  var height: CGFloat = 60

  var body: some View {
    RoundedRectangle(cornerRadius: DSRadius.small)
      .fill(
        LinearGradient(
          colors: [DSColor.primary.opacity(0.85), DSColor.primary.opacity(0.35)],
          startPoint: .topLeading, endPoint: .bottomTrailing)
      )
      .frame(width: width, height: height)
      .overlay {
        if kind == .video {
          Image(systemName: "play.fill").font(.system(size: 13)).foregroundStyle(.white)
            .frame(width: 28, height: 28).background(.black.opacity(0.45), in: Circle())
        } else {
          Image(systemName: "photo").foregroundStyle(.white.opacity(0.85))
        }
      }
      .accessibilityHidden(true)
  }
}

/// Display names for known source domains; unknown ones show the bare domain.
enum PlatformName {
  static func display(for domain: String) -> String {
    switch domain {
    case "news.ycombinator.com": return "Hacker News"
    case "v2ex.com": return "V2EX"
    case "lobste.rs": return "Lobsters"
    case "forum.rust-ge.org": return "Rust 社区"
    case "linux.do": return "LINUX DO"
    default: return domain
    }
  }
}
