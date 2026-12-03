import Foundation
import PostCommentsCore
import SharedKit

#if !PCR_REGION_CN && canImport(FirebaseCore) && canImport(FirebaseCrashlytics)
  import FirebaseCore
  import FirebaseCrashlytics
#endif

#if !PCR_REGION_CN
  /// Region-isolated external crash telemetry sink compiled only into the International target.
  /// In `PostCommentsReaderCN` (`PCR_REGION_CN`), no Firebase or Crashlytics type/symbol is compiled.
  @MainActor
  struct FirebaseCrashlyticsTelemetrySink: ExternalCrashTelemetrySink {
    func configureIfAvailable() {
      guard !Self.isRunningUnitTests else { return }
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

    func applyCollectionEnabled(_ enabled: Bool, region: RegionCode) {
      guard !Self.isRunningUnitTests else { return }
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

    func recordSanitizedNonFatal(_ event: SanitizedDiagnosticEvent) {
      guard !Self.isRunningUnitTests else { return }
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
