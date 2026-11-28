import Foundation
import StoreKit
import StoreKitTest
import Testing

@testable import PostCommentsReader

/// Exercises the real `SystemStoreKitSubscriptionManager` against a local StoreKit Test
/// session (Config/PCRProducts.storekit). No App Store account or network is involved.
/// Serialized: `SKTestSession` mutates process-wide StoreKit state.
///
/// Not covered here: a successful `Product.purchase()` and Ask-to-Buy. In the app-hosted
/// test bundle the call never returns (observed on the iOS 27.2 simulator), so those paths
/// stay on the manual/device checklist until purchase moves to `purchase(confirmIn:)`.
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

  @Test func `purchase propagates a simulated StoreKit purchase failure`() async throws {
    let session = try await Self.makeSession()
    try await session.setSimulatedError(.generic(.unknown), forAPI: .purchase)

    await #expect(throws: (any Error).self) {
      _ = try await SystemStoreKitSubscriptionManager().purchase(tier: .plus)
    }
  }

  @Test func `transactionUpdates yields purchases made outside the app`() async throws {
    let session = try await Self.makeSession()
    let stream = SystemStoreKitSubscriptionManager().transactionUpdates()

    try await session.buyProduct(identifier: StoreKitProductCatalog.proMonthly)

    let first = await Self.firstElement(of: stream, timeoutSec: 10)
    let update = try #require(first, "expected a Transaction.updates event within 10s")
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
