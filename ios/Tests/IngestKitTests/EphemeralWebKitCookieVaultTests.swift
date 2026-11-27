import Foundation
import IngestKit
import Security
import ShareExtensionCore
import SharedKit
import Testing

private actor EphemeralVaultTestDNSResolver: DNSResolving {
  func resolveIPAddresses(for host: String) async throws -> [String] {
    ["104.16.132.229"]
  }
}

private actor StatefulCookieWebContainer: WebPageContainerProtocol {
  private let htmlResponse: String
  private let cookiesProducedAfterLoad: [HTTPCookiePayload]
  private(set) var injectedCookies: [HTTPCookiePayload] = []
  private var currentCookies: [HTTPCookiePayload] = []
  private(set) var didTeardown = false
  private(set) var didPurgeCache = false

  init(htmlResponse: String, cookiesProducedAfterLoad: [HTTPCookiePayload]) {
    self.htmlResponse = htmlResponse
    self.cookiesProducedAfterLoad = cookiesProducedAfterLoad
  }

  var usesNonPersistentDataStore: Bool {
    true
  }

  func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async {
    injectedCookies = cookies
    currentCookies = cookies
  }

  func extractCookies(forDomain domain: String) async -> [HTTPCookiePayload] {
    guard !didTeardown, !didPurgeCache else { return [] }
    let target = domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
    return currentCookies.filter { item in
      let cookieHost = item.domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))
        .lowercased()
      return cookieHost == target
        || target.hasSuffix("." + cookieHost)
        || cookieHost.hasSuffix("." + target)
    }
  }

  func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String {
    try Task.checkCancellation()
    if !cookiesProducedAfterLoad.isEmpty {
      currentCookies = cookiesProducedAfterLoad
    }
    return htmlResponse
  }

  func cancelAndTeardown() async {
    didTeardown = true
    currentCookies.removeAll()
  }

  func purgeWebsiteData() async {
    didPurgeCache = true
    currentCookies.removeAll()
  }
}

private actor ScriptedCookieContainerFactory: WebPageContainerCreating {
  private var queuedSpecs: [(html: String, cookies: [HTTPCookiePayload])]
  private let fallbackHTML: String
  private(set) var createdContainers: [StatefulCookieWebContainer] = []

  init(
    queuedSpecs: [(html: String, cookies: [HTTPCookiePayload])],
    fallbackHTML: String = "<html><body></body></html>"
  ) {
    self.queuedSpecs = queuedSpecs
    self.fallbackHTML = fallbackHTML
  }

  func makeContainer() async -> any WebPageContainerProtocol {
    let spec: (html: String, cookies: [HTTPCookiePayload])
    if queuedSpecs.isEmpty {
      spec = (html: fallbackHTML, cookies: [])
    } else {
      spec = queuedSpecs.removeFirst()
    }
    let container = StatefulCookieWebContainer(
      htmlResponse: spec.html,
      cookiesProducedAfterLoad: spec.cookies
    )
    createdContainers.append(container)
    return container
  }
}

struct EphemeralWebKitCookieVaultTests {
  @Test
  func keychainSaveAttributesEnforceDeviceOnlyAndForbidCloudSync() {
    let payload = Data("hardware_vault_cookie_blob".utf8)
    let attributes = SystemKeychainVault.buildGenericPasswordSaveAttributes(
      serviceIdentifier: "com.pcr.app.exclusive-vault",
      accountKey: "cookie.www.zhihu.com",
      data: payload
    )

    let accessible = attributes[kSecAttrAccessible as String] as? String
    #expect(accessible == (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String))

    let syncRef = attributes[kSecAttrSynchronizable as String] as CFTypeRef?
    #expect(syncRef === kCFBooleanFalse)
    let syncBool = attributes[kSecAttrSynchronizable as String] as? Bool
    #expect(syncBool == false)
  }

