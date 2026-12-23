import AppKit
import Foundation
import HubKit
import SwiftUI
import XCTest
@testable import HubApp

// A setting's row in a window off every screen, over a Board that answers when the test lets it.

/// A Board that holds "Attempts before warning" and answers a press after a wait.
private final class SlowBoard: Transport, @unchecked Sendable {
  static let name = "repairTries"
  private let lock = NSLock()
  private var _held = "3"
  private var _posted: [String] = []
  var held: String { lock.withLock { _held } }
  /// The values the presses carried, in order.
  var posted: [String] { lock.withLock { _posted } }

  static func fixture(_ name: String) throws -> Data {
    let folder = ProcessInfo.processInfo.environment["IMPRNT_API_FIXTURES"].map { URL(fileURLWithPath: $0) }
      ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
    return try Data(contentsOf: folder.appendingPathComponent(name + ".json"))
  }

  /// The Household tab with the value held in place of the fixture's.
  func page() throws -> Data {
    func put(_ node: Any) -> Any {
      if let list = node as? [Any] { return list.map(put) }
      guard var o = node as? [String: Any] else { return node }
      if o["name"] as? String == Self.name { o["value"] = [held] }
      return o.mapValues(put)
    }
    return try JSONSerialization.data(withJSONObject: put(JSONSerialization.jsonObject(with: Self.fixture("settings-household"))))
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let http = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["content-type": "application/json"])!
    if request.httpMethod == "POST" {
      try await Task.sleep(for: .milliseconds(300))
      let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: [String: [String]]]
      let value = body["fields"]![Self.name]![0]
      lock.withLock { _posted.append(value); _held = value }
      return (try page(), http)
    }
    let path = request.url!.path()
    return (try path.hasSuffix("/meta") ? Self.fixture("meta") : path.hasSuffix("/summary") ? Self.fixture("summary") : page(), http)
  }
}

/// The row alone in its form, drawn from the page as the Board last answered it.
private struct Shown: View {
  let model: PageModel
  var body: some View {
    if case .settings(let view)? = model.view, let form = view.groups.first(where: { $0.inputs.contains { $0.name == SlowBoard.name } }) {
      Form { ApplyRow(model: model, form: form, input: form.inputs.first { $0.name == SlowBoard.name }!) }.formStyle(.grouped)
    }
  }
}

private final class KeyWindow: NSWindow {
  // The window never takes the keyboard from the person at this Mac; a text view tracks a press fully only in a key window.
  override var isKeyWindow: Bool { true }
}

/// XCTest, for its tests run on the main thread itself: a press followed inside one still serves the main queue, as in the
/// app.
@MainActor final class ApplyRowTests: XCTestCase {
  private var window: NSWindow!

  /// Runs the app's own loop until the work is done.
  private func waiting<T>(_ work: @escaping @MainActor () async throws -> T) throws -> T {
    var result: Result<T, Error>?
    Task { do { result = .success(try await work()) } catch { result = .failure(error) } }
    while result == nil { pause(0.01) }
    return try result!.get()
  }

  private func pause(_ seconds: Double) { RunLoop.main.run(until: Date() + seconds) }

  private func row() throws -> (SlowBoard, PageModel) {
    NSApplication.shared.setActivationPolicy(.accessory)
    let board = SlowBoard()
    let address = BoardAddress("demo.invalid:1337")!
    let app = AppModel.shared
    let model = PageModel(path: "/settings/household", app: app)
    try waiting {
      let client = BoardClient(address: address, transport: board)
      guard case .ok(let meta) = await client.meta() else { throw CancellationError() }
      app.stage(address: address, meta: meta, summary: nil, services: nil, client: client)
      await model.read()
    }
    window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: Shown(model: model).environment(app))
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    addTeardownBlock { @MainActor in self.window.close() }
    pause(0.5)
    return (board, model)
  }

  private func find<V: NSView>(_ type: V.Type, in view: NSView, where fits: (V) -> Bool = { _ in true }) -> V? {
    if let v = view as? V, fits(v) { return v }
    for v in view.subviews { if let found = find(type, in: v, where: fits) { return found } }
    return nil
  }

  /// One press of the stepper's arrow: SwiftUI rests the control at nought and reads which way it went.
  private func step(_ by: Double) throws {
    let stepper = try XCTUnwrap(find(NSStepper.self, in: window.contentView!))
    stepper.doubleValue = by
    stepper.sendAction(stepper.action, to: stepper.target)
    pause(0.05)
  }

  /// AppKit follows a press in a text view until the mouse comes up, and asks the view's window for each event, so a
  /// view taken from its window before that leaves it asking nothing, forever.
  func testASaveUnderAPressInTheFieldLetsThePressEnd() throws {
    let (board, model) = try row()
    guard case .settings(let view)? = model.view else { return XCTFail("not settings") }
    let form = try XCTUnwrap(view.groups.first { $0.inputs.contains { $0.name == SlowBoard.name } })
    let input = try XCTUnwrap(form.inputs.first { $0.name == SlowBoard.name })
    let field = try XCTUnwrap(find(NSTextField.self, in: window.contentView!) { $0.isEditable })
    window.makeFirstResponder(field)
    let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
    let text = editor.firstRect(forCharacterRange: editor.selectedRange(), actualRange: nil)
    let spot = window.convertPoint(fromScreen: NSPoint(x: text.midX, y: text.midY))
    let number = window.windowNumber
    func mouse(_ type: NSEvent.EventType, _ x: CGFloat) -> NSEvent {
      NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: spot.y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                         windowNumber: number, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
    }
    let ended = DispatchSemaphore(value: 0)
    Thread.detachNewThread {
      if ended.wait(timeout: .now() + 10) == .timedOut { fatalError("the press in the field never ended") }
    }
    // The mouse goes down on the selected number, a setting is sent, the mouse moves and, once the Board has answered,
    // comes up.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) {
      model.drafts.set(input, in: form, to: ["4"])
      model.apply([input], in: form, source: "form:\(form.id)/\(input.name)", key: "form:" + form.id) {}
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { NSApp.postEvent(mouse(.leftMouseDragged, spot.x - 8), atStart: false) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { NSApp.postEvent(mouse(.leftMouseUp, spot.x - 8), atStart: false) }
    editor.mouseDown(with: mouse(.leftMouseDown, spot.x))
    ended.signal()
    XCTAssertTrue(editor.window === window)
    pause(0.5)
    XCTAssertEqual(board.posted, ["4"])
  }

  func testAStepperMovedUpAndBackSendsNothing() throws {
    let (board, model) = try row()
    for by in [1.0, 1, -1, -1] { try step(by) }
    pause(2)
    XCTAssertEqual(board.posted, [])
    XCTAssertTrue(model.drafts.forms.isEmpty)
  }

  func testAChangeMadeWhileASaveIsOutFollowsIt() throws {
    let (board, model) = try row()
    try step(1)
    while model.pressing.isEmpty { pause(0.01) }
    try step(-1)
    pause(2.2)
    XCTAssertEqual(board.posted, ["4", "3"])
    XCTAssertTrue(model.said.values.allSatisfy { !$0.refused })
    XCTAssertTrue(model.drafts.forms.isEmpty)
  }
}
