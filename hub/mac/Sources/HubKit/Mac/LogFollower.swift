import Foundation

// One of this Mac's Hub logs, its newest lines last, followed as the file grows (MA21). It starts from at most the
// last 256 KiB of the file and keeps the newest lines only, so a long log never fills the app.

public struct LogTail: Sendable {
  public static let window: UInt64 = 256 * 1024
  public static let kept = 5000

  public let path: String
  public private(set) var offset: UInt64 = 0
  public private(set) var lines: [String] = []
  /// The bytes after the last newline: a line still being written, perhaps cut inside a character.
  private var partial = Data()

  public init(path: String) { self.path = path }

  /// Reads what the file gained since the last read. A file shorter than before was started again: it is read anew.
  /// Returns whether anything changed.
  public mutating func read() -> Bool {
    guard let handle = FileHandle(forReadingAtPath: path) else {
      let had = !lines.isEmpty
      lines = []; offset = 0; partial = Data()
      return had
    }
    defer { try? handle.close() }
    let size = (try? handle.seekToEnd()) ?? 0
    if size < offset { offset = 0; lines = []; partial = Data() }
    if size == offset { return false }
    var start = offset
    var dropFirst = false
    if offset == 0 && size > Self.window { start = size - Self.window; dropFirst = true }
    try? handle.seek(toOffset: start)
    // What was read, which may run past the size seen a moment ago while the file grows: the next read starts after it.
    let data = (try? handle.readToEnd()) ?? Data()
    offset = start + UInt64(data.count)
    var bytes = partial + data
    if dropFirst, let cut = bytes.firstIndex(of: 0x0A) { bytes = bytes[(cut + 1)...] }
    guard let end = bytes.lastIndex(of: 0x0A) else { partial = Data(bytes); return false }
    partial = Data(bytes[(end + 1)...])
    lines.append(contentsOf: String(decoding: bytes[bytes.startIndex..<end], as: UTF8.self).components(separatedBy: "\n"))
    if lines.count > Self.kept { lines.removeFirst(lines.count - Self.kept) }
    return true
  }
}
