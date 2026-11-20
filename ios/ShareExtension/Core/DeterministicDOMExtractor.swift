import CryptoKit
import Foundation
import SharedKit

private struct ExtractedDOMElement {
  let role: String
  let attributes: [String: String]
  let innerHTML: String
}

/// Linear O(n) deterministic DOM unit extractor keeping client parsing well under 120 ms.
public struct DeterministicDOMExtractor: Sendable {
  private static let maxContractUnits = 200
  private static let voidTags: Set<String> = [
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
  ]

  public init() {}

  public func extractPost(
    rawHTML: String,
    sourceURL: URL,
    clientCacheDomain: CacheDomain,
    config: IngestionRuntimeConfig,
    videoChapter: VideoChapterDescriptor = VideoChapterDescriptor(
      hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil)
  ) -> CanonicalPost {
    let sanitizedHTML = HTMLTextDecoder.stripHiddenBlocksOnly(from: rawHTML)
    let sourceDomain = PublicSourcePolicy.normalizeHost(sourceURL.host ?? "unknown.invalid")
    let detectedLang = extractHTMLLang(from: sanitizedHTML)
    let postId = makeDeterministicPostId(from: sourceURL)
    let elements = scanMarkedElements(in: sanitizedHTML)

    var postBodyUnit: CanonicalUnit?
    var commentUnits: [CanonicalUnit] = []
    commentUnits.reserveCapacity(min(config.cBatchComments, elements.count))

    for elem in elements {
      let isPost = elem.role == "post"
      if !isPost && commentUnits.count >= config.cBatchComments { continue }
      if isPost && postBodyUnit != nil { continue }
      let unit = buildCanonicalUnit(from: elem, isPost: isPost, config: config)
      if isPost {
        postBodyUnit = unit
      } else {
        commentUnits.append(unit)
      }
    }

    var finalUnits = [postBodyUnit ?? fallbackPostBodyUnit(from: sanitizedHTML, postId: postId)]
    let room = max(0, min(config.cBatchComments, Self.maxContractUnits - finalUnits.count))
    finalUnits.append(contentsOf: commentUnits.prefix(room))

    return CanonicalPost(
      postId: postId,
      sourceUrl: sourceURL.absoluteString,
      sourceDomain: sourceDomain,
      clientCacheDomain: clientCacheDomain,
      detectedSourceLang: detectedLang,
      videoChapter: videoChapter,
      units: finalUnits
    )
  }

  private func buildCanonicalUnit(
    from element: ExtractedDOMElement,
    isPost: Bool,
    config: IngestionRuntimeConfig
  ) -> CanonicalUnit {
    let attrs = element.attributes
    let unitId =
      nonEmptyAttr(attrs, keys: ["data-unit-id", "id"])
      ?? (isPost ? "u_post_main" : "u_cmt_\(abs(element.innerHTML.hashValue))")
    let authorRaw = nonEmptyAttr(attrs, keys: ["data-author-id", "author"])
    let isAnonymous = attrs["data-anonymous"]?.lowercased() == "true" || authorRaw == nil
    let authorId = authorRaw ?? "anon_\(unitId)"
    let parentId = isPost ? nil : nonEmptyAttr(attrs, keys: ["data-parent-id"])
    let domConfidence = attrs["data-dom-confidence"].flatMap(Double.init) ?? 1.0
    let upvotes = attrs["data-upvotes"].flatMap(Int.init) ?? 0
    let offsetHours = attrs["data-offset-hours"].flatMap(Double.init) ?? 0.0

    let cleaned = HTMLTextDecoder.extractCleanPlainText(from: element.innerHTML)
    let hasImage =
      HTMLTextDecoder.hasMediaImageMarkup(element.innerHTML)
      || attrs["data-has-image"]?.lowercased() == "true"
    let mediaOnly: MediaOnlyType = (cleaned.isEmpty && hasImage) ? .image : .none

    return CanonicalUnit(
      unitId: String(unitId.prefix(128)),
      unitKind: isPost ? .postBody : .comment,
      authorId: String(authorId.prefix(128)),
      isAnonymous: isAnonymous,
      parentId: parentId.map { String($0.prefix(128)) },
      domConfidence: domConfidence,
      lineageThreshold: config.tauLineage,
      mediaOnlyType: mediaOnly,
      upvotes: upvotes,
      publishedOffsetHours: offsetHours,
      rawText: cleaned
    )
  }

  private func fallbackPostBodyUnit(from rawHTML: String, postId: String) -> CanonicalUnit {
    let cleaned = HTMLTextDecoder.extractCleanPlainText(from: rawHTML)
    let hasImage = HTMLTextDecoder.hasMediaImageMarkup(rawHTML)
    let mediaOnly: MediaOnlyType = (cleaned.isEmpty && hasImage) ? .image : .none
    return CanonicalUnit(
      unitId: "u_post_main",
      unitKind: .postBody,
      authorId: "op_\(postId.prefix(16))",
      isAnonymous: false,
      parentId: nil,
      domConfidence: 1.0,
      lineageThreshold: 0.85,
      mediaOnlyType: mediaOnly,
      upvotes: 0,
      publishedOffsetHours: 0.0,
      rawText: String(cleaned.prefix(16_384))
    )
  }

