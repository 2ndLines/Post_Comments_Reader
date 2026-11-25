import AVFoundation
import Foundation
import os

/// Audio-session ownership: category setup, activation before output, and deactivation with
/// `.notifyOthersOnDeactivation` once nothing more will play, so an app we interrupted may resume.
///
/// Failures are logged with the operation and the numeric `OSStatus` only (never content, URLs or
/// identities), and a failed category setup is retried on the next start instead of being
/// silently forgotten: without `.playback` the app would stop in the background and obey the
/// silent switch.
extension AVAudioEngineRenderBackend {
  static let sessionLog = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "PostCommentsReader", category: "audio-session")

  enum AudioSessionOperation: String, Sendable {
    case setCategory = "set_category"
    case activate
    case deactivate
    case startEngine = "start_engine"
  }

  /// Sets `.playback` / `.spokenAudio` until it succeeds once.
  func configureSessionCategoryIfNeeded() {
    guard !isSessionCategoryConfigured else { return }
    do {
      try AVAudioSession.sharedInstance().setCategory(
        .playback, mode: .spokenAudio, options: [.allowBluetoothA2DP])
      isSessionCategoryConfigured = true
    } catch {
      recordSessionFailure(.setCategory, error)
    }
  }

  /// Activates the session before the engine starts; returns whether output may start.
  func activateSession() -> Bool {
    configureSessionCategoryIfNeeded()
    do {
      try AVAudioSession.sharedInstance().setActive(true)
      isSessionActive = true
      return true
    } catch {
      recordSessionFailure(.activate, error)
      return false
    }
  }

  public func releaseAudioSession() {
    guard isSessionActive else { return }
    holdSpeechNode()
    earconNode.stop()
    // Deactivating with running I/O fails (`isBusy`); the next start rebuilds the run from the
    // last rendered frame, so stopping the engine loses no position.
    engine.stop()
    do {
      try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      isSessionActive = false
    } catch {
      recordSessionFailure(.deactivate, error)
    }
  }

  func recordSessionFailure(_ operation: AudioSessionOperation, _ error: any Error) {
    sessionFailureCount += 1
    let code = (error as NSError).code
    Self.sessionLog.error(
      "audio session \(operation.rawValue, privacy: .public) failed code=\(code, privacy: .public)")
  }

  /// Diagnostic counter for tests and metrics: how many session operations have failed.
  public func audioSessionFailureCountForTesting() -> Int { sessionFailureCount }
}
