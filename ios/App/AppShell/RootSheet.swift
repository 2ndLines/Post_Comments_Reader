import Foundation

/// The one modal shown over the main interface. A single `.sheet(item:)` replaces a chain of
/// `.sheet(isPresented:)` modifiers, which SwiftUI only honours reliably for the last one.
enum RootSheet: Identifiable, Equatable {
  case nowPlaying, playlist, search, notices, settings, addLink

  var id: Self { self }
}
