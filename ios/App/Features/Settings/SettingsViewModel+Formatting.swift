import Foundation
import SharedKit

extension SettingsViewModel {
  var activeRegion: RegionCode {
    summary?.homeRegion ?? connectivityCheck?.activeRegion
      ?? RegionBundleProfile.resolveHomeRegion()
  }

  var remainingMc: Int? { summary.map(\.remainingMc) }

  var supportCode: String? {
    guard
      let raw = summary?.supportCode?.trimmingCharacters(in: .whitespacesAndNewlines),
      !raw.isEmpty
    else {
      return nil
    }
    return raw
  }

  func shouldShowAlgorithmFiling(isCnBinary: Bool = RegionBundleProfile.isCnCompiledBinary) -> Bool
  {
    isCnBinary || activeRegion == .cnRegion
  }

  static func formatMegabytes(_ valueMb: Double) -> String {
    if valueMb <= 0.05 { return "0 MB" }
    if valueMb < 10 { return String(format: "%.1f MB", valueMb) }
    return "\(Int(valueMb.rounded())) MB"
  }

  static func defaultDiagnosticExport(
    _ region: RegionCode, _ check: ConnectivityCheckSnapshot?
  ) async -> String {
    _ = region
    _ = check
    return ""
  }
}
