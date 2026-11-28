import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor GateServices: QuotaGateServicing {
  var status: QuotaStatus
  var upgradeSucceeds = true
  private(set) var localStarted: [String] = []
  private(set) var upgrades: [SubscriptionTier] = []
  init(status: QuotaStatus) { self.status = status }
  func setUpgradeSucceeds(_ value: Bool) { upgradeSucceeds = value }
  func status(forPostId postId: String) async -> QuotaStatus { status }
  func startLocalReading(postId: String) async { localStarted.append(postId) }
  func upgrade(to tier: SubscriptionTier) async -> Bool {
    upgrades.append(tier)
    return upgradeSucceeds
  }
}

private actor Counters: PostPlaybackStarting, QuotaReserving, PlaybackQueueManaging {
  private(set) var reserved: [String] = []
  private(set) var started: [String] = []
  func reserveQuota(forPostId postId: String) async { reserved.append(postId) }
  func startPlayback(postId: String) async { started.append(postId) }
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func appendToQueue(postId: String) async {}
  func insertNext(postId: String) async {}
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}

struct QuotaGateDeciderTests {
  private func status(
    remaining: Int = 0, tier: SubscriptionTier = .free, cached: Bool = false, local: Bool = true
  ) -> QuotaStatus {
    QuotaStatus(
      remainingMc: remaining, grantedMc: max(remaining, 1_000), tier: tier,
      isCachedSameVersion: cached, isLocalReadingAvailable: local)
  }

  @Test func `Gate appears only for new non sample launches with zero quota`() {
    #expect(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status())
        == .gate(QuotaGateOptions(upgradeTarget: .plus, isLocalReadingAvailable: true)))
    for source in [LaunchSource.nextPrevious] {
      guard case .gate = QuotaGateDecider.decide(isSample: false, source: source, status: status())
      else {
        Issue.record("\(source) should gate")
        return
      }
    }
  }

  @Test func `Exceptions never gate`() {
    #expect(
      QuotaGateDecider.decide(isSample: true, source: .queueCard, status: status()) == .proceed)
    #expect(
      QuotaGateDecider.decide(isSample: false, source: .enqueueOnly, status: status()) == .proceed)
    #expect(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status(cached: true))
        == .proceed)
    #expect(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status(remaining: 1))
        == .proceed)
  }

  @Test func `Upgrade targets and pro has none`() {
    #expect(QuotaGateDecider.nextTier(after: .free) == .plus)
    #expect(QuotaGateDecider.nextTier(after: .plus) == .pro)
    #expect(QuotaGateDecider.nextTier(after: .pro) == nil)
  }

  @Test func `Foreign post without pack disables local reading`() {
    guard
      case .gate(let options) = QuotaGateDecider.decide(
        isSample: false, source: .queueCard, status: status(local: false))
    else {
      Issue.record("expected gate")
      return
    }
    #expect(!options.isLocalReadingAvailable)
  }
}

@MainActor
struct QuotaGateHomeTests {
  private let post = PostCardModel(
    postId: "p", title: "t", sourceDomain: "x.com", excerpt: nil, mediaKind: .none,
    isSample: false, isFavorite: false)

  private func make(tier: SubscriptionTier = .free, local: Bool = true) -> (
    HomeViewModel, GateServices, Counters
  ) {
    let services = GateServices(
      status: QuotaStatus(
        remainingMc: 0, grantedMc: 1_000, tier: tier, isCachedSameVersion: false,
        isLocalReadingAvailable: local)
    )
    let counters = Counters()
    let model = HomeViewModel(
      library: StubPostLibrary(recommended: [post], favorites: []), queue: counters,
      playback: counters, quota: counters, gate: services)
    return (model, services, counters)
  }

  @Test func `Gate blocks playback and quota deduction`() async {
    let (model, _, counters) = make()
    await model.perform(.playNow, on: post)
    #expect(model.pendingGate != nil)
    let started = await counters.started
    let reserved = await counters.reserved
    #expect(started.isEmpty)
    #expect(reserved.isEmpty)
  }

