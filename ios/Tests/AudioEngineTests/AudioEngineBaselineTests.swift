import SharedKit
import XCTest

@testable import PostCommentsReader

final class AudioEngineBaselineTests: XCTestCase {
  func testPlaybackStubTransitionsToBufferingAndPaused() async throws {
    let engine = PlaybackEngineStub()
    let initialState = await engine.currentState()
    XCTAssertEqual(initialState, .idle)
    try await engine.startPlayback(
      postId: "sample_bifl_espresso_01", preferences: DirectorPreferences())
    let bufferingState = await engine.currentState()
    XCTAssertEqual(bufferingState, .buffering(postId: "sample_bifl_espresso_01"))
  }
}
