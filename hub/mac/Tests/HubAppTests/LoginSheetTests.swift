import AppKit
import Foundation
import HubKit
import SwiftUI
import XCTest
@testable import HubApp

/// A plan's sign-in that ends on its own while the person is in its code field.
@MainActor final class LoginSheetTests: PressTests {
  /// The provider's page with a sign-in waiting for its code, or with none.
  private func provider(pending: Bool) throws -> Page {
    func put(_ node: Any) -> Any {
      if let list = node as? [Any] { return list.map(put) }
      guard var o = node as? [String: Any] else { return node }
      if var sent = o["pending"] as? [String: Any] {
        sent["link"] = "https://demo.invalid/sign-in"
        sent["codeForm"] = ["id": "code:1", "title": "Code", "inputs": [], "submit": ["id": "code", "type": "press", "label": "Send", "path": "/providers/claude-code/code"]] as [String: Any]
        o["pending"] = pending ? sent : nil
      }
      return o.mapValues(put)
    }
    let answer = try JSONSerialization.data(withJSONObject: put(JSONSerialization.jsonObject(with: fixture("press-provider-pending"))))
    guard case .page(let page) = try JSONDecoder().decode(Answer.self, from: answer) else { throw CocoaError(.coderReadCorrupt) }
    return page
  }

  func testASignInEndedUnderAPressInItsCodeFieldLetsThePressEnd() throws {
    NSApplication.shared.setActivationPolicy(.accessory)
    let app = AppModel.shared
    let model = PageModel(path: "/providers/claude-code", app: app)
    model.show(try provider(pending: true))
    let ended = try provider(pending: false)
    show(LoginSheet(model: model, login: "login:mac:household").environment(app))
    let field = try XCTUnwrap(find(NSTextField.self, in: window.contentView!) { $0.isEditable })
    window.makeFirstResponder(field)
    field.currentEditor()?.insertText("a-code-typed")
    pause(0.1)
    try press(during: { model.show(ended) })
  }
}
