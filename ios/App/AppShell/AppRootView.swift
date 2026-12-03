import Combine
import SharedKit
import SwiftUI

public struct AppRootView: View {
  @State var model: AppRootModel
  @Environment(\.scenePhase) private var scenePhase
  /// Keeps the mini player in step with the playback core while no player screen is open.
  private let playbackTicker = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()

  public init(model: AppRootModel) {
    _model = State(initialValue: model)
  }

  public var body: some View {
    Group {
      if model.isForceUpgradeRequired {
        ForceUpgradeOverlayView(
          appStoreURL: model.forceUpgradeAppStoreURL ?? ForceUpgradeOverlayView.fallbackAppStoreURL
        )
      } else {
        switch model.phase {
        case .none:
          DSColor.background.ignoresSafeArea()
        case .some(let phase) where phase.isSignedIn:
          mainInterface
        case .some:
          AuthFlowView(model: model.signIn).id(language)
        }
      }
    }
    .alert(
      String(appLocalized: "发现新版本"),
      isPresented: Binding(
        get: { model.recommendedUpgradeVersion != nil && !model.isForceUpgradeRequired },
        set: { if !$0 { model.recommendedUpgradeVersion = nil } }
      )
    ) {
      Button(String(appLocalized: "前往更新")) {
        if let url = URL(string: "https://apps.apple.com/app/id0000000000") {
          UIApplication.shared.open(url)
        }
        model.recommendedUpgradeVersion = nil
      }
      Button(String(appLocalized: "稍后再说"), role: .cancel) {
        model.recommendedUpgradeVersion = nil
      }
    } message: {
      Text(String(appLocalized: "建议更新至 \(model.recommendedUpgradeVersion ?? "") 以获得更稳定体验。"))
    }
    .environment(\.locale, AppLocalization.locale)
    .environment(\.layoutDirection, AppLocalization.layoutDirection)
    .task { await model.start() }
    .task { await model.notices.refresh() }
    .onOpenURL { url in
      Task { await model.handleIncomingURL(url) }
    }
    .onChange(of: scenePhase) { _, newPhase in
      Task {
        if newPhase == .background {
          await model.browser.handleDidEnterBackground()
          await model.handleDidEnterBackground()
        }
        if newPhase != .inactive {
          await model.siteGated.foregroundScreenChanged(isActive: newPhase == .active)
        }
        if newPhase == .active {
          await model.handleDidBecomeActive()
        }
      }
    }
  }

  /// Changing the language rebuilds each screen so every string is looked up again.
  private var language: AppLanguage { model.settings.preferences.appLanguage }

  private var mainInterface: some View {
    HomeView(
      model: model.home, onAdd: { model.sheet = .addLink },
      onSettings: {
        model.pendingSettingsSection = nil
        model.cover = .settings
      },
      onSearch: { model.sheet = .search }, onNotices: { model.sheet = .notices },
      isMiniPlayerVisible: model.nowPlaying.activePostId != nil,
      serviceStatus: model.homeServiceStatus
    )
    .safeAreaInset(edge: .bottom) {
      if let activePostId = model.nowPlaying.activePostId {
        MiniPlayerBar(
          model: model.nowPlaying,
          title: model.postTitle(forPostId: activePostId),
          onOpen: { model.sheet = .nowPlaying })
      }
    }
    .id(language)
    .onReceive(playbackTicker) { _ in Task { await model.nowPlaying.refresh() } }
    .sheet(item: sheetBinding) { sheet in sheetContent(sheet).id(language) }
    .fullScreenCover(item: coverBinding) { cover in
      switch cover {
      case .settings:
        settingsCoverView.id(language)
      case .browser:
        InAppBrowserView(model: model.browser).id(language)
      case .nowPlaying:
        nowPlayingView.id(language)
      }
    }
    .onAppear { AppearanceOverride.apply(model.settings.preferredColorScheme) }
    .onChange(of: model.settings.preferredColorScheme) { _, scheme in
      AppearanceOverride.apply(scheme)
    }
  }

  private var settingsCoverView: some View {
    SettingsView(
      model: model.settings,
      onClose: {
        model.pendingSettingsSection = nil
        model.cover = nil
      },
      v14Hooks: model.v14,
      initialSection: model.pendingSettingsSection,
      recentTaskIds: model.recentFeedbackTaskIds()
    )
  }

  private var coverBinding: Binding<RootCover?> {
    Binding(
      get: {
        if model.sheet == .nowPlaying { return .nowPlaying }
        if model.browser.isOpen { return .browser }
        return model.cover
      },
      set: { value in
        guard value == nil else { return }
        if model.sheet == .nowPlaying {
          model.sheet = nil
        } else if model.browser.isOpen {
          Task { await model.browser.close() }
        } else {
          model.pendingSettingsSection = nil
          model.cover = nil
        }
      })
  }

  /// The player is a full-screen cover, so the sheet slot never presents it.
  private var sheetBinding: Binding<RootSheet?> {
    Binding(
      get: { model.sheet == .nowPlaying ? nil : model.sheet },
      set: { model.sheet = $0 })
  }

  private var nowPlayingView: some View {
    let activeRegion = model.settings.summary?.homeRegion ?? RegionBundleProfile.resolveHomeRegion()
    return NowPlayingView(
      model: model.nowPlaying,
      postTitle: model.postTitle(forPostId: model.nowPlaying.activePostId),
      postBody: model.postBody(forPostId: model.nowPlaying.activePostId),
      postSourceDomain: model.postSourceDomain(forPostId: model.nowPlaying.activePostId),
      onClose: { model.sheet = nil }, playlist: model.playlist,
      onPlayPost: { card in Task { await model.home.playNow(card) } },
      onAddLink: { model.sheet = .addLink },
      onOpenOriginal: { model.openOriginalOfPlayingPost() }, browser: model.browser,
      regionCode: activeRegion,
      onSubmitComplaint: model.v14.complaintService.map { svc in
        { category, taskId, description in
          try await svc.submitComplaint(
            category: category, taskId: taskId, description: description)
        }
      },
      onLoadComplaints: model.v14.complaintService.map { svc in
        { try await svc.listComplaints() }
      })
  }

  @ViewBuilder private func sheetContent(_ sheet: RootSheet) -> some View {
    let close = { model.sheet = nil }
    switch sheet {
    case .nowPlaying: EmptyView()
    case .search:
      SearchSheet(
        model: model.search,
        onPlay: { card in Task { await model.home.playNow(card) } },
        onMore: { card in Task { await model.home.openActions(for: card) } },
        onClose: close)
    case .notices:
      NoticesSheet(
        model: model.notices,
        onClose: close,
        onSelectNotice: { notice in Task { await model.handleNoticeTap(notice) } }
      )
    case .addLink:
      AddLinkView(
        model: model.addLink,
        onClose: {
          if model.sheet == .addLink { model.sheet = nil }
        }
      )
    }
  }
}
