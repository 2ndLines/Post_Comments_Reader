import Foundation

/// Fast linear HTML text extractor & entity decoder without WebKit or NSAttributedString overhead.
public enum HTMLTextDecoder {
  private static let namedEntities: [String: Character] = [
    "amp": "&",
    "lt": "<",
    "gt": ">",
    "quot": "\"",
    "apos": "'",
    "nbsp": " ",
  ]

  public static func hasMediaImageMarkup(_ htmlFragment: String) -> Bool {
    let lower = htmlFragment.lowercased()
    return lower.contains("<img") || lower.contains("<picture")
      || lower.contains("data-has-image=\"true\"")
  }

  public static func stripHiddenBlocksOnly(from html: String) -> String {
    var result = String()
    result.reserveCapacity(html.count)
    var index = html.startIndex

    while index < html.endIndex {
      if html[index] == "<", let jumpIndex = skipHiddenBlockIfPresent(in: html, from: index) {
        index = jumpIndex
        continue
      }
      result.append(html[index])
      index = html.index(after: index)
    }
    return result
  }

  public static func extractCleanPlainText(from htmlFragment: String) -> String {
    let stripped = stripTagsAndHiddenBlocks(htmlFragment)
    let decoded = decodeEntities(stripped)
    return normalizeWhitespace(decoded)
  }

  private static func stripTagsAndHiddenBlocks(_ html: String) -> String {
    var result = String()
    result.reserveCapacity(html.count / 2 + 16)
    var index = html.startIndex

    while index < html.endIndex {
      let character = html[index]
      if character == "<" {
        if let jumpIndex = skipHiddenBlockIfPresent(in: html, from: index) {
          index = jumpIndex
          continue
        }
        if let closeTag = html[index...].firstIndex(of: ">") {
          result.append(" ")
          index = html.index(after: closeTag)
          continue
        }
      }
      result.append(character)
      index = html.index(after: index)
    }
    return result
  }

  private static func skipHiddenBlockIfPresent(in html: String, from start: String.Index)
    -> String.Index?
  {
    let slice = html[start...]
    if slice.hasPrefix("<!--") {
      if let endRange = html.range(of: "-->", range: start..<html.endIndex) {
        return endRange.upperBound
      }
      return html.endIndex
    }
    for blockTag in ["<script", "<style", "<noscript", "<svg"]
    where slice.range(of: blockTag, options: [.anchored, .caseInsensitive]) != nil {
      let closeMarker = "</" + blockTag.dropFirst() + ">"
      if let endRange = html.range(
        of: closeMarker, options: [.caseInsensitive], range: start..<html.endIndex)
      {
        return endRange.upperBound
      }
      return html.endIndex
    }
    return nil
  }

  public static func decodeEntities(_ text: String) -> String {
    guard text.contains("&") else { return text }
    var output = String()
    output.reserveCapacity(text.count)
    var index = text.startIndex

    while index < text.endIndex {
      let character = text[index]
      if character == "&", let semi = text[index...].firstIndex(of: ";") {
        let distance = text.distance(from: index, to: semi)
        if distance >= 2 && distance <= 10 {
          let token = String(text[text.index(after: index)..<semi])
          if let resolved = resolveEntityToken(token) {
            output.append(resolved)
            index = text.index(after: semi)
            continue
          }
        }
      }
      output.append(character)
      index = text.index(after: index)
    }
    return output
  }

  private static func resolveEntityToken(_ token: String) -> Character? {
    if let named = namedEntities[token.lowercased()] {
      return named
    }
    if token.hasPrefix("#x") || token.hasPrefix("#X") {
      if let code = UInt32(token.dropFirst(2), radix: 16), let scalar = UnicodeScalar(code) {
        return Character(scalar)
      }
    } else if token.hasPrefix("#") {
      if let code = UInt32(token.dropFirst(), radix: 10), let scalar = UnicodeScalar(code) {
        return Character(scalar)
      }
    }
    return nil
  }

  private static func normalizeWhitespace(_ input: String) -> String {
    var output = String()
    output.reserveCapacity(input.count)
    var lastWasSpace = true

    for scalar in input.unicodeScalars {
      let val = scalar.value
      let isAsciiSpace = val == 0x20 || val == 0x09 || val == 0x0A || val == 0x0D
      if isAsciiSpace {
        if !lastWasSpace {
          output.append(" ")
          lastWasSpace = true
        }
      } else {
        output.unicodeScalars.append(scalar)
        lastWasSpace = false
      }
    }
    if lastWasSpace && output.last == " " {
      output.removeLast()
    }
    return output
  }
}
