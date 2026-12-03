import PostCommentsCore
import SharedKit
import SwiftUI

@main
struct PostCommentsReaderApp: App {
  @State private var rootModel: AppRootModel

  init() {
    #if PCR_REGION_CN
      RegionBundleProfile.configureCompiledRegion(isCnBinary: true)
      ExternalCrashTelemetryRuntime.install(nil)
    #else
      RegionBundleProfile.configureCompiledRegion(isCnBinary: false)
      ExternalCrashTelemetryRuntime.install(FirebaseCrashlyticsTelemetrySink())
    #endif
    ExternalCrashTelemetryRuntime.configureIfAvailable()
    let model = AppRootModel.makeDefault(processArguments: ProcessInfo.processInfo.arguments)
    CarPlayAppBridge.shared.attach(rootModel: model)
    _rootModel = State(initialValue: model)
  }

  var body: some Scene {
    WindowGroup {
      AppRootView(model: rootModel)
    }
  }
}
