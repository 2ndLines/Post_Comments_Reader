import Foundation
import SharedKit

extension AppRootModel {
  func refreshV14RuntimeState(forceConfig: Bool) async {
    let online = await v14.isNetworkOnline()
    let outcome = await v14.refreshConfigBundle(forceConfig)
    homeServiceStatus = HomeServiceStatus(
      isOffline: !online,
      isServiceMaintenance: outcome.isServiceMaintenance,
      isCrossLangDisabled: outcome.isCrossLangDisabled,
      dailyFupResetAtEpochMs: homeServiceStatus.dailyFupResetAtEpochMs
    )
    if outcome.upgradePolicy == .force {
      forceUpgradeAppStoreURL = outcome.appStoreURL
      isForceUpgradeRequired = true
      await v14.enforceForceUpgrade()
      return
    }
    if let recommended = outcome.recommendedPromptVersion {
      recommendedUpgradeVersion = recommended
    }
  }

  func handleNoticeTap(_ notice: AppNotice) async {
    let matchedPostId = notice.kind == .postReady ? await resolvePostId(for: notice) : nil
    let destination = NoticesViewModel.destination(for: notice, matchedPostId: matchedPostId)
    await navigate(to: destination)
  }

  func navigate(to destination: NoticeDestination) async {
    activeNoticeDestination = destination
    sheet = nil
    switch destination {
    case .post(let postId):
      if let card = await library.card(forPostId: postId) {
        await home.playNow(card)
      } else if !postId.isEmpty {
        await playbackStarter.startPlayback(postId: postId)
        sheet = .nowPlaying
      }
    case .siteLogin(let domain):
      if !domain.isEmpty, let url = URL(string: "https://\(domain)/") {
        await browser.open(.siteLogin(domain: domain, url: url))
      } else {
        openSettingsSection(.security)
      }
    case .subscription:
      openSettingsSection(.subscription)
    case .complaints:
      openSettingsSection(.help)
    case .dataExport:
      openSettingsSection(.security)
    }
  }

  private func openSettingsSection(_ section: SettingsSection) {
    pendingSettingsSection = section
    cover = .settings
  }

  func handleDidEnterBackground() async {
    if phase?.isSignedIn != true, !signIn.isCountingDown, !signIn.isBusy {
      await abandonSignIn()
    }
  }

  func abandonSignIn() async { await shareIntents.signInAbandoned() }

  private func resolvePostId(for notice: AppNotice) async -> String? {
    let candidates = home.posts + playlist.items
    if let domain = notice.relatedDomain, !domain.isEmpty {
      if let byId = candidates.first(where: { $0.postId == domain }) { return byId.postId }
      if let directCard = await library.card(forPostId: domain) { return directCard.postId }
      if let byDomain = candidates.first(where: { $0.sourceDomain == domain }) {
        return byDomain.postId
      }
      let all = await library.posts(in: .recommended) + library.posts(in: .favorites)
      if let fromLib = all.first(where: { $0.sourceDomain == domain }) { return fromLib.postId }
    }
    return candidates.first(where: { !$0.isSample })?.postId ?? candidates.first?.postId
  }

  func handleIncomingURL(_ url: URL) async {
    guard url.scheme?.lowercased() == "pcr" else { return }
    if url.host?.lowercased() == "share",
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let rawTarget = components.queryItems?.first(where: { $0.name == "url" })?.value,
      let sharedURL = URL(string: rawTarget)
    {
      await shareIntents.receive(url: sharedURL)
      return
    }
    if phase?.isSignedIn == true {
      _ = await capturer.ingestSharedInboxEnvelopes()
      await home.load()
    }
  }

  func recentFeedbackTaskIds() -> [String] {
    var ordered: [String] = []
    let appendUnique: (String?) -> Void = { raw in
      guard let id = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
        !id.isEmpty, !ordered.contains(id)
      else { return }
      ordered.append(id)
    }
    appendUnique(nowPlaying.activePostId)
    for item in playlist.items { appendUnique(item.postId) }
    for item in home.posts where !item.isSample { appendUnique(item.postId) }
    if ordered.isEmpty {
      for item in home.posts { appendUnique(item.postId) }
    }
    return Array(ordered.prefix(5))
  }

  static func toPerPostOverride(_ mode: ReadingMode) -> PerPostOverride {
    switch mode {
    case .auto: return .auto
    case .translated: return .translatedOnly
    case .original: return .originalAudio
    }
  }

  static func toReadingMode(_ overrideMode: PerPostOverride) -> ReadingMode {
    switch overrideMode {
    case .auto: return .auto
    case .translatedOnly: return .translated
    case .originalAudio: return .original
    }
  }
}
