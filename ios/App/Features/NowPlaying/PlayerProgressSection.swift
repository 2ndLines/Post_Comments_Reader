import SwiftUI

/// The progress bar and the elapsed and remaining times. It alone observes the playback clock.
struct PlayerProgressSection: View {
  @ObservedObject var clock: PlaybackClock
  let totalDurationMs: Int

  private var fraction: Double {
    totalDurationMs == 0 ? 0 : min(1, Double(clock.elapsedMs) / Double(totalDurationMs))
  }

  var body: some View {
    VStack(spacing: 6) {
      ProgressTrack(fraction: fraction)
      HStack {
        Text(NowPlayingViewModel.format(milliseconds: clock.elapsedMs))
        Spacer()
        Text(
          NowPlayingViewModel.format(milliseconds: max(0, totalDurationMs - clock.elapsedMs)))
      }
      .dsText(.caption).monospacedDigit().foregroundStyle(DSColor.mutedForeground)
    }
  }
}
