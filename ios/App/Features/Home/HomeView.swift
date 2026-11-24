import SharedKit
import SwiftUI

struct HomeView: View {
  @ObservedObject var model: HomeViewModel
  var onAdd: () -> Void = {}
  var onSettings: () -> Void = {}
  var onSearch: () -> Void = {}
  var onNotices: () -> Void = {}

  var body: some View {
    ZStack {
      DSColor.background.ignoresSafeArea()
      VStack(alignment: .leading, spacing: 0) {
        tabs.padding(.horizontal, 20).padding(.top, 8)
        content
      }
    }
    .task { await model.load() }
    .sheet(
      isPresented: Binding(
        get: { model.pendingGate != nil },
        set: { if !$0 { Task { await model.resolveGate(.cancel) } } })
    ) {
      if let options = model.pendingGate?.options {
        QuotaGateSheet(options: options) { choice in Task { await model.resolveGate(choice) } }
      }
    }
    .confirmationDialog(
      HomeCopy.deleteTitle,
      isPresented: Binding(
        get: { model.pendingDelete != nil }, set: { if !$0 { model.cancelDelete() } }),
      titleVisibility: .visible
    ) {
      Button(HomeCopy.deleteConfirm, role: .destructive) { Task { await model.confirmDelete() } }
      Button(HomeCopy.deleteCancel, role: .cancel) { model.cancelDelete() }
    }
  }

  private var tabs: some View {
    HStack(spacing: 20) {
      tabButton(.recommended, HomeCopy.recommendedTab)
      tabButton(.favorites, HomeCopy.favoritesTab)
      Spacer()
      Button(action: onSearch) { Image(systemName: "magnifyingglass").frame(width: 44, height: 44) }
        .buttonStyle(.plain).background(DSColor.card, in: Circle())
        .accessibilityLabel(SearchCopy.searchLabel)
      Button(action: onNotices) { Image(systemName: "bell").frame(width: 44, height: 44) }
        .buttonStyle(.plain).background(DSColor.card, in: Circle())
        .accessibilityLabel(SearchCopy.noticesLabel)
      Button(action: onSettings) { Image(systemName: "gearshape").frame(width: 44, height: 44) }
        .buttonStyle(.plain).background(DSColor.card, in: Circle())
        .accessibilityLabel(SettingsCopy.title)
      Button(action: onAdd) { Image(systemName: "plus").frame(width: 44, height: 44) }
        .buttonStyle(.plain).background(DSColor.card, in: Circle())
        .accessibilityLabel(HomeCopy.addLabel)
    }
  }

  private func tabButton(_ tab: HomeFeedTab, _ title: String) -> some View {
    Button {
      Task { await model.select(tab) }
    } label: {
      Text(title).dsText(.homeTab)
        .foregroundStyle(model.tab == tab ? DSColor.foreground : DSColor.mutedForeground)
        .frame(minHeight: DSButtonStyle.minHeightPt)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(model.tab == tab ? .isSelected : [])
  }

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .loading:
      ProgressView(HomeCopy.loading).frame(maxWidth: .infinity, maxHeight: .infinity)
    case .failed:
      message(HomeCopy.loadFailed, hint: nil)
    case .loaded where model.isEmpty:
      message(
        model.tab == .recommended ? HomeCopy.emptyRecommended : HomeCopy.emptyFavorites,
        hint: model.tab == .favorites ? HomeCopy.emptyFavoritesHint : nil)
    case .loaded:
      ScrollView {
        LazyVStack(spacing: 12) {
          ForEach(model.posts) { card in
            PostCardView(
              card: card, actions: model.menuActions(for: card),
              isExpanded: model.expandedPostIds.contains(card.postId),
              onToggleExpanded: { model.toggleExpanded(card) },
              onAction: { action in Task { await model.perform(action, on: card) } })
          }
        }
        .padding(20)
      }
    }
  }

  private func message(_ text: String, hint: String?) -> some View {
    VStack(spacing: 6) {
      Text(text).dsText(.barTitle).foregroundStyle(DSColor.foreground)
      if let hint { Text(hint).dsText(.body).foregroundStyle(DSColor.mutedForeground) }
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
