import Foundation
import Observation
import SharedKit

@MainActor
@Observable
final class SearchViewModel {
  enum Phase: Equatable {
    case idle
    case results([PostCardModel])
    case empty
  }

  var query = ""
  private(set) var phase: Phase = .idle
  private let library: any PostLibraryProviding

  init(library: any PostLibraryProviding) { self.library = library }

  func reset() {
    query = ""
    phase = .idle
  }

  func runSearch() async {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      phase = .idle
      return
    }
    let found = await library.search(query: trimmed)
    guard !Task.isCancelled else { return }
    phase = found.isEmpty ? .empty : .results(found)
  }
}
