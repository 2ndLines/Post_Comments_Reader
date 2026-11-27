import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  @StateObject private var rootModel: AppRootModel

  init() {
    ExternalCrashTelemetryRuntime.configureIfAvailable()
    let services: AppServiceContainer
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--uitest") {
        services = AppServiceContainer.makeUITestStub(arguments: ProcessInfo.processInfo.arguments)
      } else {
        services = AppServiceContainer.makeProduction()
      }
    #else
      services = AppServiceContainer.makeProduction()
    #endif
    _rootModel = StateObject(wrappedValue: AppRootModel(services: services))
  }

  var body: some Scene {
    WindowGroup {
      AppRootView(model: rootModel)
    }
  }
}
