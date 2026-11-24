import SharedKit
import SwiftUI

struct HomeView: View {
  @ObservedObject var model: HomeViewModel
  var onAdd: () -> Void = {}
  var onSettings: () -> Void = {}
  var onSearch: () -> Void = {}
  var onNotices: () -> Void = {}
  /// True while the mini player is showing, so the add button sits above it.
  var isMiniPlayerVisible = false

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      DSColor.background.ignoresSafeArea()
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          header
          content
        }
        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 120)
      }
      addButton
    }
    .task { await model.load() }
    .sheet(item: sheetBinding) { sheet in
      switch sheet {
      case .actions(let card):
        PostActionsSheet(
          card: card, actions: model.menuActions(for: card),
          isQueued: model.queuedPostIds.contains(card.postId),
          onAction: { action in Task { await model.perform(action, on: card) } },
          onClose: { model.closeActions() })
      case .gate(let options):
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

  // MARK: Header

  private var header: some View {
    HStack(alignment: .center, spacing: 6) {
      HStack(spacing: 16) {
        tabButton(.recommended, HomeCopy.recommendedTab)
        tabButton(.favorites, HomeCopy.favoritesTab)
      }
      Spacer(minLength: 8)
      DSIconButton(systemName: "magnifyingglass", label: SearchCopy.searchLabel, action: onSearch)
      DSIconButton(
        systemName: "bell", label: SearchCopy.noticesLabel, hasBadge: model.hasUnreadNotices,
        action: onNotices)
      Menu {
        Button(action: onSettings) { Label(SettingsCopy.title, systemImage: "gearshape") }
      } label: {
        Image(systemName: "ellipsis").font(.system(size: 17)).foregroundStyle(DSColor.foreground)
          .frame(width: 44, height: 44).background(DSColor.card, in: Circle())
          .shadow(color: .black.opacity(0.06), radius: 6, y: 1)
      }
      .accessibilityLabel(HomeCopy.moreLabel)
    }
  }

  private func tabButton(_ tab: HomeFeedTab, _ title: String) -> some View {
    Button {
      Task { await model.select(tab) }
    } label: {
      Text(title).dsText(.homeTab).fixedSize()
        .foregroundStyle(
          model.tab == tab ? DSColor.foreground : DSColor.mutedForeground.opacity(0.6)
        )
        .frame(minHeight: DSButtonStyle.minHeightPt)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(model.tab == tab ? .isSelected : [])
  }

  private var addButton: some View {
    Button(action: onAdd) {
      Image(systemName: "plus").font(.system(size: 24, weight: .semibold))
        .foregroundStyle(DSColor.primaryForeground).frame(width: 56, height: 56)
        .background(DSColor.primary, in: Circle())
        .shadow(color: .black.opacity(0.2), radius: 8, y: 3)
    }
    .buttonStyle(DSPressStyle())
    .padding(.trailing, 16).padding(.bottom, isMiniPlayerVisible ? 88 : 24)
    .accessibilityLabel(HomeCopy.addLabel)
  }

  // MARK: Content

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .loading:
      ProgressView(HomeCopy.loading).frame(maxWidth: .infinity).padding(.top, 80)
    case .failed:
      message(HomeCopy.loadFailed, hint: nil)
    case .loaded where model.isEmpty:
      message(
        model.tab == .recommended ? HomeCopy.emptyRecommended : HomeCopy.emptyFavorites,
        hint: model.tab == .favorites ? HomeCopy.emptyFavoritesHint : nil)
    case .loaded:
      LazyVStack(spacing: 12) {
        ForEach(model.posts) { card in
          PostCardView(
            card: card, onSelect: { Task { await model.playNow(card) } },
            onMore: { Task { await model.openActions(for: card) } })
        }
      }
    }
  }

  private func message(_ text: String, hint: String?) -> some View {
    VStack(spacing: 6) {
      Text(text).dsText(.barTitle).foregroundStyle(DSColor.foreground)
      if let hint { Text(hint).dsText(.body).foregroundStyle(DSColor.mutedForeground) }
    }
    .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 80)
  }

  // MARK: Sheet bindings

  private var sheetBinding: Binding<HomeSheet?> {
    Binding(
      get: {
        if let gate = model.pendingGate { return .gate(gate.options) }
        return model.actionTarget.map { .actions($0) }
      },
      set: { value in
        guard value == nil else { return }
        if model.pendingGate != nil {
          Task { await model.resolveGate(.cancel) }
        } else {
          model.closeActions()
        }
      })
  }
}

/// The one sheet the home screen shows at a time.
private enum HomeSheet: Identifiable, Equatable {
  case actions(PostCardModel)
  case gate(QuotaGateOptions)

  var id: String {
    switch self {
    case .actions(let card): return "actions-\(card.postId)"
    case .gate: return "quota-gate"
    }
  }
}
