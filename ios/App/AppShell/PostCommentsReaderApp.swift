import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  var body: some Scene {
    WindowGroup {
      AppRootView(model: AppRootModel(services: AppServiceContainer.makeProduction()))
    }
  }
}
