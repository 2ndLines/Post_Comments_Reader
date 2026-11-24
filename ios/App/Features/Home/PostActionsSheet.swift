import SharedKit
import SwiftUI

/// The card's 更多 sheet: queue, original, play now; 删除 only for a card in 收藏.
struct PostActionsSheet: View {
  let card: PostCardModel
  let actions: [PostMenuAction]
  let isQueued: Bool
  let onAction: (PostMenuAction) -> Void
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      ZStack {
        Text(card.title).dsText(.barTitle).foregroundStyle(DSColor.foreground).lineLimit(1)
          .padding(.horizontal, 64)
        HStack {
          Spacer()
          DSIconButton(systemName: "xmark", label: String(appLocalized: "关闭"), action: onClose)
        }
        .padding(.trailing, 16)
      }
      .padding(.top, 12).frame(minHeight: 60)
      VStack(spacing: 12) {
        group(actions.filter { $0 != .delete })
        if actions.contains(.delete) { group([.delete]) }
      }
      .padding(.horizontal, 16).padding(.top, 8)
      Spacer()
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.height(actions.contains(.delete) ? 420 : 380)])
  }

  private func group(_ items: [PostMenuAction]) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element) { index, action in
        if index > 0 { Divider().padding(.leading, 48) }
        row(action)
      }
    }
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private func row(_ action: PostMenuAction) -> some View {
    let disabled = action == .addToPlaylist && isQueued
    return Button {
      onAction(action)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: Self.symbol(action, isFavorite: card.isFavorite)).frame(width: 20)
        Text(title(action)).dsText(.input)
        Spacer()
      }
      .foregroundStyle(
        action == .delete
          ? DSColor.destructive : (disabled ? DSColor.mutedForeground : DSColor.foreground)
      )
      .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
    }
    .buttonStyle(.plain).disabled(disabled)
  }

  private func title(_ action: PostMenuAction) -> String {
    if action == .addToPlaylist && isQueued { return HomeCopy.alreadyQueued }
    return HomeCopy.title(for: action, isFavorite: card.isFavorite)
  }

  private static func symbol(_ action: PostMenuAction, isFavorite: Bool) -> String {
    switch action {
    case .addToPlaylist: return "text.append"
    case .playNext: return "text.insert"
    case .toggleFavorite: return isFavorite ? "star.slash" : "star"
    case .viewOriginal: return "arrow.up.right.square"
    case .playNow: return "play"
    case .delete: return "trash"
    }
  }
}
