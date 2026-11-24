import SharedKit
import SwiftUI

struct SearchSheet: View {
  @ObservedObject var model: SearchViewModel
  @ObservedObject var home: HomeViewModel
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 12) {
      DSSheetHeader(title: SearchCopy.searchTitle, onClose: onClose)
      TextField(SearchCopy.searchPlaceholder, text: $model.query)
        .dsText(.input).submitLabel(.search)
        .onSubmit { Task { await model.runSearch() } }
        .padding(.horizontal, 16).frame(minHeight: 48)
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.small))
        .padding(.horizontal, 20)
      content
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.large])
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .idle: placeholder(SearchCopy.searchIdle)
    case .empty: placeholder(SearchCopy.searchEmpty)
    case .results(let cards):
      ScrollView {
        LazyVStack(spacing: 12) {
          ForEach(cards) { card in
            PostCardView(
              card: card, actions: PostMenuAction.actions(in: .recommended),
              isExpanded: home.expandedPostIds.contains(card.postId),
              onToggleExpanded: { home.toggleExpanded(card) },
              onAction: { action in Task { await home.perform(action, on: card) } })
          }
        }
        .padding(20)
      }
    }
  }

  private func placeholder(_ text: String) -> some View {
    Text(text).dsText(.body).foregroundStyle(DSColor.mutedForeground)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

struct NoticesSheet: View {
  @ObservedObject var model: NoticesViewModel
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 12) {
      DSSheetHeader(title: SearchCopy.noticesTitle, onClose: onClose)
      if model.isEmpty {
        Text(SearchCopy.noticesEmpty).dsText(.body).foregroundStyle(DSColor.mutedForeground)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        List(model.notices) { notice in
          Button {
            Task { await model.markRead(notice) }
          } label: {
            Text(SearchCopy.text(for: notice.kind, domain: notice.relatedDomain))
              .dsText(.listRow)
              .foregroundStyle(notice.isRead ? DSColor.mutedForeground : DSColor.foreground)
          }
        }
        .scrollContentBackground(.hidden)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .presentationDetents([.medium, .large])
  }
}
