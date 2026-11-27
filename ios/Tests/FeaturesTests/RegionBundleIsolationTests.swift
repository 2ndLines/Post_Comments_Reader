import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct RegionBundleIsolationTests {
  @Test func `PCRHomeRegion plist value resolves deterministically for CN and Global bundles`() {
    let cnRegion = RegionBundleProfile.resolveHomeRegion(
      infoDictionary: ["PCRHomeRegion": "CN-Region"]
    )
    let intlRegion = RegionBundleProfile.resolveHomeRegion(
      infoDictionary: ["PCRHomeRegion": "Global-Region"]
    )
    let fallbackRegion = RegionBundleProfile.resolveHomeRegion(
      infoDictionary: ["PCRHomeRegion": "INVALID"]
    )

    #expect(cnRegion == .cnRegion)
    #expect(intlRegion == .globalRegion)
    #expect(fallbackRegion == RegionBundleProfile.compiledDefaultRegion)
  }

  @Test func `CN region never enables external telemetry and uses MetricKit local policy`() async {
    #expect(RegionBundleProfile.allowsExternalCrashTelemetry(for: .cnRegion) == false)
    #expect(RegionalTelemetryPolicy.policyCode(for: .cnRegion) == "METRICKIT_LOCAL_ONLY_CN")

    let adapter = RegionalCrashTelemetryAdapter(initialRegion: .cnRegion)
    #expect(await adapter.isExternalCrashCollectionEnabled() == false)
  }

  @Test func `Algorithm filing disclosure is shown in CN region and exposes non-empty items`() {
    #expect(RegionBundleProfile.shouldShowAlgorithmFiling(for: .cnRegion) == true)
    let items = RegionBundleProfile.cnAlgorithmFilingItems()
    #expect(items.count >= 2)
    #expect(SettingsDocument.algorithmFiling.sections.count == items.count)
    for section in SettingsDocument.algorithmFiling.sections {
      #expect(!section.heading.isEmpty)
      #expect(!section.body.isEmpty)
    }
  }
}
