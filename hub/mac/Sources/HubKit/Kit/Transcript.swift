import Foundation

// A chat's conversation as one text (MA26 MA27): the messages loaded so far, oldest first, each drawn as one segment of
// the text. A read again changes only the segments that differ, so what the reader selected and where they scrolled
// stay where they were.

/// The messages of one chat loaded so far: every read of the latest page and every older page fetched on request,
/// kept by id. A message that falls out of the latest page as new ones arrive stays, so "the whole conversation" is
/// everything loaded.
public struct Transcript: Sendable, Hashable {
  public private(set) var kept: [String: Message] = [:]
  /// Where the next older page starts, once one was fetched; before that the latest read's own.
  private var cursor: String?
  private var fetched = false

  public init() {}

  /// A read of the latest page: its messages kept, a changed one replacing what was kept.
  public mutating func read(_ latest: [Message]) {
    for m in latest { kept[m.id] = m }
  }

  /// An older page fetched: its messages kept, and its own cursor for the page before it.
  public mutating func took(_ page: [Message], next: String?) {
    for m in page where kept[m.id] == nil { kept[m.id] = m }
    cursor = next
    fetched = true
  }

  /// The conversation oldest first.
  public var messages: [Message] { kept.values.sorted { ($0.at, $0.message) < ($1.at, $1.message) } }

  /// Where the next older page starts, or nil when there is none.
  public func next(latest older: String?) -> String? { fetched ? cursor : older }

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

  public init(start: Int, removed: Int, inserted: Range<Int>) {
    self.start = start; self.removed = removed; self.inserted = inserted
  }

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
  /// Its attachments by their file names, each on a line of its own under the words they came with.
  public static func message(_ m: Message) -> String {
    let part = { (text: String, files: [Attachment]) in ([text] + files.map(\.fileName)).filter { !$0.isEmpty }.joined(separator: "\n") }
    return ([part(m.text, m.files)] + (m.answer.map { [part($0.text, $0.files)] } ?? [])).joined(separator: "\n\n")
  }
}
