import Foundation
import Testing
@testable import HubKit

// The app decodes the Board API's real answers, and tolerates what it does not know (2.3).
@Suite("Decoding") struct DecodingTests {
  @Test func meta() throws {
    let m = try JSONDecoder().decode(Meta.self, from: Fixtures.data("meta"))
    #expect(m.api == 1)
    #expect(!m.machine.isEmpty && !m.zone.isEmpty)
    #expect(m.nav.first?.path == "/" && m.nav.first?.native == true)
    #expect(m.nav.contains { $0.path == "/chats" && $0.native })
    #expect(m.nav.contains { !$0.native })
    #expect(!m.settings.isEmpty)
  }

  @Test func summary() throws {
    let s = try JSONDecoder().decode(Summary.self, from: Fixtures.data("summary"))
    #expect(s.complete)
    #expect(!s.warnings.isEmpty)
    #expect(s.waiting == s.warnings.filter(\.waits).count + s.asks.count + s.cutOff.count)
    #expect(s.asks.contains { $0.id.hasPrefix("join:") })
    let seen = s.warnings.first { $0.controls.contains { $0.id == "seen" } }!
    #expect(seen.controls.first { $0.id == "seen" }?.action?.fields["key"] == [seen.key])
    let partial = try JSONDecoder().decode(Summary.self, from: Fixtures.data("summary-incomplete"))
    #expect(!partial.complete && partial.checked == nil)
  }

  @Test func status() throws {
    guard case .status(let v) = try Fixtures.page("status") else { Issue.record("not status"); return }
    #expect(v.base.path == "/" && !v.base.title.isEmpty && v.base.complete)
    #expect(!v.controls.isEmpty)
    #expect(v.warnings?.act.isEmpty == false)
    #expect(v.machines?.items.isEmpty == false)
    #expect(v.machines?.items.first?.facts.contains { $0.meter != nil } == true)
    #expect(v.history?.rows.isEmpty == false)
    guard case .status(let incomplete) = try Fixtures.page("status-incomplete") else { Issue.record("not status"); return }
    #expect(!incomplete.base.complete)
  }

  @Test func checkAgainKeepsTheRest() throws {
    guard case .status(let full) = try Fixtures.page("status"), case .status(let top) = try Fixtures.page("status-top-only") else {
      Issue.record("not status"); return
    }
    #expect(top.topOnly && top.warnings == nil)
    let merged = full.merging(top: top)
    #expect(merged.warnings == full.warnings && merged.machines == full.machines)
    #expect(merged.checkedLine == top.checkedLine && merged.running == top.running)
  }

  @Test func chats() throws {
    guard case .chats(let v) = try Fixtures.page("chats") else { Issue.record("not chats"); return }
    #expect(v.columns != nil)
    let rows = v.groups.flatMap(\.rows)
    #expect(!rows.isEmpty)
    #expect(rows.allSatisfy { $0.id == "chat:\($0.chat)" && !$0.state.line.isEmpty })
    #expect(v.archived?.rows.first?.controls.isEmpty == false)
  }

  @Test(arguments: ["chat-open", "chat-archived", "chat-gone", "chat-cut-off", "chat-paused", "chat-before", "press-chat-done", "press-chat-invalid"])
  func chat(_ name: String) throws {
    guard case .chat(let v) = try Fixtures.page(name) else { Issue.record("not a chat"); return }
    #expect(v.base.path == "/chats/\(v.chat)")
    #expect(!v.state.line.isEmpty)
    #expect(v.setup != nil && v.change != nil && v.compaction != nil && v.progress != nil)
    #expect(v.history?.messages.allSatisfy { $0.id == "msg:\($0.message)" } == true)
    #expect(v.forms.allSatisfy { $0.submit != nil })
  }

  @Test func chatForms() throws {
    guard case .chat(let v) = try Fixtures.page("chat-open") else { Issue.record("not a chat"); return }
    let model = v.change!.inputs.first { $0.name == "model" }!
    #expect(model.kind == .text && !model.suggestions.isEmpty)
    #expect(v.change!.inputs.first { $0.name == "preset" }?.kind == .choice)
    #expect(v.agent?.form?.pick == true)
    #expect(v.agent?.form?.inputs.first?.kind == .segmented)
    #expect(v.head.contains { $0.id == "restart" })
    // A negative message id is a post (2.1).
    #expect(v.history!.messages.contains { $0.message < 0 })
    #expect(v.history!.older != nil && v.history!.newest)
    guard case .chat(let before) = try Fixtures.page("chat-before") else { Issue.record("not a chat"); return }
    #expect(!before.history!.newest)
  }

  @Test func refusals() throws {
    guard case .chat(let v) = try Fixtures.page("press-chat-invalid") else { Issue.record("not a chat"); return }
    #expect(v.base.notice?.code == .invalid)
    guard case .said(let stale) = try Fixtures.answer("press-said-stale") else { Issue.record("not said"); return }
    #expect(stale.code == .stale && stale.refused)
    guard case .said(let done) = try Fixtures.answer("press-said-done") else { Issue.record("not said"); return }
    #expect(done.code == .done && !done.refused)
    guard case .error(let code, let said) = try Fixtures.answer("error-unavailable") else { Issue.record("not an error"); return }
    #expect(code == "unavailable" && !said.isEmpty)
    guard case .error(let tooLarge, _) = try Fixtures.answer("press-error-too-large") else { Issue.record("not an error"); return }
    #expect(tooLarge == "too-large")
  }

  @Test func unknownKindsAreUnsupported() throws {
    let page = try JSONDecoder().decode(Answer.self, from: json(#"{"type":"page","page":{"type":"backup","path":"/backup","title":"B","zoneLine":"","complete":true}}"#))
    guard case .page(.unsupported(let base)) = page else { Issue.record("not unsupported"); return }
    #expect(base.path == "/backup")
    let control = try JSONDecoder().decode(Control.self, from: json(#"{"id":"x","type":"upload","label":"Up","path":"/x"}"#))
    #expect(control == .unsupported(id: "x", label: "Up", path: "/x"))
    let input = try JSONDecoder().decode(Input.self, from: json(#"{"id":"a","name":"a","label":"A","kind":"colour","value":["red"]}"#))
    #expect(input.kind == .unsupported && input.value == ["red"])
  }

  @Test func oneOddItemNeverFailsTheList() throws {
    let item = try JSONDecoder().decode(Item.self, from: json(#"{"id":"i","title":"T","controls":[{"id":"a","type":"press","label":"A","path":"/a","fields":{},"style":"default"},7,{"id":"b","type":"link","label":"B","path":"/b","browser":true}],"facts":"no"}"#))
    #expect(item.controls.map(\.id) == ["a", "b"])
    #expect(item.facts.isEmpty)
  }
}