  @Test
  @MainActor
  func systemWebKitContainerUsesNonPersistentStoreAndLeavesZeroDiskCookies() async throws {
    let secretMarker = "ephemeral_cookie_secret_v52"
    let container = SystemWebKitContainer()
    #expect(await container.usesNonPersistentDataStore == true)

    let secretCookie = HTTPCookiePayload(
      name: "pcr_ephemeral_sid",
      value: secretMarker,
      domain: ".zhihu.com",
      path: "/",
      isSecure: true,
      isHTTPOnly: true
    )
    await container.injectMemoryCookies([secretCookie])

    let extractedInMemory = await container.extractCookies(forDomain: "www.zhihu.com")
    #expect(extractedInMemory.count == 1)
    #expect(extractedInMemory.first?.name == "pcr_ephemeral_sid")
    #expect(extractedInMemory.first?.value == secretMarker)
    #expect(extractedInMemory.first?.isSecure == true)

    let unrelatedDomainCookies = await container.extractCookies(forDomain: "notzhihu.com")
    #expect(unrelatedDomainCookies.isEmpty)

    await container.purgeWebsiteData()
    await container.cancelAndTeardown()

    let afterTeardown = await container.extractCookies(forDomain: "www.zhihu.com")
    #expect(afterTeardown.isEmpty)

    let secretBytes = Data(secretMarker.utf8)
    let candidateDirs = [
      NSHomeDirectory() + "/Library/WebKit",
      NSHomeDirectory() + "/Library/Cookies",
    ]
    for dirPath in candidateDirs {
      let leakedFiles = Self.findCookieArtifactsContainingSecret(
        underDirectoryPath: dirPath,
        secretBytes: secretBytes
      )
      #expect(
        leakedFiles.isEmpty,
        "Ephemeral cookie secret must never touch disk under \(dirPath), found: \(leakedFiles)"
      )
    }
  }

  @Test
  func interactiveLoginPersistsToKeychainReinjectsOnCaptureAndBlocksBackground() async throws {
    let postHTML = """
      <html lang="zh-CN"><body>
        <article data-pcr-role="post" data-unit-id="u_vault_post" data-author-id="author_1">
          登录后受保护帖子正文
        </article>
        <div data-pcr-role="comment" data-unit-id="u_vault_c1" data-author-id="commenter_1">
          首条受保护评论
        </div>
      </body></html>
      """
    let initialCookie = HTTPCookiePayload(
      name: "z_c0",
      value: "session_token_initial_v1",
      domain: ".zhihu.com",
      path: "/",
      isSecure: true,
      isHTTPOnly: true
    )
    let rotatedCookie = HTTPCookiePayload(
      name: "z_c0",
      value: "session_token_rotated_v2",
      domain: ".zhihu.com",
      path: "/",
      isSecure: true,
      isHTTPOnly: true
    )

    let factory = ScriptedCookieContainerFactory(
      queuedSpecs: [
        (html: "<html><body>Login Succeeded</body></html>", cookies: [initialCookie]),
        (html: postHTML, cookies: [rotatedCookie]),
      ],
      fallbackHTML: postHTML
    )
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(nPrePosts: 3, cBatchComments: 70, extGrabTimeoutMs: 2_500),
      publicPolicy: .defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: EphemeralVaultTestDNSResolver()),
      keychain: keychain,
      containerFactory: factory,
      domExtractor: DeterministicDOMExtractor()
    )

    let loginURL = try #require(URL(string: "https://www.zhihu.com/signin"))
    let postURL = try #require(URL(string: "https://www.zhihu.com/question/52001"))

    await extractor.setForegroundScreenActive(true)
    let capturedCookies = try await extractor.completeInteractiveLogin(
      url: loginURL,
      sourceDomain: "www.zhihu.com"
    )
    #expect(capturedCookies == [initialCookie])
    #expect(await extractor.activeInstanceCount() == 0)

    let storedDataAfterLogin = try #require(
      try await keychain.loadSecret(accountKey: "cookie.www.zhihu.com")
    )
    let decodedAfterLogin = try JSONDecoder().decode(
      [HTTPCookiePayload].self, from: storedDataAfterLogin)
    #expect(decodedAfterLogin == [initialCookie])

    let post = try await extractor.extractSinglePost(
      url: postURL,
      sourceDomain: "www.zhihu.com"
    )
    #expect(post.clientCacheDomain == .privateDomain)
    #expect(post.units.count == 2)
    #expect(await extractor.activeInstanceCount() == 0)

    let containers = await factory.createdContainers
    #expect(containers.count == 2)
    #expect(await containers[0].didTeardown)
    #expect(await containers[0].didPurgeCache)
    #expect(await containers[1].injectedCookies == [initialCookie])
    #expect(await containers[1].didTeardown)
    #expect(await containers[1].didPurgeCache)

    let storedAfterRotation = try #require(
      try await keychain.loadSecret(accountKey: "cookie.www.zhihu.com")
    )
    let decodedAfterRotation = try JSONDecoder().decode(
      [HTTPCookiePayload].self, from: storedAfterRotation)
    #expect(decodedAfterRotation == [rotatedCookie])

    await extractor.handleDidEnterBackground()
    #expect(await extractor.activeInstanceCount() == 0)

    await #expect(throws: IngestError.backgroundExecutionForbidden) {
      _ = try await extractor.completeInteractiveLogin(
        url: loginURL,
        sourceDomain: "www.zhihu.com"
      )
    }
    await #expect(throws: IngestError.backgroundExecutionForbidden) {
      _ = try await extractor.extractSinglePost(
        url: postURL,
        sourceDomain: "www.zhihu.com"
      )
    }
  }

  @Test
  func interactiveLoginThrowsWhenNoCookiesExtractedAndStillPurgesContainer() async throws {
    let factory = ScriptedCookieContainerFactory(
      queuedSpecs: [(html: "<html><body>Still Logged Out</body></html>", cookies: [])]
    )
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: EphemeralVaultTestDNSResolver()),
      keychain: keychain,
      containerFactory: factory
    )
    await extractor.setForegroundScreenActive(true)

    let loginURL = try #require(URL(string: "https://www.zhihu.com/signin"))
    await #expect(throws: IngestError.emptyExtractedContent) {
      _ = try await extractor.completeInteractiveLogin(
        url: loginURL,
        sourceDomain: "www.zhihu.com"
      )
    }
    #expect(await extractor.activeInstanceCount() == 0)
    #expect(await extractor.cachePurgeCount() >= 1)
    #expect(try await keychain.loadSecret(accountKey: "cookie.www.zhihu.com") == nil)
  }

  private static func findCookieArtifactsContainingSecret(
    underDirectoryPath directoryPath: String,
    secretBytes: Data
  ) -> [String] {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: directoryPath, isDirectory: &isDir), isDir.boolValue else {
      return []
    }
    let rootURL = URL(fileURLWithPath: directoryPath, isDirectory: true)
    guard
      let enumerator = fm.enumerator(
        at: rootURL,
        includingPropertiesForKeys: [.isRegularFileKey],
        options: [.skipsPackageDescendants]
      )
    else {
      return []
    }

    var matches: [String] = []
    for case let fileURL as URL in enumerator {
      let name = fileURL.lastPathComponent.lowercased()
      let isCookieFile =
        name.hasSuffix(".binarycookies")
        || name.contains("cookies.sqlite")
        || name.contains("cookie")
      guard
        isCookieFile
          || (try? fileURL.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true
      else {
        continue
      }
      if let data = try? Data(contentsOf: fileURL), data.range(of: secretBytes) != nil {
        matches.append(fileURL.path)
      }
    }
    return matches
  }
}