  private func scanMarkedElements(in html: String) -> [ExtractedDOMElement] {
    var results: [ExtractedDOMElement] = []
    var searchStart = html.startIndex

    while let markerRange = html.range(
      of: "data-pcr-role=", options: [.caseInsensitive], range: searchStart..<html.endIndex)
    {
      guard let openBracket = html[..<markerRange.lowerBound].lastIndex(of: "<"),
        let closeBracket = html[markerRange.upperBound...].firstIndex(of: ">")
      else {
        searchStart = markerRange.upperBound
        continue
      }
      let tagInner = String(html[html.index(after: openBracket)..<closeBracket])
      let (tagName, attrs) = parseTagHeader(tagInner)
      let role = attrs["data-pcr-role"]?.lowercased() ?? ""
      let afterOpen = html.index(after: closeBracket)
      if role == "post" || role == "comment" {
        let innerEnd = findMatchingElementEnd(in: html, tagName: tagName, from: afterOpen)
        let innerHTML = String(html[afterOpen..<innerEnd])
        results.append(ExtractedDOMElement(role: role, attributes: attrs, innerHTML: innerHTML))
      }
      searchStart = afterOpen
    }
    return results
  }

  private func findMatchingElementEnd(in html: String, tagName: String, from start: String.Index)
    -> String.Index
  {
    if Self.voidTags.contains(tagName) { return start }
    var depth = 1
    var cursor = start
    let openPrefix = "<\(tagName)"
    let closePrefix = "</\(tagName)"

    while cursor < html.endIndex {
      guard let nextLt = html[cursor...].firstIndex(of: "<"),
        let nextGt = html[nextLt...].firstIndex(of: ">")
      else { return html.endIndex }
      let slice = html[nextLt...nextGt]
      if isTagBoundaryMatch(slice, in: html, prefix: closePrefix, nextLt: nextLt, nextGt: nextGt) {
        depth -= 1
        if depth == 0 { return nextLt }
      } else if isTagBoundaryMatch(
        slice, in: html, prefix: openPrefix, nextLt: nextLt, nextGt: nextGt),
        html[html.index(before: nextGt)] != "/"
      {
        depth += 1
      }
      cursor = html.index(after: nextGt)
    }
    return html.endIndex
  }

  private func isTagBoundaryMatch(
    _ slice: Substring,
    in html: String,
    prefix: String,
    nextLt: String.Index,
    nextGt: String.Index
  ) -> Bool {
    guard slice.range(of: prefix, options: [.anchored, .caseInsensitive]) != nil else {
      return false
    }
    let afterName = html.index(nextLt, offsetBy: prefix.count)
    return afterName == nextGt || html[afterName].isWhitespace
  }

  private func parseTagHeader(_ rawTag: String) -> (tagName: String, attributes: [String: String]) {
    let trimmed = rawTag.trimmingCharacters(in: .whitespacesAndNewlines)
    let firstSpace = trimmed.firstIndex(where: { $0.isWhitespace }) ?? trimmed.endIndex
    let tagName = String(trimmed[..<firstSpace]).lowercased()
    var attrs: [String: String] = [:]
    var cursor = firstSpace

    while cursor < trimmed.endIndex {
      while cursor < trimmed.endIndex && trimmed[cursor].isWhitespace {
        cursor = trimmed.index(after: cursor)
      }
      guard cursor < trimmed.endIndex, let eqIdx = trimmed[cursor...].firstIndex(of: "=") else {
        break
      }
      let key = String(trimmed[cursor..<eqIdx]).trimmingCharacters(in: .whitespaces).lowercased()
      var valStart = trimmed.index(after: eqIdx)
      while valStart < trimmed.endIndex && trimmed[valStart].isWhitespace {
        valStart = trimmed.index(after: valStart)
      }
      let parsed = readAttributeValue(in: trimmed, from: valStart)
      attrs[key] = parsed.value
      cursor = parsed.nextIndex
    }
    return (tagName, attrs)
  }

  private func readAttributeValue(in text: String, from start: String.Index) -> (
    value: String, nextIndex: String.Index
  ) {
    guard start < text.endIndex else { return ("", start) }
    let quoteChar = text[start]
    if quoteChar == "\"" || quoteChar == "'" {
      let contentStart = text.index(after: start)
      if let closeQuote = text[contentStart...].firstIndex(of: quoteChar) {
        let decoded = HTMLTextDecoder.decodeEntities(String(text[contentStart..<closeQuote]))
        return (decoded, text.index(after: closeQuote))
      }
    }
    let nextWs = text[start...].firstIndex(where: { $0.isWhitespace }) ?? text.endIndex
    return (String(text[start..<nextWs]), nextWs)
  }

  private func extractHTMLLang(from html: String) -> String? {
    guard let htmlTagRange = html.range(of: "<html", options: [.caseInsensitive]),
      let closeGt = html[htmlTagRange.upperBound...].firstIndex(of: ">")
    else { return nil }
    let header = String(html[html.index(after: htmlTagRange.lowerBound)..<closeGt])
    let (_, attrs) = parseTagHeader(header)
    guard let lang = attrs["lang"], !lang.isEmpty else { return nil }
    return String(lang.prefix(16))
  }

  private func makeDeterministicPostId(from url: URL) -> String {
    let digest = SHA256.hash(data: Data(url.absoluteString.utf8))
    let hex = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    let hostPrefix = PublicSourcePolicy.normalizeHost(url.host ?? "post")
      .replacingOccurrences(of: ".", with: "_")
    return String("\(hostPrefix)_\(hex)".prefix(64))
  }

  private func nonEmptyAttr(_ attrs: [String: String], keys: [String]) -> String? {
    for key in keys {
      if let value = attrs[key]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
        return value
      }
    }
    return nil
  }
}
