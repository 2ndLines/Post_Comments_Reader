import SharedKit
import Testing

@testable import PostCommentsReader

struct AudioEngineBaselineTests {
  @Test func `Playback stub transitions to buffering`() async throws {
    let engine = PlaybackEngineStub()
    let initialState = await engine.currentState()
    #expect(initialState == .idle)
    try await engine.startPlayback(
      postId: "sample_bifl_espresso_01", preferences: DirectorPreferences())
    let bufferingState = await engine.currentState()
    #expect(bufferingState == .buffering(postId: "sample_bifl_espresso_01"))
  }
}
