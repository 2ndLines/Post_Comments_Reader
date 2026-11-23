import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  var body: some Scene {
    WindowGroup {
      AppRootView(
        model: AppRootModel(authenticator: Self.makeAuthenticator(), epochMsProvider: Self.epochMs))
    }
  }

  private static func makeAuthenticator() -> any AccountAuthenticating {
    #if DEBUG
      DevelopmentAccountAuthenticator()
    #else
      UnconfiguredAccountAuthenticator()
    #endif
  }

  nonisolated private static func epochMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }
}
