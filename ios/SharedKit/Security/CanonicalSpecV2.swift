import CryptoKit
import Foundation

public enum CanonicalSpecV2: Sendable {
  private static let maxEntityLookaheadScalars = 12
  private static let namedEntities: [String: Unicode.Scalar] = [
    "amp": "&",
    "lt": "<",
    "gt": ">",
    "quot": "\"",
    "apos": "'",
    "nbsp": " ",
  ]

  public static func cleanCanonicalText(_ rawText: String) -> String {
    let decoded = decodeHtmlEntitiesSinglePass(rawText)
    let unixLines = normalizeLineEndings(decoded)
    let nfc = unixLines.precomposedStringWithCanonicalMapping
    let stripped = stripDisallowedScalars(nfc)
    let collapsed = collapseExcessiveNewlines(stripped)
    let trimmed = trimOuterWhitespace(collapsed)
    return String(String.UnicodeScalarView(trimmed))
  }

  public static func computeUnitHashV2(
    unitId: String,
    authorId: String,
    cleanText: String
  ) -> String {
    var payload = Data()
    appendLengthPrefixedUtf8(unitId, to: &payload)
    appendLengthPrefixedUtf8(authorId, to: &payload)
    appendLengthPrefixedUtf8(cleanText, to: &payload)
    let digest = SHA256.hash(data: payload)
    return encodeLowerHex(digest)
  }

  private static func appendLengthPrefixedUtf8(_ value: String, to buffer: inout Data) {
    let utf8Bytes = Data(value.utf8)
    var lengthBE = UInt32(utf8Bytes.count).bigEndian
    withUnsafeBytes(of: &lengthBE) { rawPtr in
      buffer.append(contentsOf: rawPtr)
    }
    buffer.append(utf8Bytes)
  }

  private static func encodeLowerHex(_ digest: SHA256Digest) -> String {
    let hexScalars: [Unicode.Scalar] = Array("0123456789abcdef".unicodeScalars)
    var output = String.UnicodeScalarView()
    output.reserveCapacity(64)
    for byte in digest {
      output.append(hexScalars[Int(byte >> 4)])
      output.append(hexScalars[Int(byte & 0x0F)])
    }
    return String(output)
  }

  private static func decodeHtmlEntitiesSinglePass(_ rawText: String) -> String {
    let scalars = Array(rawText.unicodeScalars)
    var output: [Unicode.Scalar] = []
    output.reserveCapacity(scalars.count)
    var index = 0
    while index < scalars.count {
      if scalars[index].value == 0x26,
        let semiIndex = findEntityEndIndex(in: scalars, from: index),
        let decoded = decodeEntityBody(scalars[(index + 1)..<semiIndex])
      {
        output.append(decoded)
        index = semiIndex + 1
        continue
      }
      output.append(scalars[index])
      index += 1
    }
    return String(String.UnicodeScalarView(output))
  }

  private static func findEntityEndIndex(
    in scalars: [Unicode.Scalar],
    from ampIndex: Int
  ) -> Int? {
    let limit = min(scalars.count, ampIndex + maxEntityLookaheadScalars + 1)
    var cursor = ampIndex + 1
    while cursor < limit {
      let val = scalars[cursor].value
      if val == 0x3B {
        return cursor > ampIndex + 1 ? cursor : nil
      }
      if isEntityAbortScalar(val) {
        return nil
      }
      cursor += 1
    }
    return nil
  }

  private static func isEntityAbortScalar(_ val: UInt32) -> Bool {
    val == 0x26 || val == 0x20 || val == 0x09 || val == 0x0A || val == 0x0D
  }

  private static func decodeEntityBody(_ slice: ArraySlice<Unicode.Scalar>) -> Unicode.Scalar? {
    guard let first = slice.first else {
      return nil
    }
    if first.value == 0x23 {
      return decodeNumericEntity(slice.dropFirst())
    }
    let name = String(String.UnicodeScalarView(slice))
    return namedEntities[name]
  }

