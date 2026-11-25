import IngestKit
import SharedKit
import Testing

struct IngestKitBaselineTests {
  @Test func `Ingest module baseline version matches contracts`() {
    #expect(IngestKitModule.moduleVersion == "2.6.0")
  }
}
