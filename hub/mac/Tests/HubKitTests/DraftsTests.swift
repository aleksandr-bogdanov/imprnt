import Foundation
import Testing
@testable import HubKit

// What was typed survives every read again, with the version its form was read with, and the reader keeps their place
// (MA12 MA26).
@Suite("Drafts") struct DraftsTests {
  func change(_ name: String = "chat-open") throws -> BoardForm {
    guard case .chat(let v) = try Fixtures.page(name) else { throw Fixtures.Failure.notAPage }
    return v.change!
  }

  @Test func whatWasTypedSurvivesARead() throws {
    let form = try change()
    let model = form.inputs.first { $0.name == "model" }!
    var d = Drafts(path: "/chats/5")
    d.set(model, in: form, to: ["sonnet"])
    // The Board read again: its value is still the old one, and what was typed stays shown, marked not saved.
    let again = try change()
    let reread = again.inputs.first { $0.name == "model" }!
    #expect(d.value(reread, in: again) == ["sonnet"])
    #expect(d.changed(reread, in: again))
    #expect(d.editing(again))
    let sent = d.submit(again)!
    #expect(sent.fields["model"] == ["sonnet"])
    #expect(sent.fields["preset"] == form.inputs.first { $0.name == "preset" }!.value)
    #expect(sent.path == form.submit!.path)
    let at = d.revision(form.id)
    // Typed again while the save was out: that stays, and goes with the form's version as the Board now has it.
    d.set(model, in: form, to: ["opus"])
    d.saved(form.id, at: at)
    #expect(d.editing(again) && d.value(reread, in: again) == ["opus"])
    #expect(d.submit(again)!.fields["version"] == again.version.map { [$0] })
    d.saved(form.id, at: d.revision(form.id))
    #expect(!d.editing(again))
  }

  @Test func theVersionReadWithGoesWithTheSave() throws {
    let data = json(#"{"id":"settings:chats","title":"Chats","version":"v1","inputs":[{"id":"a","name":"a","label":"A","kind":"text","value":["1"]}],"submit":{"id":"save","type":"press","label":"Save","path":"/settings","fields":{"tab":["chats"]},"style":"primary"}}"#)
    let v1 = try JSONDecoder().decode(BoardForm.self, from: data)
    let v2 = try JSONDecoder().decode(BoardForm.self, from: json(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\"v1\"", with: "\"v2\"")))
    var d = Drafts(path: "/settings/chats")
    d.set(v1.inputs[0], in: v1, to: ["2"])
    let sent = d.submit(v2)!
    #expect(sent.fields["version"] == ["v1"])
    #expect(sent.fields["tab"] == ["chats"] && sent.fields["a"] == ["2"])
    #expect(Drafts(path: "/settings/chats").submit(v2)!.fields["version"] == ["v2"])
  }

  @Test func aRefusedChoiceGoesBackAndSaveAgainTakesTheNewVersion() throws {
    let data = json(#"{"id":"chat","title":"Chat","version":"v1","apply":true,"inputs":[{"id":"a","name":"a","label":"A","kind":"choice","value":["x"]},{"id":"b","name":"b","label":"B","kind":"text","value":["1"]}],"submit":{"id":"save","type":"press","label":"Save","path":"/chat","fields":{},"style":"primary"}}"#)
    let v1 = try JSONDecoder().decode(BoardForm.self, from: data)
    let v2 = try JSONDecoder().decode(BoardForm.self, from: json(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\"v1\"", with: "\"v2\"")))
    #expect(v1.apply)
    var d = Drafts(path: "/chats/5")
    d.set(v1.inputs[0], in: v1, to: ["y"])
    d.set(v1.inputs[1], in: v1, to: ["2"])
    // The refused choice shows the saved value again; the typed value stays.
    d.discard(v1.inputs[0], in: v1)
    #expect(d.value(v1.inputs[0], in: v1) == ["x"] && d.value(v1.inputs[1], in: v1) == ["2"])
    // Refused as stale: Save Again sends what was typed with the version the Board has now.
    #expect(d.submit(v2)!.fields["version"] == ["v1"])
    d.rebase(v1.id)
    #expect(d.submit(v2)!.fields["version"] == ["v2"] && d.submit(v2)!.fields["b"] == ["2"])
    d.discard(v1.inputs[1], in: v1)
    #expect(!d.editing(v1))
  }

  @Test func applyingOneSettingLeavesAnotherTypedValueUnsentAndKept() throws {
    let data = json(#"{"id":"chat","title":"Chat","version":"v1","apply":true,"inputs":[{"id":"a","name":"a","label":"A","kind":"choice","value":["x"]},{"id":"b","name":"b","label":"B","kind":"text","value":["1"]}],"submit":{"id":"save","type":"press","label":"Save","path":"/chat","fields":{},"style":"primary"}}"#)
    let form = try JSONDecoder().decode(BoardForm.self, from: data)
    var d = Drafts(path: "/chats/5")
    // A value typed and left with Tab, then a pick in the same form.
    d.set(form.inputs[1], in: form, to: ["2"])
    d.set(form.inputs[0], in: form, to: ["y"])
    let sent = d.submit(form, only: form.inputs[0])!
    #expect(sent.fields["a"] == ["y"] && sent.fields["b"] == ["1"] && sent.fields["version"] == ["v1"])
    // The Board took the pick: its draft goes, the typed value stays, marked not saved, against the form's new version.
    d.applied("a", in: form.id, sent: sent.fields["a"])
    let v2 = try JSONDecoder().decode(BoardForm.self, from: json(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\"v1\"", with: "\"v2\"")))
    #expect(!d.changed(v2.inputs[0], in: v2) && d.changed(v2.inputs[1], in: v2))
    #expect(d.submit(v2, only: v2.inputs[1])!.fields["version"] == ["v2"])
    // Changed again while the press was out: that stays.
    d.set(form.inputs[0], in: form, to: ["z"])
    d.applied("a", in: form.id, sent: ["y"])
    #expect(d.value(form.inputs[0], in: form) == ["z"])
  }

  @Test func anotherPageDropsWhatWasTyped() throws {
    let form = try change()
    var d = Drafts(path: "/chats/5")
    d.set(form.inputs[0], in: form, to: ["x"])
    d.moved(to: "/chats/5")
    #expect(d.editing(form))
    d.moved(to: "/chats/6")
    #expect(!d.editing(form))
  }

  @Test func aReadBegunBeforeAPressIsDropped() {
    var g = ReadGate()
    let first = g.begin()!
    let meanwhile = g.begin()
    #expect(meanwhile == nil)
    g.invalidate()
    let dropped = !g.end(first)
    #expect(dropped)
    let second = g.begin()!
    let kept = g.end(second)
    #expect(kept)
    let next = g.begin()
    #expect(next != nil)
  }

  @Test func theReaderKeepsTheirPlace() {
    let order = ["msg:1", "msg:2", "msg:3", "msg:4"]
    let after = ["msg:1", "msg:2", "msg:3", "msg:4", "msg:5"]
    #expect(Position.anchor(visible: ["msg:2", "msg:3"], order: order, following: false, after: after) == "msg:2")
    #expect(Position.anchor(visible: ["msg:3", "msg:4"], order: order, following: true, after: after) == nil)
    #expect(Position.anchor(visible: ["msg:9"], order: order, following: false, after: after) == nil)
  }
}
