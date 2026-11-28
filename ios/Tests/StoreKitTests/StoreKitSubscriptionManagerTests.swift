import Foundation
import StoreKit
import StoreKitTest
import Testing

@testable import PostCommentsReader

/// Exercises the real `SystemStoreKitSubscriptionManager` against a local StoreKit Test
/// session (Config/PCRProducts.storekit). No App Store account or network is involved.
/// Serialized: `SKTestSession` mutates process-wide StoreKit state.
///
/// Not covered here: anything that calls `Product.purchase()` (success, Ask-to-Buy, injected
/// purchase errors). In the app-hosted test bundle the call can block indefinitely (observed
/// on the iOS 27.2 simulator; an injected error only wins the race when the system is idle),
/// so those paths stay on the manual/device checklist until purchase moves to
/// `purchase(confirmIn:)`.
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
