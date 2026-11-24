import Foundation

/// Full-screen pages shown over the main interface: one `.fullScreenCover(item:)` for all of them.
enum RootCover: Identifiable, Equatable {
  case settings, browser, nowPlaying

  var id: Self { self }
}
