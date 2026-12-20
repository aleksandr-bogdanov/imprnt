import AppKit
import HubKit
import SwiftUI

// Pictures of the window's views drawn from the Board API's fixtures, light and dark, with no Board behind them, so a
// view can be looked at without a running Hub. Run from hub/mac:
//
//   swift run HubApp -snapshots /path/to/folder [-fixtures /path/to/fixtures]
//
// It writes one PNG per view and appearance (status-light.png, chats-dark.png, ...) and quits. The fixtures default to
// hub/src/board/api/fixtures; `bun hub/src/board/api/fixtures-dump.ts` from the repo root makes them again.

@MainActor enum Snapshots {
  static let size = NSSize(width: 1180, height: 760)

  /// A picture: its file name, and what to show in the window or, for a view outside it, the view itself.
  struct Shot {
    let name: String
    var place: Place?
    var stack: [String] = []
    var view: AnyView?
  }

  static func run(to folder: String) {
    let out = URL(fileURLWithPath: (folder as NSString).expandingTildeInPath, isDirectory: true)
    try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let fixtures = UserDefaults.standard.string(forKey: "fixtures").map { URL(fileURLWithPath: $0) }
      ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
    let app = AppModel.shared
    do {
      let data = { (name: String) in try Data(contentsOf: fixtures.appendingPathComponent(name + ".json")) }
      let page = { (name: String) throws -> Page in
        guard case .page(let p) = try JSONDecoder().decode(Answer.self, from: data(name)) else { throw CocoaError(.coderReadCorrupt) }
        return p
      }
      app.stage(address: BoardAddress("demo.invalid:1337")!, meta: try JSONDecoder().decode(Meta.self, from: data("meta")),
                summary: try JSONDecoder().decode(Summary.self, from: data("summary")))
      var shots: [Shot] = []
      for name in ["status", "chats", "chat-open", "chat-gone", "chat-archived", "chat-cut-off"] {
        let p = try page(name)
        app.page(p.base.path).show(p)
        if p.base.path == "/" || p.base.path == "/chats" { shots.append(Shot(name: name, place: .page(p.base.path))) }
        else { shots.append(Shot(name: name, place: .page("/chats"), stack: [p.base.path])) }
      }
      shots.append(Shot(name: "app-settings", view: AnyView(AppSettings().environment(app))))
      if case .chats(let chats) = try page("chats"), case .chat(let chat) = try page("chat-open") {
        shots.append(Shot(name: "probe", view: AnyView(Probe(columns: chats.columns, rows: chats.rows, messages: chat.history?.messages ?? []))))
      }
      Task {
        for shot in shots {
          for (look, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
            await draw(shot, appearance: appearance, to: out.appendingPathComponent("\(shot.name)-\(look).png"))
          }
        }
        print(out.path)
        NSApp.terminate(nil)
      }
    } catch {
      print(error)
      NSApp.terminate(nil)
    }
  }

  /// Draws one picture: the window with its title bar and toolbar, laid out and given a moment to settle.
  static func draw(_ shot: Shot, appearance: NSAppearance.Name, to file: URL) async {
    let app = AppModel.shared
    if let place = shot.place { app.place = place; app.stack = shot.stack }
    let root = shot.view ?? AnyView(MainWindow().environment(app))
    let hosting = NSHostingView(rootView: root)
    hosting.sceneBridgingOptions = [.toolbars, .title]
    let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: appearance)
    window.contentView = hosting
    window.setContentSize(size)
    // Off every screen: drawn and laid out, never seen.
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    try? await Task.sleep(for: .seconds(1.5))
    if let image = windowImage(CGRect.null, 1 << 3, CGWindowID(window.windowNumber), 1 << 0 | 1 << 3)?.takeRetainedValue() {
      try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: file)
    }
    window.close()
  }
}

/// The window as the window server composed it: a view's own drawing leaves out what SwiftUI hands straight to layers,
/// such as lists and the sidebar. Looked up by name because the call is marked old in macOS 14 while the newer one asks
/// for screen recording; for the app's own windows this one needs no permission.
private let windowImage = unsafeBitCast(dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage"),
                                        to: (@convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?).self)

/// A sortable table and a selectable text view, drawn as the window will use them, to show the pictures hold both.
private struct Probe: View {
  let columns: ChatsView.Columns?
  let rows: [ChatRow]
  let messages: [Message]
  @State private var order = [KeyPathComparator(\ChatRow.name)]

  var body: some View {
    HSplitView {
      Table(rows.sorted(using: order), sortOrder: $order) {
        TableColumn(columns?.chat ?? "", value: \.name)
        TableColumn(columns?.state ?? "") { Text(verbatim: $0.status?.line ?? $0.state.line) }
        TableColumn(Lines.macColEngine, value: \.engine)
      }
      TextPane(text: messages.map { "\($0.who), \($0.time)\n\($0.text)" }.joined(separator: "\n\n"))
    }
  }
}

private struct TextPane: NSViewRepresentable {
  let text: String
  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSTextView.scrollableTextView()
    let view = scroll.documentView as! NSTextView
    view.isEditable = false
    view.font = .systemFont(ofSize: NSFont.systemFontSize)
    view.textContainerInset = NSSize(width: 12, height: 12)
    view.string = text
    return scroll
  }
  func updateNSView(_ scroll: NSScrollView, context: Context) {}
}
