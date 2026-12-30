import AppKit
import Foundation
import HubKit
import XCTest
@testable import HubApp

// The two questions of Progress in chat over a Board that takes its time: a pick is one press, and the next may be made
// while it is out.

@MainActor final class ProgressFormTests: XCTestCase {
  func testPicksMadeWhileASaveIsOutFollowItEachAsOnePress() async throws {
    NSApplication.shared.setActivationPolicy(.accessory)
    let board = SlowBoard(chats: true)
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
    let picked = ProgressScene.Choices(detail: "full", afterAnswer: "trail")
    try form().pick(.working, "trail")
    while model.pressing.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
    XCTAssertFalse(try form().locked)
    try form().pick(.after, "trail")
    try form().pick(.working, "full")
    XCTAssertEqual(try form().choices, picked)
    for _ in 0..<300 where board.posted.count < 3 || !model.drafts.forms.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(board.posted.map { [$0["detail"], $0["afterAnswer"]].map { $0?.first ?? "" } },
                   [["trail", "line"], ["trail", "trail"], ["full", "trail"]])
    XCTAssertTrue(model.drafts.forms.isEmpty)
    XCTAssertEqual(try form().choices, picked)
  }
}
