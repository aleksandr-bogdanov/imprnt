import Foundation

// A chat's conversation as one text (MA26 MA27): the messages loaded so far, oldest first, each drawn as one segment of
// the text. A read again changes only the segments that differ, so what the reader selected and where they scrolled
// stay where they were.

/// The messages of one chat loaded so far: the older pages fetched on request, and the latest read, which the page
/// reads again every few seconds. Older pages accumulate, so "the whole conversation" is everything loaded.
public struct Transcript: Sendable, Hashable {
  public private(set) var older: [Message] = []
  /// Where the next older page starts, once one was fetched; before that the latest read's own.
  private var cursor: String?
  private var fetched = false

  public init() {}

  /// The conversation oldest first: the older pages, then the latest read (sent newest first), which wins for a
  /// message in both.
  public func messages(latest: [Message]) -> [Message] {
    var byID: [String: Message] = [:]
    for m in older { byID[m.id] = m }
    for m in latest { byID[m.id] = m }
    return byID.values.sorted { ($0.at, $0.message) < ($1.at, $1.message) }
  }

  /// Where the next older page starts, or nil when there is none.
  public func next(latest older: String?) -> String? { fetched ? cursor : older }

  /// An older page read: its messages kept, and its own cursor for the page before it.
  public mutating func took(_ page: [Message], next: String?) {
    let known = Set(older.map(\.id))
    older += page.filter { !known.contains($0.id) }
    cursor = next
    fetched = true
  }

  /// One message as the text draws it: with the day above it when the day changes.
  public struct Segment: Sendable, Hashable {
    public var message: Message
    public var day: Bool
  }

  public static func segments(_ messages: [Message]) -> [Segment] {
    messages.enumerated().map { i, m in Segment(message: m, day: i == 0 || messages[i - 1].day != m.day) }
  }
}

/// What changed between two lists, as one run to replace: the items kept at the start and the end stay untouched, so
/// a message added at the end, an older page added at the start or one message changed replaces only itself.
public struct Splice: Sendable, Hashable {
  /// Where the run starts, in both lists.
  public var start: Int
  /// How many old items it removes.
  public var removed: Int
  /// The new items that take their place.
  public var inserted: Range<Int>

  public static func between<T: Equatable>(_ old: [T], _ new: [T]) -> Splice? {
    if old == new { return nil }
    var head = 0
    while head < old.count, head < new.count, old[head] == new[head] { head += 1 }
    var tail = 0
    while tail < old.count - head, tail < new.count - head, old[old.count - 1 - tail] == new[new.count - 1 - tail] { tail += 1 }
    return Splice(start: head, removed: old.count - head - tail, inserted: head..<(new.count - tail))
  }
}

/// A message's markdown-lite, cut into its paragraphs and its fenced blocks, which are drawn in a fixed font.
public enum MarkdownLite {
  public static func blocks(_ text: String) -> [(text: String, code: Bool)] {
    let fence = String(repeating: "`", count: 3)
    var out: [(String, Bool)] = []
    for (i, part) in text.components(separatedBy: fence).enumerated() {
      var piece = part
      // A fence's first line names its language when it holds one word.
      if i % 2 == 1, let nl = piece.firstIndex(of: "\n"), !piece[..<nl].contains(" ") { piece = String(piece[piece.index(after: nl)...]) }
      piece = piece.trimmingCharacters(in: .newlines)
      if !piece.isEmpty { out.append((piece, i % 2 == 1)) }
    }
    return out
  }
}

extension CopyText {
  /// One message with its answer under it, as Copy Message puts them on the pasteboard.
  public static func message(_ m: Message) -> String {
    ([m.text] + (m.answer.map { [$0.text] } ?? [])).joined(separator: "\n\n")
  }
}