  private static func decodeNumericEntity(_ body: ArraySlice<Unicode.Scalar>) -> Unicode.Scalar? {
    guard let first = body.first else {
      return nil
    }
    let isHex = first.value == 0x78 || first.value == 0x58
    let digits = isHex ? body.dropFirst() : body
    let maxLen = isHex ? 6 : 7
    guard !digits.isEmpty, digits.count <= maxLen else {
      return nil
    }
    let radix: UInt32 = isHex ? 16 : 10
    guard let codePoint = parseAsciiUint32(digits, radix: radix) else {
      return nil
    }
    return Unicode.Scalar(codePoint)
  }

  private static func parseAsciiUint32(
    _ digits: ArraySlice<Unicode.Scalar>,
    radix: UInt32
  ) -> UInt32? {
    var acc: UInt32 = 0
    for scalar in digits {
      guard let digit = asciiDigitValue(scalar.value), digit < radix else {
        return nil
      }
      acc = acc * radix + digit
    }
    return acc
  }

  private static func asciiDigitValue(_ val: UInt32) -> UInt32? {
    if (0x30...0x39).contains(val) {
      return val - 0x30
    }
    if (0x61...0x66).contains(val) {
      return val - 0x61 + 10
    }
    if (0x41...0x46).contains(val) {
      return val - 0x41 + 10
    }
    return nil
  }

  private static func normalizeLineEndings(_ text: String) -> String {
    let scalars = Array(text.unicodeScalars)
    var output: [Unicode.Scalar] = []
    output.reserveCapacity(scalars.count)
    var index = 0
    while index < scalars.count {
      if scalars[index].value == 0x0D {
        output.append("\n")
        if index + 1 < scalars.count, scalars[index + 1].value == 0x0A {
          index += 2
        } else {
          index += 1
        }
        continue
      }
      output.append(scalars[index])
      index += 1
    }
    return String(String.UnicodeScalarView(output))
  }

  private static func isControlScalar(_ val: UInt32) -> Bool {
    if val <= 0x001F {
      return val != 0x0009 && val != 0x000A
    }
    return val == 0x007F || (0x0080...0x009F).contains(val)
  }

  private static func isZeroWidthOrBidiScalar(_ val: UInt32) -> Bool {
    let isStrayZeroWidth =
      val == 0x200B || val == 0x200E || val == 0x200F || val == 0x2060 || val == 0xFEFF
    let isBidiControl = (0x202A...0x202E).contains(val) || (0x2066...0x2069).contains(val)
    return isStrayZeroWidth || isBidiControl
  }

  private static func stripDisallowedScalars(_ text: String) -> [Unicode.Scalar] {
    var output: [Unicode.Scalar] = []
    output.reserveCapacity(text.unicodeScalars.count)
    for scalar in text.unicodeScalars {
      let val = scalar.value
      if isControlScalar(val) || isZeroWidthOrBidiScalar(val) {
        continue
      }
      output.append(scalar)
    }
    return output
  }

  private static func collapseExcessiveNewlines(_ scalars: [Unicode.Scalar]) -> [Unicode.Scalar] {
    var output: [Unicode.Scalar] = []
    output.reserveCapacity(scalars.count)
    var newlineRun = 0
    for scalar in scalars {
      if scalar.value == 0x0A {
        newlineRun += 1
        if newlineRun <= 2 {
          output.append(scalar)
        }
      } else {
        newlineRun = 0
        output.append(scalar)
      }
    }
    return output
  }

  private static func isTrimmableWhitespace(_ val: UInt32) -> Bool {
    val == 0x0020 || val == 0x0009 || val == 0x000A || val == 0x00A0 || val == 0x3000
  }

  private static func trimOuterWhitespace(_ scalars: [Unicode.Scalar]) -> ArraySlice<Unicode.Scalar>
  {
    var start = 0
    var end = scalars.count
    while start < end, isTrimmableWhitespace(scalars[start].value) {
      start += 1
    }
    while end > start, isTrimmableWhitespace(scalars[end - 1].value) {
      end -= 1
    }
    return scalars[start..<end]
  }
}
