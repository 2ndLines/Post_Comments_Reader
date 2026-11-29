import Combine
import ShareExtensionCore
import SharedKit
import SwiftUI

extension AppRootModel {
  func wireAll(services: AppServiceContainer) {
    wireCallbacks(services: services, addLinkModel: addLink)
    connect(gated: siteGated, browser: browser)
    wireRootObservation()
  }

  func wireCallbacks(services: AppServiceContainer, addLinkModel: AddLinkViewModel) {
    wirePlaybackCallbacks(services: services)
    wireSettingsCallbacks(services: services)
    configureNotificationDispatcher(services: services)
    addLinkModel.onPlayNow = { [weak self] postId in
      guard let self else { return }
      if let restart = services.restartPlaybackWithPreferences {
        await restart(postId, self.nowPlaying.preferences)
      } else {
        await services.playbackStarter.startPlayback(postId: postId)
      }
      self.sheet = .nowPlaying
    }
  }

  private func configureNotificationDispatcher(services: AppServiceContainer) {
    guard let noticeStore = services.notices as? AppNoticeStore else { return }
    let dispatcher = SystemLocalNotificationDispatcher(
      preferenceReader: { [weak self] in
        await MainActor.run {
          guard let self else { return NotificationCategoryPreferences() }
          return NotificationCategoryPreferences(from: self.settings.preferences)
        }
      }
    )
    Task { await noticeStore.setNotificationDispatcher(dispatcher) }
  }

  private func wirePlaybackCallbacks(services: AppServiceContainer) {
    nowPlaying.onToggleFavorite = { postId, isOn in
      try? await services.library.setFavorite(postId: postId, isFavorite: isOn)
    }
    nowPlaying.favoriteStatus = services.favoriteStatus
    nowPlaying.onRestartPlayback = services.restartPlaybackWithPreferences
    nowPlaying.onJumpToUnit = { [weak self] postId, unitId, prefs in
      guard let starter = self?.playbackStarter as? ControllerBackedPlayback else { return }
      await starter.startPlayback(postId: postId, preferences: prefs, startUnitId: unitId)
    }
    nowPlaying.onPreferencesUpdated = { [weak self] directorPrefs in
      guard let self else { return }
      if let starter = self.playbackStarter as? ControllerBackedPlayback {
        await starter.updatePreferences(directorPrefs)
      }
      await self.saveCurrentLocalPreferences()
      await self.pushRemotePreferences(
        self.settings.preferences.targetLanguageCode,
        self.settings.preferences.passthroughLanguageCodes,
        Self.toPerPostOverride(self.nowPlaying.readingMode),
        directorPrefs
      )
    }
    nowPlaying.onReadingModeChanged = { [weak self] mode in
      guard let self else { return }
      let overrideMode = Self.toPerPostOverride(mode)
      await self.saveCurrentLocalPreferences()
      await self.applyEngineLanguagePreferences(
        self.settings.preferences.targetLanguageCode,
        self.settings.preferences.passthroughLanguageCodes,
        overrideMode
      )
      await self.pushRemotePreferences(
        self.settings.preferences.targetLanguageCode,
        self.settings.preferences.passthroughLanguageCodes,
        overrideMode,
        self.nowPlaying.preferences
      )
    }
  }

  private func wireSettingsCallbacks(services: AppServiceContainer) {
    settings.onRefreshRemoteProfile = { [weak self] in
      await self?.syncRemoteProfileOnly()
    }
    settings.onLoadProductPrices = services.v14.loadStoreProductPrices
    settings.onUpgradeTier = { [weak self] tier in
      let message = await services.v14.upgradeSubscription(tier)
      await self?.syncRemoteProfileOnly()
      return message
    }
    settings.onRestoreStorePurchases = { [weak self] in
      let message = await services.v14.restoreStorePurchases?() ?? ""
      await self?.syncRemoteProfileOnly()
      return message
    }
    settings.onMeasureStorage = services.measureStorageUsage
    settings.onClearAudioCache = services.clearAudioCache
    settings.onClearLocalData = services.clearLocalData
    settings.onRunConnectivityCheck = services.runConnectivityCheck
    settings.onLoadDiagnosticEvents = services.loadDiagnosticEvents
    settings.onExportDiagnosticSummary = services.exportDiagnosticSummary
    settings.onClearDiagnosticEvents = services.clearDiagnosticEvents
    settings.onPreferencesChanged = { [weak self] prefs in
      guard let self else { return }
      let overrideMode = Self.toPerPostOverride(self.nowPlaying.readingMode)
      await self.saveCurrentLocalPreferences()
      await self.applyEngineLanguagePreferences(
        prefs.targetLanguageCode, prefs.passthroughLanguageCodes, overrideMode)
      await self.nowPlaying.setRate(prefs.defaultRate)
      await self.nowPlaying.setLockScreenPrivacy(prefs.isLockScreenPrivacyEnabled)
      await services.v14.setShareDiagnosticsEnabled(prefs.isShareDiagnosticsEnabled)
      await self.pushRemotePreferences(
        prefs.targetLanguageCode, prefs.passthroughLanguageCodes, overrideMode,
        self.nowPlaying.preferences)
    }
  }

  func observeLibraryUpdates() {
    libraryObservationTask?.cancel()
    let updates = library.libraryUpdates()
    libraryObservationTask = Task { @MainActor [weak self] in
      for await _ in updates {
        guard let self else { return }
        await self.home.load()
        await self.playlist.refresh()
        self.syncSharedQueuedURLIndex(clearInbox: false)
      }
    }
  }

