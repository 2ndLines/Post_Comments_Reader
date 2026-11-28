import Foundation
import SharedKit
import StoreKit
import UIKit

enum StoreKitEnvironment: String, Codable, Sendable, Equatable {
  case sandbox = "Sandbox"
  case production = "Production"
}

struct StoreKitSignedTransaction: Sendable, Equatable {
  let signedTransactionJws: String
  let productId: String
  let transactionId: String
  let environment: StoreKitEnvironment
  let tier: SubscriptionTier?
}

enum StoreKitPurchaseError: Error, Sendable, Equatable {
  case unsupportedTier, productUnavailable, userCancelled, pendingApproval
  case verificationFailed, notSignedIn, noActiveScene
  case syncFailed(statusCode: Int)
}

enum StoreKitProductCatalog: Sendable {
  static let plusMonthly = "com.pcr.sub.plus.monthly"
  static let proMonthly = "com.pcr.sub.pro.monthly"
  static let productIdsByTier: [SubscriptionTier: String] = [.plus: plusMonthly, .pro: proMonthly]
  static var allProductIds: [String] { [plusMonthly, proMonthly] }

  static func productId(for tier: SubscriptionTier) -> String? { productIdsByTier[tier] }

  static func tier(for productId: String) -> SubscriptionTier? {
    switch productId {
    case plusMonthly, "com.pcr.sub.plus.yearly", "com.pcr.sub.plus.annual": return .plus
    case proMonthly, "com.pcr.sub.pro.yearly", "com.pcr.sub.pro.annual": return .pro
    default: return nil
    }
  }
}

protocol StoreKitSubscriptionManaging: Sendable {
  func loadProductPrices() async -> [SubscriptionTier: String]
  func purchase(tier: SubscriptionTier) async throws -> StoreKitSignedTransaction
  func restorePurchases() async throws -> [StoreKitSignedTransaction]
  nonisolated func transactionUpdates() -> AsyncStream<StoreKitSignedTransaction>
}

