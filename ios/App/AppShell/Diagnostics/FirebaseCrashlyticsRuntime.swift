import Foundation
import SharedKit

#if !PCR_REGION_CN && canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
  import FirebaseCore
  import FirebaseCrashlytics
#endif

/// Region-isolated external crash telemetry facade.
/// In `PostCommentsReaderCN` (`PCR_REGION_CN`), no Firebase or Crashlytics type/symbol is compiled.
enum ExternalCrashTelemetryRuntime {
  @MainActor
  static func configureIfAvailable() {
    #if !PCR_REGION_CN
      FirebaseCrashlyticsRuntime.configureIfAvailable()
    #endif
  }

  @MainActor
  static func applyCollectionEnabled(_ enabled: Bool, region: RegionCode) {
    #if !PCR_REGION_CN
      FirebaseCrashlyticsRuntime.applyCollectionEnabled(enabled, region: region)
    #else
      _ = enabled
      _ = region
    #endif
  }

  @MainActor
  static func recordSanitizedNonFatal(_ event: SanitizedDiagnosticEvent) {
    #if !PCR_REGION_CN
      FirebaseCrashlyticsRuntime.recordSanitizedNonFatal(event)
    #else
      _ = event
    #endif
  }
}

#if !PCR_REGION_CN
  private enum FirebaseCrashlyticsRuntime {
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
        Crashlytics.crashlytics().setCrashlyticsCollectionEnabled(false)
      #endif
    }

    @MainActor
    static func applyCollectionEnabled(_ enabled: Bool, region: RegionCode) {
      guard !isRunningUnitTests else { return }
      #if canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
        guard FirebaseApp.app() != nil else { return }
        let allowed = enabled && RegionBundleProfile.allowsExternalCrashTelemetry(for: region)
        let crashlytics = Crashlytics.crashlytics()
        crashlytics.setCrashlyticsCollectionEnabled(allowed)
        if allowed {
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
#endif
