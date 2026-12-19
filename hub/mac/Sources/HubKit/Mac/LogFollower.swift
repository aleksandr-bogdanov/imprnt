import Foundation

// One of this Mac's Hub logs, its newest lines last, followed as the file grows (MA21). It starts from at most the
// last 256 KiB of the file and keeps the newest lines only, so a long log never fills the app.

public struct LogTail: Sendable {
  public static let window: UInt64 = 256 * 1024
  public static let kept = 5000

  public let path: String
  public private(set) var offset: UInt64 = 0
  public private(set) var lines: [String] = []
  private var partial = ""

  public init(path: String) { self.path = path }

  /// Reads what the file gained since the last read. A file shorter than before was started again: it is read anew.
  /// Returns whether anything changed.
  public mutating func read() -> Bool {
    guard let handle = FileHandle(forReadingAtPath: path) else {
      let had = !lines.isEmpty
      lines = []; offset = 0; partial = ""
      return had
    }
    defer { try? handle.close() }
    let size = (try? handle.seekToEnd()) ?? 0
    if size < offset { offset = 0; lines = []; partial = "" }
    if size == offset { return false }
    var start = offset
    var dropFirst = false
    if offset == 0 && size > Self.window { start = size - Self.window; dropFirst = true }
    try? handle.seek(toOffset: start)
    let data = (try? handle.readToEnd()) ?? Data()
    offset = size
    var text = partial + String(decoding: data, as: UTF8.self)
    if dropFirst, let cut = text.firstIndex(of: "\n") { text = String(text[text.index(after: cut)...]) }
    var parts = text.components(separatedBy: "\n")
    partial = parts.removeLast()
    lines.append(contentsOf: parts)
    if lines.count > Self.kept { lines.removeFirst(lines.count - Self.kept) }
    return true
  }
}
