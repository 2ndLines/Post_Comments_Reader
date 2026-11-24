import Combine
import Foundation
import SharedKit

@MainActor
final class SearchViewModel: ObservableObject {
  enum Phase: Equatable {
    case idle
    case results([PostCardModel])
    case empty
  }

  @Published var query = ""
  @Published private(set) var phase: Phase = .idle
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
