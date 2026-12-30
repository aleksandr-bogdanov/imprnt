import AppKit
import Foundation
import HubKit
import SwiftUI
import XCTest
@testable import HubApp

// A setting's row in a window off every screen, over a Board that answers when the test lets it.

/// A settings Board that reflects the last press after a delay.
final class SlowBoard: Transport, @unchecked Sendable {
  static let name = "repairTries"
  private let chats: Bool
  private let lock = NSLock()
  private var _posted: [[String: [String]]] = []
  var posted: [[String: [String]]] { lock.withLock { _posted } }
  var repairTries: [String] { posted.map { $0[Self.name]![0] } }

  init(chats: Bool = false) { self.chats = chats }

  private func page() throws -> Data {
    let last = posted.last
    var held: [String: [String]] = [:]
    if chats {
      for s in ProgressScene.Setting.allCases { held[s.rawValue] = last?[s.rawValue] }
    } else {
      held[Self.name] = [last.map { $0[Self.name]![0] } ?? "3"]
    }
    func put(_ node: Any) -> Any {
      if let list = node as? [Any] { return list.map(put) }
      guard var o = node as? [String: Any] else { return node }
      if let name = o["name"] as? String, let value = held[name] { o["value"] = value }
      return o.mapValues(put)
    }
    return try JSONSerialization.data(withJSONObject: put(JSONSerialization.jsonObject(with: fixture(chats ? "settings-chats" : "settings-household"))))
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let http = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["content-type": "application/json"])!
    if request.httpMethod == "POST" {
      try await Task.sleep(for: .milliseconds(chats ? 200 : 300))
      let fields = (try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: [String: [String]]])["fields"]!
      lock.withLock { _posted.append(fields) }
      return (try page(), http)
    }
    let path = request.url!.path()
    return (try path.hasSuffix("/meta") ? fixture("meta") : path.hasSuffix("/summary") ? fixture("summary") : page(), http)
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

@MainActor final class ApplyRowTests: PressTests {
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
    show(Shown(model: model).environment(app))
    return (board, model)
  }

  /// One press of the stepper's arrow: SwiftUI rests the control at nought and reads which way it went.
  private func step(_ by: Double) throws {
    let stepper = try XCTUnwrap(find(NSStepper.self, in: window.contentView!))
    stepper.doubleValue = by
    stepper.sendAction(stepper.action, to: stepper.target)
    pause(0.05)
  }

  func testASaveUnderAPressInTheFieldLetsThePressEnd() throws {
    let (board, model) = try row()
    guard case .settings(let view)? = model.view else { return XCTFail("not settings") }
    let form = try XCTUnwrap(view.groups.first { $0.inputs.contains { $0.name == SlowBoard.name } })
    let input = try XCTUnwrap(form.inputs.first { $0.name == SlowBoard.name })
    try press(during: {
      model.drafts.set(input, in: form, to: ["4"])
      model.apply([input], in: form, source: "form:\(form.id)/\(input.name)", key: "form:" + form.id) {}
    })
    pause(0.5)
    XCTAssertEqual(board.repairTries, ["4"])
  }

  func testAStepperMovedUpAndBackSendsNothing() throws {
    let (board, model) = try row()
    for by in [1.0, 1, -1, -1] { try step(by) }
    pause(2)
    XCTAssertEqual(board.repairTries, [])
    XCTAssertTrue(model.drafts.forms.isEmpty)
  }

  func testAChangeMadeWhileASaveIsOutFollowsIt() throws {
    let (board, model) = try row()
    try step(1)
    while model.pressing.isEmpty { pause(0.01) }
    try step(-1)
    pause(2.2)
    XCTAssertEqual(board.repairTries, ["4", "3"])
    XCTAssertTrue(model.said.values.allSatisfy { !$0.refused })
    XCTAssertTrue(model.drafts.forms.isEmpty)
  }
}
