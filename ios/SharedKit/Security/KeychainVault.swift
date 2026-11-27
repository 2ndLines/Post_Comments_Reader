import Foundation
import Security

/// Main-App-exclusive hardware-backed Keychain storage.
/// Enforces kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly and forbids cloud sync.
public actor SystemKeychainVault: KeychainStoring {
  private let serviceIdentifier: String

  public init(serviceIdentifier: String = "com.pcr.app.exclusive-vault") {
    self.serviceIdentifier = serviceIdentifier
  }

  public nonisolated static func buildGenericPasswordSaveAttributes(
    serviceIdentifier: String,
    accountKey: String,
    data: Data
  ) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceIdentifier,
      kSecAttrAccount as String: accountKey,
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
    ]
  }

  public func saveSecret(_ data: Data, accountKey: String) throws(StorageSecurityError) {
    try deleteSecret(accountKey: accountKey)
    let query = Self.buildGenericPasswordSaveAttributes(
      serviceIdentifier: serviceIdentifier,
      accountKey: accountKey,
      data: data
    )
    let status = SecItemAdd(query as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw .keychainOperationFailed(status: status)
    }
  }

  public func loadSecret(accountKey: String) throws(StorageSecurityError) -> Data? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceIdentifier,
      kSecAttrAccount as String: accountKey,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var result: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound {
      return nil
    }
    guard status == errSecSuccess else {
      throw .keychainOperationFailed(status: status)
    }
    return result as? Data
  }

  public func deleteSecret(accountKey: String) throws(StorageSecurityError) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceIdentifier,
      kSecAttrAccount as String: accountKey,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
    ]
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw .keychainOperationFailed(status: status)
    }
  }

  public func wipeAllSecrets() throws(StorageSecurityError) {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: serviceIdentifier,
    ]
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw .keychainOperationFailed(status: status)
    }
  }
}

/// Deterministic actor-isolated Keychain substitute for parallel unit testing.
public actor InMemoryKeychainVault: KeychainStoring {
  private var secrets: [String: Data] = [:]

  public init() {}

  public func saveSecret(_ data: Data, accountKey: String) throws(StorageSecurityError) {
    secrets[accountKey] = data
  }

  public func loadSecret(accountKey: String) throws(StorageSecurityError) -> Data? {
    secrets[accountKey]
  }

  public func deleteSecret(accountKey: String) throws(StorageSecurityError) {
    secrets.removeValue(forKey: accountKey)
  }

  public func wipeAllSecrets() throws(StorageSecurityError) {
    secrets.removeAll()
  }
}