/// Production StoreKit 2 subscription manager handling product pricing, purchases, restoration, and live updates.
actor SystemStoreKitSubscriptionManager: StoreKitSubscriptionManaging {
  private var cachedProducts: [String: Product] = [:]

  func loadProductPrices() async -> [SubscriptionTier: String] {
    guard let products = try? await Product.products(for: StoreKitProductCatalog.allProductIds)
    else { return [:] }
    var prices: [SubscriptionTier: String] = [:]
    for product in products {
      cachedProducts[product.id] = product
      if let tier = StoreKitProductCatalog.tier(for: product.id) {
        prices[tier] = product.displayPrice
      }
    }
    return prices
  }

  func purchase(tier: SubscriptionTier) async throws -> StoreKitSignedTransaction {
    guard let productId = StoreKitProductCatalog.productId(for: tier) else {
      throw StoreKitPurchaseError.unsupportedTier
    }
    let product = try await resolveProduct(productId: productId)
    let result = try await Self.purchaseInActiveScene(product)
    switch result {
    case .success(let verification):
      let signed = try Self.extractVerified(verification)
      if case .verified(let transaction) = verification { await transaction.finish() }
      return signed
    case .userCancelled: throw StoreKitPurchaseError.userCancelled
    case .pending: throw StoreKitPurchaseError.pendingApproval
    @unknown default: throw StoreKitPurchaseError.verificationFailed
    }
  }

  func restorePurchases() async throws -> [StoreKitSignedTransaction] {
    try await AppStore.sync()
    var restored: [StoreKitSignedTransaction] = []
    for await verification in Transaction.currentEntitlements {
      if let signed = try? Self.extractVerified(verification) { restored.append(signed) }
    }
    return restored
  }

  nonisolated func transactionUpdates() -> AsyncStream<StoreKitSignedTransaction> {
    AsyncStream { continuation in
      let task = Task {
        for await verification in Transaction.updates {
          if let signed = try? Self.extractVerified(verification) { continuation.yield(signed) }
          if case .verified(let transaction) = verification { await transaction.finish() }
        }
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  /// Apple's UIKit guidance: confirm purchases in an explicit scene. Scene-less `purchase()`
  /// lets StoreKit guess, which is unreliable in this multi-scene app (CarPlay scene) and was
  /// observed to block indefinitely in the app-hosted test bundle.
  @MainActor private static func purchaseInActiveScene(_ product: Product) async throws
    -> Product.PurchaseResult
  {
    guard let scene = activeWindowScene() else { throw StoreKitPurchaseError.noActiveScene }
    return try await product.purchase(confirmIn: scene)
  }

  /// The phone window scene to present purchase confirmation in; never the CarPlay template scene.
  @MainActor static func activeWindowScene() -> UIWindowScene? {
    let windowScenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .filter { $0.session.role == .windowApplication }
    return windowScenes.first { $0.activationState == .foregroundActive } ?? windowScenes.first
  }

  private func resolveProduct(productId: String) async throws -> Product {
    if let cached = cachedProducts[productId] { return cached }
    let fetched = try await Product.products(for: [productId])
    guard let product = fetched.first(where: { $0.id == productId }) else {
      throw StoreKitPurchaseError.productUnavailable
    }
    cachedProducts[productId] = product
    return product
  }

  private static func extractVerified(_ result: VerificationResult<Transaction>) throws
    -> StoreKitSignedTransaction
  {
    guard case .verified(let transaction) = result else {
      throw StoreKitPurchaseError.verificationFailed
    }
    let env: StoreKitEnvironment = transaction.environment == .production ? .production : .sandbox
    return StoreKitSignedTransaction(
      signedTransactionJws: result.jwsRepresentation, productId: transaction.productID,
      transactionId: String(transaction.id), environment: env,
      tier: StoreKitProductCatalog.tier(for: transaction.productID)
    )
  }
}

private struct BffSubscriptionSyncRequestWire: Encodable, Sendable {
  let signedTransactionJws: String
  let productId: String
  let transactionId: String
  let environment: StoreKitEnvironment

  enum CodingKeys: String, CodingKey {
    case signedTransactionJws = "signed_transaction_jws"
    case productId = "product_id"
    case transactionId = "transaction_id"
    case environment
  }
}

private struct BffSubscriptionSyncResponseWire: Decodable, Sendable {
  let synced: Bool
  let idempotentReplay: Bool
  let account: BffAccountMeSummaryWire

  enum CodingKeys: String, CodingKey {
    case synced, account
    case idempotentReplay = "idempotent_replay"
  }
}

struct BffSubscriptionSyncOutcome: Sendable, Equatable {
  let synced: Bool
  let idempotentReplay: Bool
  let summary: AccountSummary
  let remainingQuotaPct: Int
  let quotaResetAtEpochMs: Int64?
}

/// Synchronizes verified StoreKit 2 transactions with Regional BFF via HMAC v3 signed request.
actor BffSubscriptionSyncClient {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let signer: RequestHmacSigner
  private let epochMsProvider: @Sendable () -> Int64
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  init(
    config: BffRuntimeConfig, transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore, signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.signer = signer
    self.epochMsProvider = epochMsProvider
  }

  func syncTransaction(_ transaction: StoreKitSignedTransaction) async throws
    -> BffSubscriptionSyncOutcome
  {
    guard let session = await sessionStore.loadSession() else {
      throw StoreKitPurchaseError.notSignedIn
    }
    let route = ConvergedApiRoute.accountSubscriptionSync
    let body = try encoder.encode(
      BffSubscriptionSyncRequestWire(
        signedTransactionJws: transaction.signedTransactionJws, productId: transaction.productId,
        transactionId: transaction.transactionId, environment: transaction.environment
      ))
    let headers = await buildSignedHeaders(route: route, region: session.homeRegion, body: body)
    let url = config.makeRouter(for: session.homeRegion).baseURL().appendingPathComponent(
      route.relativePath)
    let (status, data) = try await transport.fetchData(
      url: url, method: route.method, headers: headers, body: body)
    guard status == 200 else { throw StoreKitPurchaseError.syncFailed(statusCode: status) }
    let decoded = try decoder.decode(BffSubscriptionSyncResponseWire.self, from: data)
    return await persistAndMapOutcome(decoded, session: session)
  }

  private func buildSignedHeaders(
    route: ConvergedApiRoute, region: RegionCode, body: Data
  ) async -> [String: String] {
    var headers = await signer.signRequestAsync(
      method: route.method, path: route.rawValue, region: region,
      nowEpochMs: epochMsProvider(), body: body
    )
    headers["Content-Type"] = "application/json"
    headers["Accept"] = "application/json"
    return headers
  }

  private func persistAndMapOutcome(
    _ decoded: BffSubscriptionSyncResponseWire, session: StoredBffSession
  ) async -> BffSubscriptionSyncOutcome {
    let remainingMc = max(0, decoded.account.remainingMc)
    let summary = AccountSummary(
      displayName: decoded.account.displayName, homeRegion: decoded.account.homeRegion,
      tier: decoded.account.tier, signInMethod: session.signInMethod ?? .email,
      accountIdentifier: session.accountIdentifier, remainingMc: remainingMc,
      supportCode: decoded.account.supportCode ?? session.supportCode
    )
    await sessionStore.updateAccountProfile(
      displayName: summary.displayName, tier: summary.tier, homeRegion: summary.homeRegion,
      remainingMc: remainingMc, supportCode: summary.supportCode
    )
    return BffSubscriptionSyncOutcome(
      synced: decoded.synced, idempotentReplay: decoded.idempotentReplay, summary: summary,
      remainingQuotaPct: decoded.account.resolvedRemainingQuotaPct,
      quotaResetAtEpochMs: decoded.account.quotaResetAtEpochMs
    )
  }
}
