import SharedKit
import SwiftUI

struct SearchSheet: View {
  @ObservedObject var model: SearchViewModel
  let onPlay: (PostCardModel) -> Void
  let onMore: (PostCardModel) -> Void
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: SearchCopy.searchTitle, onClose: handleClose)
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").font(.system(size: 16))
          .foregroundStyle(DSColor.mutedForeground)
        TextField(SearchCopy.searchPlaceholder, text: $model.query)
          .dsText(.input).submitLabel(.search).autocorrectionDisabled()
          .textInputAutocapitalization(.never)
          .accessibilityIdentifier("search.queryField")
        if !model.query.isEmpty {
          Button {
            model.reset()
          } label: {
            Image(systemName: "xmark.circle.fill").font(.system(size: 16))
              .foregroundStyle(DSColor.mutedForeground)
              .frame(width: 44, height: 44).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(String(appLocalized: "清空搜索"))
          .accessibilityIdentifier("search.clearButton")
        }
      }
      .padding(.leading, 12).padding(.trailing, model.query.isEmpty ? 12 : 0).frame(height: 44)
      .background(DSColor.secondary, in: RoundedRectangle(cornerRadius: DSRadius.small))
      .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
      ScrollView { content.padding(.horizontal, 16).padding(.bottom, 40) }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.large])
    .onDisappear { model.reset() }
    // A new query cancels the previous task, so a slow earlier search cannot overwrite a newer one.
    .task(id: model.query) {
      if !model.query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
      guard !Task.isCancelled else { return }
      await model.runSearch()
    }
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .idle: DSEmptyState(title: SearchCopy.searchIdle)
    case .empty:
      DSEmptyState(systemImage: "magnifyingglass", title: SearchCopy.searchEmpty)
    case .results(let cards):
      VStack(alignment: .leading, spacing: 20) {
        section(SearchCopy.ownSection, cards.filter { $0.isFavorite && !$0.isSample })
        section(SearchCopy.recommendedSection, cards.filter { !$0.isFavorite || $0.isSample })
      }
      .padding(.top, 8)
    }
  }

  @ViewBuilder private func section(_ title: String, _ cards: [PostCardModel]) -> some View {
    if !cards.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 4)
        ForEach(cards) { card in
          PostCardView(card: card, onSelect: { onPlay(card) }, onMore: { onMore(card) })
            .equatable()
        }
      }
    }
  }

  private func handleClose() {
    model.reset()
    onClose()
  }
}
