import Foundation
import ShareExtensionCore

extension OnDemandWebKitExtractor {
  public static func cookieAccountKey(forDomain domain: String) -> String {
    var normalized = PublicSourcePolicy.normalizeHost(domain)
    while normalized.hasPrefix(".") {
      normalized.removeFirst()
    }
    return "cookie.\(normalized)"
  }

  /// Scans `<libraryDirectory>/WebKit` and `<libraryDirectory>/Cookies` (ignoring `.DS_Store`)
  /// and returns sorted relative file paths so diagnostics and tests can assert zero disk residue.
  public static func scanSandboxPersistentWebArtifacts(libraryDirectory: URL) -> [String] {
    let fileManager = FileManager.default
    let baseURL = libraryDirectory.resolvingSymlinksInPath().standardizedFileURL
    let basePrefix = baseURL.path.hasSuffix("/") ? baseURL.path : baseURL.path + "/"
    var artifacts: [String] = []
    for folderName in ["WebKit", "Cookies"] {
      let folderURL = baseURL.appendingPathComponent(folderName, isDirectory: true)
      artifacts.append(
        contentsOf: collectArtifacts(
          in: folderURL,
          basePrefix: basePrefix,
          fileManager: fileManager
        )
      )
    }
    return artifacts.sorted()
  }

  private static func collectArtifacts(
    in folderURL: URL,
    basePrefix: String,
    fileManager: FileManager
  ) -> [String] {
    var isDirectory: ObjCBool = false
    guard fileManager.fileExists(atPath: folderURL.path, isDirectory: &isDirectory) else {
      return []
    }
    if !isDirectory.boolValue {
      return folderURL.lastPathComponent == ".DS_Store" ? [] : [folderURL.lastPathComponent]
    }
    guard
      let enumerator = fileManager.enumerator(
        at: folderURL,
        includingPropertiesForKeys: [.isDirectoryKey],
        options: []
      )
    else {
      return []
    }
    var collected: [String] = []
    for case let itemURL as URL in enumerator {
      if let relativePath = relativeArtifactPath(for: itemURL, basePrefix: basePrefix) {
        collected.append(relativePath)
      }
    }
    return collected
  }

  private static func relativeArtifactPath(for itemURL: URL, basePrefix: String) -> String? {
    if itemURL.lastPathComponent == ".DS_Store" {
      return nil
    }
    let values = try? itemURL.resourceValues(forKeys: [.isDirectoryKey])
    if values?.isDirectory == true {
      return nil
    }
    let resolvedPath = itemURL.resolvingSymlinksInPath().standardizedFileURL.path
    if resolvedPath.hasPrefix(basePrefix) {
      return String(resolvedPath.dropFirst(basePrefix.count))
    }
    return itemURL.lastPathComponent
  }
}
