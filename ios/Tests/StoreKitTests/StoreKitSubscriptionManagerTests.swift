import Foundation
import StoreKit
import StoreKitTest
import Testing

@testable import PostCommentsReader

/// Exercises the real `SystemStoreKitSubscriptionManager` against a local StoreKit Test
/// session (Config/PCRProducts.storekit). No App Store account or network is involved.
/// Serialized: `SKTestSession` mutates process-wide StoreKit state.
///
/// Purchases go through `purchase(confirmIn:)` with the host app's window scene; that made the
/// injected-error path return instead of blocking forever as it did with scene-less `purchase()`.
/// Still NOT automated (docs/testing/manual-checklist.md, StoreKit section): a successful purchase
/// (confirmation never completes in the hosted bundle on the iOS 27.2 simulator) and Ask to Buy
/// (returns in the CN host but times out in the Intl host).
@Suite(.serialized, .timeLimit(.minutes(1)))
struct StoreKitSubscriptionManagerTests {
  private static let configurationName = "PCRProducts"

  private static func makeSession() async throws -> SKTestSession {
    let url = try #require(
      Bundle(for: StoreKitTestBundleToken.self).url(
        forResource: configurationName, withExtension: "storekit"),
      "PCRProducts.storekit must be bundled into StoreKitTests"
    )
    let session = try SKTestSession(contentsOf: url)
    session.resetToDefaultState()
    session.clearTransactions()
    session.disableDialogs = true
    session.askToBuyEnabled = false
    try await session.setSimulatedError(nil, forAPI: .purchase)
    return session
  }

  @Test func `loadProductPrices maps every catalog product to its tier`() async throws {
    _ = try await Self.makeSession()
    let prices = await SystemStoreKitSubscriptionManager().loadProductPrices()

    #expect(Set(prices.keys) == [.plus, .pro])
    #expect(prices[.plus]?.contains("4.99") == true)
    #expect(prices[.pro]?.contains("9.99") == true)
  }

  @Test func `transactionUpdates yields purchases made outside the app`() async throws {
    let session = try await Self.makeSession()
    let stream = SystemStoreKitSubscriptionManager().transactionUpdates()
    // The manager subscribes to Transaction.updates inside its own Task. Start consuming
    // first and give that subscription time to attach, otherwise a busy simulator emits
    // the update before anyone is listening and it is never redelivered.
    let consumer = Task { await Self.firstElement(of: stream, timeoutSec: 15) }
    try await Task.sleep(for: .seconds(1))

    try await session.buyProduct(identifier: StoreKitProductCatalog.proMonthly)

    let first = await consumer.value
    let update = try #require(first, "expected a Transaction.updates event within 15s")
    #expect(update.productId == StoreKitProductCatalog.proMonthly)
    #expect(update.tier == .pro)
  }

  @Test func `host app exposes a phone window scene for purchase confirmation`() async throws {
    let scene = await SystemStoreKitSubscriptionManager.activeWindowScene()
    #expect(scene != nil)
  }

  @Test func `purchase propagates a simulated StoreKit purchase failure`() async throws {
    let session = try await Self.makeSession()
    try await session.setSimulatedError(.generic(.unknown), forAPI: .purchase)

    await #expect(throws: (any Error).self) {
      _ = try await SystemStoreKitSubscriptionManager().purchase(tier: .plus)
    }
  }

  @Test func `unsupported tier never reaches StoreKit`() async throws {
    _ = try await Self.makeSession()
    await #expect(throws: StoreKitPurchaseError.unsupportedTier) {
      _ = try await SystemStoreKitSubscriptionManager().purchase(tier: .free)
    }
  }

  private static func firstElement(
    of stream: AsyncStream<StoreKitSignedTransaction>, timeoutSec: Double
  ) async -> StoreKitSignedTransaction? {
    await withTaskGroup(of: StoreKitSignedTransaction?.self) { group in
      group.addTask {
        for await element in stream { return element }
        return nil
      }
      group.addTask {
        try? await Task.sleep(for: .seconds(timeoutSec))
        return nil
      }
      let winner = await group.next() ?? nil
      group.cancelAll()
      return winner
    }
  }
}

private final class StoreKitTestBundleToken {}
