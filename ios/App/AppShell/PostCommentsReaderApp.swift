import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  @State private var rootModel: AppRootModel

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
    let model = AppRootModel(services: services)
    CarPlayAppBridge.shared.attach(rootModel: model)
    _rootModel = State(initialValue: model)
  }

  var body: some Scene {
    WindowGroup {
      AppRootView(model: rootModel)
    }
  }
}
