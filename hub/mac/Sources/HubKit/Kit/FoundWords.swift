import Foundation

/// Words looked for in the app, matched as the Board's Search messages matches them (BD71): letters in any case, ё as
/// е, and one space as any run of them.
public enum FoundWords {
  /// Where the words first stand in a text, nil when they do not or when there are none.
  public static func range(of words: String, in text: String) -> NSRange? {
    let parts = fold(words).split(whereSeparator: \.isWhitespace).map { NSRegularExpression.escapedPattern(for: String($0)) }
    guard !parts.isEmpty, let pattern = try? NSRegularExpression(pattern: parts.joined(separator: "\\s+"), options: .caseInsensitive) else { return nil }
    let folded = fold(text)
    return pattern.firstMatch(in: folded, range: NSRange(location: 0, length: folded.utf16.count))?.range
  }

  /// Where the words stand together, else where the first of them that is there stands, as the Board's search shows them.
  public static func first(of words: String, in text: String) -> NSRange? {
    range(of: words, in: text) ?? words.split(whereSeparator: \.isWhitespace).lazy.compactMap { range(of: String($0), in: text) }.first
  }

  public static func found(_ words: String, in text: String) -> Bool { range(of: words, in: text) != nil }

  /// ё as е, each letter for one letter, so a place in the folded text is the same place in the text.
  private static func fold(_ s: String) -> String {
    s.replacingOccurrences(of: "\u{451}", with: "\u{435}", options: .literal).replacingOccurrences(of: "\u{401}", with: "\u{415}", options: .literal)
  }
}