  @Test func `Local reading does not charge quota`() async {
    let (model, services, counters) = make()
    await model.perform(.playNow, on: post)
    await model.resolveGate(.localReading)
    let local = await services.localStarted
    let reserved = await counters.reserved
    #expect(local == ["p"])
    #expect(reserved.isEmpty)
    #expect(model.pendingGate == nil)
  }

  @Test func `Upgrade success resumes cloud and failure returns to gate`() async {
    let (model, services, counters) = make()
    await services.setUpgradeSucceeds(false)
    await model.perform(.playNow, on: post)
    await model.resolveGate(.upgrade)
    #expect(model.pendingGate != nil)
    await services.setUpgradeSucceeds(true)
    await model.resolveGate(.upgrade)
    #expect(model.pendingGate == nil)
    let started = await counters.started
    #expect(started == ["p"])
  }

  @Test func `Cancel keeps state untouched`() async {
    let (model, _, counters) = make()
    await model.perform(.playNow, on: post)
    await model.resolveGate(.cancel)
    #expect(model.pendingGate == nil)
    let started = await counters.started
    #expect(started.isEmpty)
  }

  @Test func `Subscription plan gains and tags`() {
    #expect(
      SubscriptionPlan.gains(from: .plus, to: .pro) == [
        String(localized: "每月合成"),
        String(localized: "内容详略"),
        String(localized: "偏好控制"),
        String(localized: "跨语种翻译"),
        String(localized: "声音"),
      ])
    #expect(SubscriptionPlan.gains(from: .pro, to: .pro).isEmpty)
    #expect(SubscriptionPlan.tag(for: .plus, current: .plus) == String(localized: "当前方案"))
    #expect(SubscriptionPlan.tag(for: .plus, current: .free) == String(localized: "推荐"))
    #expect(SubscriptionPlan.tag(for: .pro, current: .free) == String(localized: "全部解锁"))
    #expect(SubscriptionPlan.tag(for: .free, current: .plus) == nil)
  }

  /// The table's figures are the prototype's illustration, not confirmed pricing (PRD 11.1 待确认).
  @Test func `Plan table figures are illustrative and ordered`() {
    let monthly = SubscriptionPlan.rows[0]
    // The shown text is localized, with grouping and a unit; the minutes themselves are what matter.
    let minutes = SubscriptionPlan.tiers.map { Int(monthly.value($0).filter(\.isNumber)) }
    #expect(minutes == [30, 600, 2_400])
  }

  @Test func `Foreground auto-advance with exhausted quota immediately presents gate`() async {
    let (model, services, counters) = make()
    var pauseCount = 0
    model.onPausePlayback = { pauseCount += 1 }

    await model.handleAutoAdvanceQuotaExhausted(for: post, isAppInForeground: true)

    #expect(model.pendingGate?.card.postId == post.postId)
    #expect(model.deferredBackgroundGate == nil)
    #expect(model.lockScreenQuotaNotice == nil)
    #expect(pauseCount == 0)
    let localStarted = await services.localStarted
    let started = await counters.started
    #expect(localStarted.isEmpty)
    #expect(started.isEmpty)
  }

  @Test func `Background auto-advance pauses without local TTS and gates on return to foreground`()
    async
  {
    let (model, services, counters) = make()
    var pauseCount = 0
    var notices: [String?] = []
    model.onPausePlayback = { pauseCount += 1 }
    model.onUpdateLockScreenNotice = { notices.append($0) }

    await model.handleAutoAdvanceQuotaExhausted(for: post, isAppInForeground: false)

    #expect(pauseCount == 1)
    #expect(model.lockScreenQuotaNotice == "本月额度已用完")
    #expect(notices == ["本月额度已用完"])
    #expect(model.pendingGate == nil)
    #expect(model.deferredBackgroundGate?.card.postId == post.postId)
    let localAfterBg = await services.localStarted
    #expect(localAfterBg.isEmpty)

    await model.handleDidReturnToForeground()

    #expect(model.deferredBackgroundGate == nil)
    #expect(model.lockScreenQuotaNotice == nil)
    #expect(notices == ["本月额度已用完", nil])
    #expect(model.pendingGate?.card.postId == post.postId)

    await model.resolveGate(.upgrade)
    let started = await counters.started
    #expect(started == [post.postId])
  }
}
