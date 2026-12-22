import Foundation

// Where the app keeps an attachment it fetched (MA30): in its caches folder, under the Board's address and the
// attachment's id, with the file's own name, so the default app opens it as what it is. A file under its id never
// changes on the Hub, so one fetched is never fetched again.

public enum AttachmentPlace {
  /// The file's name as one name in a folder: a name from a chat never leads out of its folder or hides as a dot file.
  public static func name(_ fileName: String) -> String {
    var name = fileName.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_").replacingOccurrences(of: "\u{0}", with: "")
    while name.hasPrefix(".") { name.removeFirst() }
    return name.isEmpty ? "file" : name
  }

  /// Its place under `caches`: the Board, the attachment's id, its name.
  public static func file(in caches: URL, board: BoardAddress, _ a: Attachment) -> URL {
    caches.appendingPathComponent(name(board.shown), isDirectory: true)
      .appendingPathComponent(name(a.id), isDirectory: true)
      .appendingPathComponent(name(a.fileName))
  }
}
