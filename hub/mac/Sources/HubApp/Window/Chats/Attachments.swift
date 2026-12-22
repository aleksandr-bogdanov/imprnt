import AppKit
import HubKit

// A conversation's attachments (MA30 BD73): fetched through the API once each and kept in the app's caches folder.
// A picture is fetched as soon as it is drawn, so it shows in place; any other file only when it is opened. A file
// opened from here is marked as downloaded, so the Mac asks before it runs anything.

@MainActor final class AttachmentStore {
  static let loaded = Notification.Name("hub.attachmentLoaded")

  /// Where fetched files are kept, and how a file's bytes are read: through the Board's API, or a picture's own source.
  var caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("imprnt-hub/attachments", isDirectory: true)
  var source: ((Attachment) async -> Data?)?
  private weak var app: AppModel?
  private var pictures: [String: NSImage] = [:]
  private var fetching: [String: Task<URL?, Never>] = [:]

  init(app: AppModel) { self.app = app }

  /// A picture drawn already, or nil while it is fetched: its arrival is posted, so the conversation draws it in.
  func picture(_ a: Attachment) -> NSImage? {
    if let image = pictures[a.id] { return image }
    if let url = place(a), FileManager.default.fileExists(atPath: url.path), let image = NSImage(contentsOf: url) {
      pictures[a.id] = image
      return image
    }
    Task { [weak self] in
      guard let self, await self.fetch(a) != nil, let url = self.place(a), let image = NSImage(contentsOf: url) else { return }
      self.pictures[a.id] = image
      NotificationCenter.default.post(name: Self.loaded, object: a.id)
    }
    return nil
  }

  /// Opens the file in the default app, fetching it first; the line says so when the Board did not send it.
  func open(_ a: Attachment) {
    Task { [weak self] in
      guard let self else { return }
      if let url = await self.fetch(a) { NSWorkspace.shared.open(url) }
      else { self.app?.bar.show(Notice(code: .said, said: Lines.macFileNotFetched(name: a.fileName), stays: true)) }
    }
  }

  private func place(_ a: Attachment) -> URL? {
    guard let board = app?.address else { return nil }
    return AttachmentPlace.file(in: caches, board: board, a)
  }

  /// The kept file, fetched once: two asks while it comes share the one fetch.
  private func fetch(_ a: Attachment) async -> URL? {
    guard let url = place(a) else { return nil }
    if FileManager.default.fileExists(atPath: url.path) { return url }
    if let running = fetching[a.id] { return await running.value }
    let task = Task { await self.keep(a, at: url) }
    fetching[a.id] = task
    defer { fetching[a.id] = nil }
    return await task.value
  }

  private func keep(_ a: Attachment, at url: URL) async -> URL? {
    let read = source ?? { [weak app] a in await app?.client?.file(a.path) }
    guard let data = await read(a) else { return nil }
    do {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: url, options: .atomic)
      var marked = URL(fileURLWithPath: url.path)
      var values = URLResourceValues()
      values.quarantineProperties = [kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload, kLSQuarantineAgentNameKey as String: Lines.macAppName]
      try? marked.setResourceValues(values)
      return url
    } catch { return nil }
  }
}

/// A picture in the conversation: as wide as the column lets it be, never wider than itself or taller than a
/// comfortable look, drawn once it is fetched.
final class PictureCell: NSTextAttachmentCell {
  static let tallest: CGFloat = 360
  /// The space a picture still being fetched holds.
  static let waiting = NSSize(width: 240, height: 160)
  let file: Attachment

  init(_ attachment: Attachment, image: NSImage?) {
    self.file = attachment
    super.init(imageCell: image)
  }

  required init(coder: NSCoder) { fatalError() }

  override func cellFrame(for container: NSTextContainer, proposedLineFragment line: NSRect, glyphPosition position: NSPoint, characterIndex: Int) -> NSRect {
    let natural = image?.size ?? Self.waiting
    let room = max(40, line.width - position.x - 4)
    let scale = min(1, room / max(natural.width, 1), Self.tallest / max(natural.height, 1))
    return NSRect(x: 0, y: 0, width: (natural.width * scale).rounded(), height: (natural.height * scale).rounded())
  }

  override func draw(withFrame frame: NSRect, in view: NSView?) {
    // A picture still being fetched holds its place empty.
    guard let image else { return }
    image.draw(in: frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: [.interpolation: NSImageInterpolation.high])
  }

  override func cellSize() -> NSSize { image?.size ?? Self.waiting }
}
