import AppKit
import Foundation
import HubKit
import SwiftUI
import XCTest
@testable import HubApp

// A plugin's long text in its sheet, in a window off every screen, over a Board whose text an agent changed meanwhile.

/// The Plugins page of the sample, with 1 long text the Board holds.
private final class TextBoard: Transport, @unchecked Sendable {
  static let list = "mail-by-sorting:2"
  private let lock = NSLock()
  private var _held = "Work first."
  private var _posted: [String] = []
  var held: String { get { lock.withLock { _held } } set { lock.withLock { _held = newValue } } }
  var posted: [String] { lock.withLock { _posted } }

  func page(_ notice: [String: Any]? = nil) throws -> Data {
    let held = held
    func put(_ node: Any) -> Any {
      if let list = node as? [Any] { return list.map(put) }
      guard var o = node as? [String: Any] else { return node }
      if o["id"] as? String == Self.list, var form = o["form"] as? [String: Any], var input = (form["inputs"] as? [[String: Any]])?.first, var submit = form["submit"] as? [String: Any], var fields = submit["fields"] as? [String: Any] {
        input["value"] = [held]; fields["was-text"] = [held]
        submit["fields"] = fields; form["submit"] = submit; form["inputs"] = [input]; o["form"] = form
        return o
      }
      return o.mapValues(put)
    }
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../plugins-sample.json").standardizedFileURL
    var page = put((try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any])["page"]!) as! [String: Any]
    if let notice { page["notice"] = notice }
    return try JSONSerialization.data(withJSONObject: ["type": "page", "page": page])
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let http = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["content-type": "application/json"])!
    if request.httpMethod == "POST" {
      let fields = (try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: [String: [String]]])["fields"]!
      lock.withLock { _posted.append(fields["text"]![0]) }
      guard fields["was-text"] == [held] else { return (try page(["code": "stale", "said": "Not saved", "stays": true]), http) }
      held = fields["text"]![0]
      return (try page(["code": "done", "said": "Saved", "stays": false]), http)
    }
    let path = request.url!.path()
    return (try path.hasSuffix("/meta") ? fixture("meta") : path.hasSuffix("/summary") ? fixture("summary") : page(), http)
  }
}

@MainActor final class ListSheetTests: PressTests {
  func testATextLeftIsSavedAndARefusedOneStaysAsTypedUntilItIsSavedAgain() throws {
    NSApplication.shared.setActivationPolicy(.accessory)
    let board = TextBoard(), address = BoardAddress("demo.invalid:1337")!, app = AppModel.shared
    let model = PageModel(path: "/settings/plugins", app: app)
    try waiting {
      let client = BoardClient(address: address, transport: board)
      guard case .ok(let meta) = await client.meta() else { throw CancellationError() }
      app.stage(address: address, meta: meta, summary: nil, services: nil, client: client)
      await model.read()
    }
    show(ListSheet(model: model, plugin: "mail", person: 2, shown: TextBoard.list).environment(app))
    let editor = try XCTUnwrap(find(NSTextView.self, in: window.contentView!) { $0.isEditable })
    func type(_ text: String) {
      window.makeFirstResponder(editor); pause(0.1)
      editor.selectAll(nil); editor.insertText(text, replacementRange: editor.selectedRange()); pause(0.1)
      window.makeFirstResponder(nil); pause(0.5)
    }
    type("School first.")
    XCTAssertEqual(board.held, "School first.")
    board.held = "The agent's."
    type("Home first.")
    XCTAssertEqual([board.held, editor.string], ["The agent's.", "Home first."])
    XCTAssertEqual(model.said[TextBoard.list]?.code, .stale)
    // Left once more with nothing typed, it is not sent again by itself.
    window.makeFirstResponder(editor); pause(0.1); window.makeFirstResponder(nil); pause(0.4)
    XCTAssertEqual(board.posted, ["School first.", "Home first."])
  }
}
