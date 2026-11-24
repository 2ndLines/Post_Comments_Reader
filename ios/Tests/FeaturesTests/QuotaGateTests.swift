import SharedKit
import XCTest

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

final class QuotaGateDeciderTests: XCTestCase {
  private func status(
    remaining: Int = 0, tier: SubscriptionTier = .free, cached: Bool = false, local: Bool = true
  ) -> QuotaStatus {
    QuotaStatus(
      remainingQuotaMs: remaining, tier: tier, isCachedSameVersion: cached,
      isLocalReadingAvailable: local)
  }

  func testGateAppearsOnlyForNewNonSampleLaunchesWithZeroQuota() {
    XCTAssertEqual(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status()),
      .gate(QuotaGateOptions(upgradeTarget: .plus, isLocalReadingAvailable: true)))
    for source in [LaunchSource.nextPrevious, .bookmarkJump] {
      guard case .gate = QuotaGateDecider.decide(isSample: false, source: source, status: status())
      else { return XCTFail("\(source) should gate") }
    }
  }

  func testExceptionsNeverGate() {
    XCTAssertEqual(
      QuotaGateDecider.decide(isSample: true, source: .queueCard, status: status()), .proceed)
    XCTAssertEqual(
      QuotaGateDecider.decide(isSample: false, source: .enqueueOnly, status: status()), .proceed)
    XCTAssertEqual(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status(cached: true)),
      .proceed)
    XCTAssertEqual(
      QuotaGateDecider.decide(isSample: false, source: .queueCard, status: status(remaining: 1)),
      .proceed)
  }

  func testUpgradeTargetsAndProHasNone() {
    XCTAssertEqual(QuotaGateDecider.nextTier(after: .free), .plus)
    XCTAssertEqual(QuotaGateDecider.nextTier(after: .plus), .pro)
    XCTAssertNil(QuotaGateDecider.nextTier(after: .pro))
  }

  func testForeignPostWithoutPackDisablesLocalReading() {
    guard
      case .gate(let options) = QuotaGateDecider.decide(
        isSample: false, source: .queueCard, status: status(local: false))
    else { return XCTFail("expected gate") }
    XCTAssertFalse(options.isLocalReadingAvailable)
  }
}

@MainActor
final class QuotaGateHomeTests: XCTestCase {
  private let post = PostCardModel(
    postId: "p", title: "t", sourceDomain: "x.com", excerpt: nil, mediaKind: .none,
    isSample: false, isFavorite: false)

  private func make(tier: SubscriptionTier = .free, local: Bool = true) -> (
    HomeViewModel, GateServices, Counters
  ) {
    let services = GateServices(
      status: QuotaStatus(
        remainingQuotaMs: 0, tier: tier, isCachedSameVersion: false, isLocalReadingAvailable: local)
    )
    let counters = Counters()
    let model = HomeViewModel(
      library: StubPostLibrary(recommended: [post], favorites: []), queue: counters,
      playback: counters, quota: counters, gate: services)
    return (model, services, counters)
  }

  func testGateBlocksPlaybackAndQuotaDeduction() async {
    let (model, _, counters) = make()
    await model.perform(.playNow, on: post)
    XCTAssertNotNil(model.pendingGate)
    let started = await counters.started
    let reserved = await counters.reserved
    XCTAssertTrue(started.isEmpty)
    XCTAssertTrue(reserved.isEmpty)
  }

  func testLocalReadingDoesNotChargeQuota() async {
    let (model, services, counters) = make()
    await model.perform(.playNow, on: post)
    await model.resolveGate(.localReading)
    let local = await services.localStarted
    let reserved = await counters.reserved
    XCTAssertEqual(local, ["p"])
    XCTAssertTrue(reserved.isEmpty)
    XCTAssertNil(model.pendingGate)
  }

  func testUpgradeSuccessResumesCloudAndFailureReturnsToGate() async {
    let (model, services, counters) = make()
    await services.setUpgradeSucceeds(false)
    await model.perform(.playNow, on: post)
    await model.resolveGate(.upgrade)
    XCTAssertNotNil(model.pendingGate)
    await services.setUpgradeSucceeds(true)
    await model.resolveGate(.upgrade)
    XCTAssertNil(model.pendingGate)
    let started = await counters.started
    XCTAssertEqual(started, ["p"])
  }

  func testCancelKeepsStateUntouched() async {
    let (model, _, counters) = make()
    await model.perform(.playNow, on: post)
    await model.resolveGate(.cancel)
    XCTAssertNil(model.pendingGate)
    let started = await counters.started
    XCTAssertTrue(started.isEmpty)
  }

  func testSubscriptionPlanGainsAndTags() {
    XCTAssertEqual(
      SubscriptionPlan.gains(from: .plus, to: .pro),
      [
        String(localized: "每月合成"),
        String(localized: "内容详略"),
        String(localized: "偏好控制"),
        String(localized: "跨语种翻译"),
        String(localized: "声音"),
      ])
    XCTAssertTrue(SubscriptionPlan.gains(from: .pro, to: .pro).isEmpty)
    XCTAssertEqual(SubscriptionPlan.tag(for: .plus, current: .plus), String(localized: "当前方案"))
    XCTAssertEqual(SubscriptionPlan.tag(for: .plus, current: .free), String(localized: "推荐"))
    XCTAssertEqual(SubscriptionPlan.tag(for: .pro, current: .free), String(localized: "全部解锁"))
    XCTAssertNil(SubscriptionPlan.tag(for: .free, current: .plus))
  }

  /// The table's figures are the prototype's illustration, not confirmed pricing (PRD 11.1 待确认).
  func testPlanTableFiguresAreIllustrativeAndOrdered() {
    let monthly = SubscriptionPlan.rows[0]
    // The shown text is localized, with grouping and a unit; the minutes themselves are what matter.
    let minutes = SubscriptionPlan.tiers.map { Int(monthly.value($0).filter(\.isNumber)) }
    XCTAssertEqual(minutes, [30, 600, 2_400])
  }
}