  func connect(gated: SiteGatedCaptureCoordinator, browser: InAppBrowserModel) {
    let isPlaying = CurrentValueSubject<Bool, Never>(nowPlaying.display.isPlaying)
    gated.observePlayback(isPlaying: isPlaying.eraseToAnyPublisher())
    observationLoops.append(
      ObservationLoop(
        emitInitial: false,
        read: { [nowPlaying] in nowPlaying.display.isPlaying },
        onChange: { isPlaying.send($0) }
      ))
    gated.onNeedsSiteLogin = { domain in
      guard let url = URL(string: "https://\(domain)/") else { return }
      Task { await browser.open(.siteLogin(domain: domain, url: url)) }
    }
    browser.onSiteLoginStored = { domain in Task { await gated.siteLoginStored(domain: domain) } }
    browser.onSiteLoginAbandoned = { domain in gated.siteLoginAbandoned(domain: domain) }
    settings.onOpenDocument = { document in
      guard let url = document.url else { return }
      Task { await browser.open(.help(url)) }
    }
    home.onOpenPlayer = { [weak self] in self?.sheet = .nowPlaying }
    home.onViewOriginal = { card in
      guard !PlatformName.isInternalSampleDomain(card.sourceDomain),
        let url = card.sourceUrl ?? URL(string: "https://\(card.sourceDomain)/")
      else { return }
      Task { await browser.open(.originalPost(url)) }
    }
  }

  /// Child models are `@Observable`, so views reading `model.home.…` / `model.nowPlaying.…` track
  /// those properties directly; no change forwarding to the root is needed. Only derived state that
  /// crosses feature boundaries is propagated here.
  func wireRootObservation() {
    observationLoops.append(
      ObservationLoop(
        read: { [notices] in notices.notices.contains { !$0.isRead } },
        onChange: { [home] hasUnread in home.hasUnreadNotices = hasUnread }
      ))
  }

  func apply(_ next: AuthPhase) async {
    let wasSignedIn = phase?.isSignedIn == true
    setPhase(next)
    if case .signedIn(let summary) = next {
      OnboardingState.hasCompleted = true
      nowPlaying.updateSubscriptionTier(summary.tier)
      await applyTelemetryRegion(summary.homeRegion)
    } else {
      await applyTelemetryRegion(.cnRegion)
    }
    if !next.isSignedIn {
      sheet = nil
      cover = nil
      pendingSettingsSection = nil
    }
    FileSignInMarker(
      directory: FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: "group.com.pcr.shared")
    ).write(isSignedIn: next.isSignedIn)
    if next.isSignedIn {
      await restoreLocalUserStateOnSignIn()
      await shareIntents.phaseDidChange(next)
      await syncRemoteAccountAndPosts()
      await home.load()
    } else {
      await shareIntents.phaseDidChange(next)
      if wasSignedIn { await shareIntents.signInAbandoned() }
      clearSharedQueuedURLIndex()
      await nowPlaying.restoreLastPlayback(nil)
      await deactivateLocalUserState()
    }
  }

  func syncSharedQueuedURLIndex(clearInbox: Bool) {
    guard let inboxDir = Self.sharedInboxDirectory() else { return }
    let urls = playlist.items.compactMap(\.sourceUrl)
    SharedQueuedURLIndex(directory: inboxDir).syncPlaylistURLs(urls, clearInbox: clearInbox)
  }

  private func clearSharedQueuedURLIndex() {
    guard let inboxDir = Self.sharedInboxDirectory() else { return }
    SharedQueuedURLIndex(directory: inboxDir).clearAll()
  }

  private static func sharedInboxDirectory() -> URL? {
    FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: SharedPendingShareIntentStorage.appGroupIdentifier
    )?.appendingPathComponent("Inbox", isDirectory: true)
  }

  private func restoreLocalUserStateOnSignIn() async {
    let activated = await activateLocalUserState()
    if let persisted = activated.preferences {
      let restoredPrefs = persisted.toSettingsPreferences()
      settings.applyPersistedPreferences(restoredPrefs)
      await nowPlaying.setRate(restoredPrefs.defaultRate)
      await nowPlaying.setLockScreenPrivacy(restoredPrefs.isLockScreenPrivacyEnabled)
      if let modeRaw = persisted.readingModeRaw, let mode = ReadingMode(rawValue: modeRaw) {
        nowPlaying.applyRemoteReadingMode(mode)
      }
      if let director = persisted.directorPreferences {
        nowPlaying.applyRemoteDirectorPreferences(director)
        if let starter = playbackStarter as? ControllerBackedPlayback {
          await starter.updatePreferences(director)
        }
      }
      let overrideMode = Self.toPerPostOverride(nowPlaying.readingMode)
      await applyEngineLanguagePreferences(
        restoredPrefs.targetLanguageCode, restoredPrefs.passthroughLanguageCodes, overrideMode)
    }
    await home.load()
    await playlist.refresh()
    await notices.refresh()
    await nowPlaying.restoreLastPlayback(activated.currentPlayback)
  }

  private func saveCurrentLocalPreferences() async {
    let payload = PersistedUserPreferences(
      from: settings.preferences,
      directorPreferences: nowPlaying.preferences,
      readingModeRaw: nowPlaying.readingMode.rawValue
    )
    await persistLocalUserPreferences(payload)
  }
}
