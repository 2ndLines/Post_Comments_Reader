import Foundation
import SharedKit
import Testing

/// Placeholder so the interface test target builds and runs; real view-model tests arrive with the UI tickets.
struct FeaturesTestsSmokeTests {
  @Test func `Presentation protocols are visible to feature tests`() {
    #expect(!AuthPhase.signedOut.isSignedIn)
  }
}
