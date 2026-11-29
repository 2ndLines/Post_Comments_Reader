import Foundation
import Observation

/// Re-arming `withObservationTracking` loop: the iOS 18 replacement for `$property.sink` on
/// `@Observable` models (`Observations` needs iOS 26).
///
/// `read` runs on the main actor and every observable property it touches is tracked. Whenever one
/// of them changes, `read` is evaluated again after the mutation lands and `onChange` receives the
/// new value, skipped when it equals the previous one. Call `cancel()` (or drop the loop) to stop.
@MainActor
final class ObservationLoop {
  private var isActive = true

  init<Value: Equatable & Sendable>(
    emitInitial: Bool = true,
    read: @escaping @MainActor @Sendable () -> Value,
    onChange: @escaping @MainActor @Sendable (Value) -> Void
  ) {
    let initial = track(read: read, onChange: onChange)
    lastEmitted = initial
    if emitInitial { onChange(initial) }
  }

  func cancel() { isActive = false }

  private func track<Value: Equatable & Sendable>(
    read: @escaping @MainActor @Sendable () -> Value,
    onChange: @escaping @MainActor @Sendable (Value) -> Void
  ) -> Value {
    withObservationTracking {
      read()
    } onChange: { [weak self] in
      // Fires before the mutation is applied; re-read on the main actor once it has landed.
      Task { @MainActor [weak self] in
        self?.rearm(read: read, onChange: onChange)
      }
    }
  }

  private var lastEmitted: (any Sendable)?

  private func rearm<Value: Equatable & Sendable>(
    read: @escaping @MainActor @Sendable () -> Value,
    onChange: @escaping @MainActor @Sendable (Value) -> Void
  ) {
    guard isActive else { return }
    let value = track(read: read, onChange: onChange)
    if let previous = lastEmitted as? Value, previous == value { return }
    lastEmitted = value
    onChange(value)
  }
}
