import Foundation

/// Unified client-side fault taxonomy separating true offline state from backend/security/local issues.
public enum AppFaultCategory: String, Codable, Sendable, Equatable, CaseIterable {
  case offline = "OFFLINE"
  case serviceUnavailable = "SERVICE_UNAVAILABLE"
  case securityCheckFailed = "SECURITY_CHECK_FAILED"
  case authExpired = "AUTH_EXPIRED"
  case entitlementOrQuota = "ENTITLEMENT_OR_QUOTA"
  case rateLimited = "RATE_LIMITED"
  case contractOrData = "CONTRACT_OR_DATA"
  case localStorageOrDevice = "LOCAL_STORAGE_OR_DEVICE"
}

/// Normalized fault produced by the unified client classifier.
public struct AppFault: Sendable, Equatable {
  public let category: AppFaultCategory
  public let errorCode: String
  public let httpStatusCode: Int?
  public let traceId: String?
  public let userMessage: String

  public init(
    category: AppFaultCategory,
    errorCode: String,
    httpStatusCode: Int? = nil,
    traceId: String? = nil,
    userMessage: String
  ) {
    self.category = category
    self.errorCode = errorCode
    self.httpStatusCode = httpStatusCode
    self.traceId = traceId
    self.userMessage = userMessage
  }
}

/// Strictly whitelisted local diagnostic record. Never stores post/comment text, raw URLs, email,
/// user identity, cookies, or access tokens.
public struct SanitizedDiagnosticEvent: Codable, Sendable, Equatable, Identifiable {
  public let id: String
  public let timestampEpochMs: Int64
  public let module: String
  public let category: AppFaultCategory
  public let errorCode: String
  public let httpStatusCode: Int?
  public let traceId: String?
  public let appVersion: String
  public let osVersion: String

  public init(
    id: String,
    timestampEpochMs: Int64,
    module: String,
    category: AppFaultCategory,
    errorCode: String,
    httpStatusCode: Int? = nil,
    traceId: String? = nil,
    appVersion: String,
    osVersion: String
  ) {
    self.id = id
    self.timestampEpochMs = timestampEpochMs
    self.module = module
    self.category = category
    self.errorCode = errorCode
    self.httpStatusCode = httpStatusCode
    self.traceId = traceId
    self.appVersion = appVersion
    self.osVersion = osVersion
  }
}

public enum DiagnosticCheckState: String, Sendable, Equatable {
  case healthy
  case warning
  case failed
}

/// Result snapshot of an on-demand connectivity and storage self-check.
public struct ConnectivityCheckSnapshot: Sendable, Equatable {
  public let checkedAtEpochMs: Int64
  public let networkState: DiagnosticCheckState
  public let networkSummary: String
  public let serviceState: DiagnosticCheckState
  public let serviceSummary: String
  public let serviceLatencyMs: Int?
  public let storageState: DiagnosticCheckState
  public let storageSummary: String
  public let activeRegion: RegionCode
  public let telemetryModeSummary: String

  public init(
    checkedAtEpochMs: Int64,
    networkState: DiagnosticCheckState,
    networkSummary: String,
    serviceState: DiagnosticCheckState,
    serviceSummary: String,
    serviceLatencyMs: Int? = nil,
    storageState: DiagnosticCheckState,
    storageSummary: String,
    activeRegion: RegionCode,
    telemetryModeSummary: String
  ) {
    self.checkedAtEpochMs = checkedAtEpochMs
    self.networkState = networkState
    self.networkSummary = networkSummary
    self.serviceState = serviceState
    self.serviceSummary = serviceSummary
    self.serviceLatencyMs = serviceLatencyMs
    self.storageState = storageState
    self.storageSummary = storageSummary
    self.activeRegion = activeRegion
    self.telemetryModeSummary = telemetryModeSummary
  }
}

/// Regional compliance gate for crash telemetry: MetricKit runs in all regions while external
/// telemetry is strictly limited to `Global-Region` to keep `CN-Region` data domestic.
public enum RegionalTelemetryPolicy: Sendable {
  public static func allowsExternalCrashTelemetry(for region: RegionCode) -> Bool {
    region == .globalRegion
  }

  public static func policyCode(for region: RegionCode) -> String {
    allowsExternalCrashTelemetry(for: region)
      ? "METRICKIT_AND_CRASHLYTICS_ANON"
      : "METRICKIT_LOCAL_ONLY_CN"
  }
}
