import Foundation

/// The one modal shown over the main interface. A single `.sheet(item:)` replaces a chain of
/// `.sheet(isPresented:)` modifiers, which SwiftUI only honours reliably for the last one.
enum RootSheet: Identifiable, Equatable {
  case nowPlaying, playlist, search, notices, addLink

  var id: Self { self }
}

/// Full-screen pages shown over the main interface: one `.fullScreenCover(item:)` for all of them.
enum RootCover: Identifiable, Equatable {
  case settings, browser

  var id: Self { self }
}
