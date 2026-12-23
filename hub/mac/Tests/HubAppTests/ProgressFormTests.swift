import AppKit
import Foundation
import HubKit
import XCTest
@testable import HubApp

// The two questions of Progress in chat over a Board that takes its time: a pick is one press, and the next may be made
// while it is out.

/// A Board that keeps the Chats tab's values as posted and answers a press after a wait.
private final class ChatsBoard: Transport, @unchecked Sendable {
  private let lock = NSLock()
  private var _posted: [[String: [String]]] = []
  private var held: [String: [String]] = [:]
  var posted: [[String: [String]]] { lock.withLock { _posted } }

  static func fixture(_ name: String) throws -> Data {
    let folder = ProcessInfo.processInfo.environment["IMPRNT_API_FIXTURES"].map { URL(fileURLWithPath: $0) }
      ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
    return try Data(contentsOf: folder.appendingPathComponent(name + ".json"))
  }

  private func page() throws -> Data {
    let held = lock.withLock { self.held }
    func put(_ node: Any) -> Any {
      if let list = node as? [Any] { return list.map(put) }
      guard var o = node as? [String: Any] else { return node }
      if let name = o["name"] as? String, let value = held[name] { o["value"] = value }
      return o.mapValues(put)
    }
    return try JSONSerialization.data(withJSONObject: put(JSONSerialization.jsonObject(with: Self.fixture("settings-chats"))))
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let http = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["content-type": "application/json"])!
    if request.httpMethod == "POST" {
      try await Task.sleep(for: .milliseconds(200))
      let fields = (try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: [String: [String]]])["fields"]!
      lock.withLock { () -> Void in
        for s in ProgressScene.Setting.allCases { held[s.rawValue] = fields[s.rawValue] }
        _posted.append(fields)
      }
      return (try page(), http)
    }
    let path = request.url!.path()
    return (try path.hasSuffix("/meta") ? Self.fixture("meta") : path.hasSuffix("/summary") ? Self.fixture("summary") : page(), http)
  }
}

@MainActor final class ProgressFormTests: XCTestCase {
  func testPicksMadeWhileASaveIsOutFollowItEachAsOnePress() async throws {
    NSApplication.shared.setActivationPolicy(.accessory)
    let board = ChatsBoard()
    let address = BoardAddress("demo.invalid:1337")!
    let app = AppModel.shared
    let client = BoardClient(address: address, transport: board)
    guard case .ok(let meta) = await client.meta() else { return XCTFail("no meta") }
    app.stage(address: address, meta: meta, summary: nil, services: nil, client: client)
    let model = PageModel(path: Place.settingsTabs[0], app: app)
    await model.read()
    func form() throws -> ProgressForm {
      guard case .settings(let view)? = model.view else { throw CancellationError() }
      return ProgressForm(app: app, model: model, form: try XCTUnwrap(view.groups.first { $0.id == "settings:chats:card" }))
    }
    let picked = ProgressScene.Choices(whileWorking: "reaction", detail: "trail", afterAnswer: "trail")
    try form().pick(.working, "trail")
    while model.pressing.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertFalse(try form().locked)
    try form().pick(.after, "trail")
    try form().pick(.working, "reaction")
    XCTAssertEqual(try form().choices, picked)
    for _ in 0..<300 where board.posted.count < 3 || !model.drafts.forms.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(board.posted.map { [$0["whileWorking"], $0["detail"], $0["afterAnswer"]].map { $0?.first ?? "" } },
                   [["card", "trail", "line"], ["card", "trail", "trail"], ["reaction", "trail", "trail"]])
    XCTAssertTrue(model.drafts.forms.isEmpty)
    XCTAssertEqual(try form().choices, picked)
  }
}
