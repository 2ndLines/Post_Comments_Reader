import CryptoKit
import Darwin
import Foundation

public struct SealedInboxEnvelope: Codable, Sendable, Equatable {
  public let envelopeVersion: Int
  public let envelopeId: String
  public let createdAtEpochMs: Int64
  public let ephemeralPublicKeyB64: String
  public let nonceB64: String
  public let ciphertextB64: String
  public let tagB64: String

  enum CodingKeys: String, CodingKey {
    case envelopeVersion = "envelope_version"
    case envelopeId = "envelope_id"
    case createdAtEpochMs = "created_at_epoch_ms"
    case ephemeralPublicKeyB64 = "ephemeral_public_key_b64"
    case nonceB64 = "nonce_b64"
    case ciphertextB64 = "ciphertext_b64"
    case tagB64 = "tag_b64"
  }
}

public enum InboxEnvelopePayload: Codable, Sendable, Equatable {
  case grabbedPublicPost(CanonicalPost)
  case deferredLoginRequiredUrl(url: String, sourceDomain: String)
}

public enum InboxEnvelopeCrypto {
  private static let hkdfInfo = Data("pcr.inbox.envelope.v1".utf8)

  public static func generateKeyPair() -> (privateKeyRaw: Data, publicKeyRaw: Data) {
    let priv = Curve25519.KeyAgreement.PrivateKey()
    return (priv.rawRepresentation, priv.publicKey.rawRepresentation)
  }

  public static func seal(
    payload: InboxEnvelopePayload,
    recipientPublicKeyRaw: Data,
    envelopeId: String = UUID().uuidString,
    nowEpochMs: Int64
  ) throws(StorageSecurityError) -> SealedInboxEnvelope {
    let recipientPub: Curve25519.KeyAgreement.PublicKey
    do {
      recipientPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: recipientPublicKeyRaw)
    } catch {
      throw .envelopeTamperedOrInvalid
    }

    let ephemeralPriv = Curve25519.KeyAgreement.PrivateKey()
    let ephemeralPubRaw = ephemeralPriv.publicKey.rawRepresentation
    let symmetricKey: SymmetricKey
    do {
      let shared = try ephemeralPriv.sharedSecretFromKeyAgreement(with: recipientPub)
      symmetricKey = shared.hkdfDerivedSymmetricKey(
        using: SHA256.self,
        salt: ephemeralPubRaw,
        sharedInfo: hkdfInfo,
        outputByteCount: 32
      )
    } catch {
      throw .envelopeTamperedOrInvalid
    }

    let plaintext: Data
    let sealedBox: AES.GCM.SealedBox
    do {
      plaintext = try JSONEncoder().encode(payload)
      let aad = Data("\(envelopeId)|\(nowEpochMs)".utf8)
      sealedBox = try AES.GCM.seal(plaintext, using: symmetricKey, authenticating: aad)
    } catch {
      throw .ioFailure(reason: "Failed to seal inbox payload")
    }

    return SealedInboxEnvelope(
      envelopeVersion: 1,
      envelopeId: envelopeId,
      createdAtEpochMs: nowEpochMs,
      ephemeralPublicKeyB64: ephemeralPubRaw.base64EncodedString(),
      nonceB64: sealedBox.nonce.withUnsafeBytes { Data($0).base64EncodedString() },
      ciphertextB64: sealedBox.ciphertext.base64EncodedString(),
      tagB64: sealedBox.tag.base64EncodedString()
    )
  }

  public static func open(
    envelope: SealedInboxEnvelope,
    recipientPrivateKeyRaw: Data
  ) throws(StorageSecurityError) -> InboxEnvelopePayload {
    guard envelope.envelopeVersion == 1,
      let ephPubRaw = Data(base64Encoded: envelope.ephemeralPublicKeyB64),
      let nonceData = Data(base64Encoded: envelope.nonceB64),
      let ciphertext = Data(base64Encoded: envelope.ciphertextB64),
      let tag = Data(base64Encoded: envelope.tagB64)
    else {
      throw .envelopeTamperedOrInvalid
    }

    do {
      let recipientPriv = try Curve25519.KeyAgreement.PrivateKey(
        rawRepresentation: recipientPrivateKeyRaw)
      let ephPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephPubRaw)
      let shared = try recipientPriv.sharedSecretFromKeyAgreement(with: ephPub)
      let symmetricKey = shared.hkdfDerivedSymmetricKey(
        using: SHA256.self,
        salt: ephPubRaw,
        sharedInfo: hkdfInfo,
        outputByteCount: 32
      )
      let nonce = try AES.GCM.Nonce(data: nonceData)
      let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
      let aad = Data("\(envelope.envelopeId)|\(envelope.createdAtEpochMs)".utf8)
      let decrypted = try AES.GCM.open(box, using: symmetricKey, authenticating: aad)
      return try JSONDecoder().decode(InboxEnvelopePayload.self, from: decrypted)
    } catch {
      throw .envelopeTamperedOrInvalid
    }
  }

  public static func atomicDeliverToInbox(
    envelope: SealedInboxEnvelope,
    inboxDirectory: URL
  ) throws(StorageSecurityError) -> URL {
    let fileManager = FileManager.default
    do {
      try fileManager.createDirectory(at: inboxDirectory, withIntermediateDirectories: true)
      let data = try JSONEncoder().encode(envelope)
      let tmpUrl = inboxDirectory.appendingPathComponent("tmp_\(envelope.envelopeId).env")
      let readyUrl = inboxDirectory.appendingPathComponent(
        "ready_\(envelope.createdAtEpochMs)_\(envelope.envelopeId).env"
      )
      let fileDescriptor = Darwin.open(tmpUrl.path, O_WRONLY | O_CREAT | O_TRUNC, 0o600)
      guard fileDescriptor >= 0 else {
        throw StorageSecurityError.ioFailure(reason: "open tmp failed")
      }
      defer { _ = Darwin.close(fileDescriptor) }
      let written = data.withUnsafeBytes { ptr -> Int in
        guard let base = ptr.baseAddress else { return 0 }
        return Darwin.write(fileDescriptor, base, data.count)
      }
      guard written == data.count, Darwin.fsync(fileDescriptor) == 0 else {
        throw StorageSecurityError.ioFailure(reason: "fsync failed")
      }
      try fileManager.moveItem(at: tmpUrl, to: readyUrl)
      return readyUrl
    } catch let err as StorageSecurityError {
      throw err
    } catch {
      throw .ioFailure(reason: error.localizedDescription)
    }
  }
}
