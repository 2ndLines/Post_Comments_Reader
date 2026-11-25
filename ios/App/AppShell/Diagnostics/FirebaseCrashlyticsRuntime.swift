import Foundation
import SharedKit

#if canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
  import FirebaseCore
  import FirebaseCrashlytics
#endif

/// Fail-closed wrapper around Firebase Core and Crashlytics.
/// Collection starts disabled via `Info.plist` (`FirebaseCrashlyticsCollectionEnabled = false`)
/// and is enabled strictly for `Global-Region` accounts without ever attaching user identifiers.
enum FirebaseCrashlyticsRuntime {
  @MainActor
  static func configureIfAvailable() {
    guard !isRunningUnitTests else { return }
    #if canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
      guard Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil else {
        return
      }
      if FirebaseApp.app() == nil {
        FirebaseApp.configure()
      }
      // Fail-closed until signed-in account region is confirmed as Global-Region.
      Crashlytics.crashlytics().setCrashlyticsCollectionEnabled(false)
    #endif
  }

  @MainActor
  static func applyCollectionEnabled(_ enabled: Bool, region: RegionCode) {
    guard !isRunningUnitTests else { return }
    #if canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
      guard FirebaseApp.app() != nil else { return }
      let crashlytics = Crashlytics.crashlytics()
      crashlytics.setCrashlyticsCollectionEnabled(enabled)
      if enabled {
        crashlytics.setCustomValue(region.rawValue, forKey: "deploy_region")
      } else {
        crashlytics.deleteUnsentReports()
      }
    #endif
  }

  @MainActor
  static func recordSanitizedNonFatal(_ event: SanitizedDiagnosticEvent) {
    guard !isRunningUnitTests else { return }
    #if canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
      guard FirebaseApp.app() != nil else { return }
      var userInfo: [String: Any] = [
        "fault_category": event.category.rawValue,
        "error_code": event.errorCode,
      ]
      if let traceId = event.traceId {
        userInfo["trace_id"] = traceId
      }
      let nsError = NSError(
        domain: "com.pcr.fault.\(event.module)",
        code: event.httpStatusCode ?? 0,
        userInfo: userInfo
      )
      Crashlytics.crashlytics().record(error: nsError)
    #endif
  }

  private static var isRunningUnitTests: Bool {
    ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
  }
}
