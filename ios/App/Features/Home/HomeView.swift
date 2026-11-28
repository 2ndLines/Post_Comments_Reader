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
  /// Offline and runtime service-flag banners displayed at the top of the feed (`IOS-OFF-04..06`).
  var serviceStatus = HomeServiceStatus()
  @State private var listPassesBottomEdge = true

  var body: some View {
    ZStack(alignment: .bottomTrailing) {
      DSColor.background.ignoresSafeArea()
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          ServiceStatusBannerView(status: serviceStatus)
          content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 120)
        .animation(.easeOut(duration: 0.2), value: serviceStatus)
      }
      .accessibilityIdentifier("home.scrollView")
      .immersiveTopBar { header.padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 4) }
      .refreshable { await model.refresh() }
      .modifier(
        BottomOverflowReader(contentBottomPaddingPt: 120, isOverflowing: $listPassesBottomEdge)
      )
      .overlay(alignment: .bottom) {
        // Fade only while cards actually run under the bottom edge (mini player or home
        // indicator); drawn below the add button so the button itself stays crisp.
        if listPassesBottomEdge {
          if isMiniPlayerVisible {
            DSEdgeFade(height: 48)
          } else {
            DSEdgeFade(height: 56).ignoresSafeArea(edges: .bottom)
          }
        }
      }
      .animation(.easeOut(duration: 0.2), value: listPassesBottomEdge)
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
        .accessibilityIdentifier("home.searchButton")
      DSIconButton(
        systemName: "bell", label: SearchCopy.noticesLabel, hasBadge: model.hasUnreadNotices,
        action: onNotices
      )
      .accessibilityIdentifier("home.noticesButton")
      Menu {
        Button(action: onSettings) { Label(SettingsCopy.title, systemImage: "gearshape") }
      } label: {
        Image(systemName: "ellipsis").font(.system(size: 17)).foregroundStyle(DSColor.foreground)
          .frame(width: 44, height: 44)
          .dsGlass(in: Circle(), isInteractive: true, fallback: DSColor.card)
      }
      .accessibilityLabel(HomeCopy.moreLabel)
      .accessibilityIdentifier("home.moreButton")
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
    .accessibilityIdentifier(tab == .recommended ? "home.tab.recommended" : "home.tab.favorites")
  }

  private var addButton: some View {
    Button(action: onAdd) {
      Image(systemName: "plus").font(.system(size: 24, weight: .semibold))
        .foregroundStyle(DSColor.primaryForeground).frame(width: 56, height: 56)
        .dsGlass(
          in: Circle(), tint: DSColor.primary, isInteractive: true, fallback: DSColor.primary
        )
        .shadow(color: DSColor.primary.opacity(0.35), radius: 14, y: 8)
        .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
    }
    .buttonStyle(DSPressStyle())
    .padding(.trailing, 16).padding(.bottom, isMiniPlayerVisible ? 16 : 24)
    .accessibilityLabel(HomeCopy.addLabel)
    .accessibilityIdentifier("home.addButton")
  }

  // MARK: Content

  @ViewBuilder private var content: some View {
    switch model.phase {
    case .loading:
      DSEmptyState(title: HomeCopy.loadingFeed, isLoading: true)
    case .failed:
      DSEmptyState(
        systemImage: "icloud.slash", title: HomeCopy.loadFailed, actionTitle: HomeCopy.retry
      ) { Task { await model.load() } }
    case .loaded where model.isEmpty && model.tab == .recommended:
      DSEmptyState(
        systemImage: "sparkles", title: HomeCopy.emptyRecommended, actionTitle: HomeCopy.addLabel,
        action: onAdd, topInset: 160)
    case .loaded where model.isEmpty:
      DSEmptyState(systemImage: "star", title: HomeCopy.emptyFavorites, topInset: 160)
    case .loaded:
      LazyVStack(spacing: 12) {
        ForEach(model.posts) { card in
          PostCardView(
            card: card, onSelect: { Task { await model.playNow(card) } },
            onMore: { Task { await model.openActions(for: card) } }
          )
          .equatable()
        }
      }
    }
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
