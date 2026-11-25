import Testing

@testable import PostCommentsReader

struct TextFoldTests {
  @Test func `Text at the limit is shown whole`() {
    let text = String(repeating: "字", count: TextFold.limitChars)
    #expect(!TextFold.isLong(text))
    #expect(TextFold.displayed(text, isExpanded: false) == text)
  }

  @Test func `Longer text folds to the limit until expanded`() {
    let text = String(repeating: "a", count: TextFold.limitChars + 1)
    #expect(TextFold.isLong(text))
    let folded = TextFold.displayed(text, isExpanded: false)
    #expect(folded == String(repeating: "a", count: TextFold.limitChars) + "…")
    #expect(TextFold.displayed(text, isExpanded: true) == text)
  }

  @Test func `Folding counts characters, not UTF-16 units`() {
    let text = String(repeating: "👍🏽", count: TextFold.limitChars + 5)
    #expect(TextFold.displayed(text, isExpanded: false).count == TextFold.limitChars + 1)
  }
}
