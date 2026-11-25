import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  @StateObject private var rootModel: AppRootModel

  init() {
    FirebaseCrashlyticsRuntime.configureIfAvailable()
    _rootModel = StateObject(
      wrappedValue: AppRootModel(services: AppServiceContainer.makeProduction()))
  }

  var body: some Scene {
    WindowGroup {
      AppRootView(model: rootModel)
    }
  }
}
