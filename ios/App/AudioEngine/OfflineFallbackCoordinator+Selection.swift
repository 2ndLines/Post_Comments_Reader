import Foundation
import SharedKit

/// Offline brief selection (SDD v2.6 Section 8): main units, then up to `n_brief` informative
/// comments, by upvotes when any exist, otherwise in original order.
extension OfflineFallbackCoordinator {
  public func selectOfflineUnits(for post: CanonicalPost) -> [CanonicalUnit] {
    let skipVideoTranscript = post.videoChapter.videoChapterMode == .skipBgm
    let mainUnits = post.units.filter { unit in
      if unit.unitKind == .videoTranscript { return !skipVideoTranscript }
      return unit.unitKind == .postBody
    }
    let rawComments = post.units.filter { $0.unitKind == .comment }
    let hasPositiveUpvotes = rawComments.contains { $0.upvotes > 0 }
    let filtered = rawComments.enumerated().filter { !isLowInfoJunk($0.element) }

    let ordered: [CanonicalUnit]
    if hasPositiveUpvotes {
      ordered =
        filtered
        .sorted { lhs, rhs in
          if lhs.element.upvotes != rhs.element.upvotes {
            return lhs.element.upvotes > rhs.element.upvotes
          }
          return lhs.offset < rhs.offset
        }
        .map(\.element)
    } else {
      ordered = filtered.map(\.element)
    }
    return mainUnits + Array(ordered.prefix(config.nBrief))
  }

  func isLowInfoJunk(_ unit: CanonicalUnit) -> Bool {
    guard unit.mediaOnlyType == .none else { return false }
    let visible = unit.cleanText.filter { !$0.isWhitespace && !$0.isNewline }
    guard visible.count >= config.minOfflineInfoGraphemes else { return true }
    var counts: [Character: Int] = [:]
    for char in visible { counts[char, default: 0] += 1 }
    guard counts.count > 1 else { return true }
    let total = Double(visible.count)
    var entropy = 0.0
    for count in counts.values {
      let probability = Double(count) / total
      entropy -= probability * log(probability)
    }
    let normalizedEntropy = entropy / log(total)
    return normalizedEntropy < 0.15
  }
}
