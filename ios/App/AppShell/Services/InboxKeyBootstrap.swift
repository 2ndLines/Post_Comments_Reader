import CryptoKit
import Foundation
import SharedKit

/// Ensures the Main-App-exclusive ECDH private key exists in Keychain and exports only the
/// corresponding 32-byte public key to the shared App Groups container for ShareExtension sealing.
struct InboxKeyBootstrap: Sendable {
  static let privateKeyAccountKey = "inbox.ecdh.private.v1"
  static let publicKeyFileName = "inbox_public_key.bin"

  let keychain: any KeychainStoring
  let sharedContainerDirectory: URL?

  func ensurePublicKeyExported() async {
    guard let sharedContainerDirectory else { return }
    let publicKeyURL = sharedContainerDirectory.appendingPathComponent(Self.publicKeyFileName)
    do {
      let publicKeyRaw = try await obtainOrGeneratePublicKeyRaw()
      try FileManager.default.createDirectory(
        at: sharedContainerDirectory, withIntermediateDirectories: true)
      try publicKeyRaw.write(to: publicKeyURL, options: .atomic)
    } catch {
      // Best-effort when App Group entitlements are unavailable in unsigned simulator runs.
    }
  }

  private func obtainOrGeneratePublicKeyRaw() async throws -> Data {
    if let existingPrivateRaw = try await keychain.loadSecret(
      accountKey: Self.privateKeyAccountKey)
    {
      let privateKey = try Curve25519.KeyAgreement.PrivateKey(
        rawRepresentation: existingPrivateRaw)
      return privateKey.publicKey.rawRepresentation
    }
    let pair = InboxEnvelopeCrypto.generateKeyPair()
    try await keychain.saveSecret(pair.privateKeyRaw, accountKey: Self.privateKeyAccountKey)
    return pair.publicKeyRaw
  }
}
