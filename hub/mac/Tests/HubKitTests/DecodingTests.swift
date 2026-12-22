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

  @Test func search() throws {
    guard case .search(let v) = try Fixtures.page("chats-search") else { Issue.record("not a search"); return }
    #expect(v.query == "store-cupboard" && v.base.path == "/chats/search?q=store-cupboard")
    let hit = try #require(v.hits.first)
    #expect(hit.chat == "Recipes" && hit.person == "Sam" && hit.id == "msg:\(hit.messageId)" && hit.chatId > 0)
    #expect(hit.snippet.contains("store-cupboard") && Formats.date(hit.at) != nil && !hit.time.isEmpty)
    #expect(v.hits.map(\.at) == v.hits.map(\.at).sorted(by: >))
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

  // The values behind the words (BD69 BD70): the app formats them itself.
  @Test func statusValues() throws {
    guard case .status(let v) = try Fixtures.page("status") else { Issue.record("not status"); return }
    let all = v.warnings!.act + v.warnings!.info
    #expect(all.allSatisfy { !$0.title.isEmpty })
    let twice = all.first { $0.kind == "message-twice" }!
    #expect(twice.title.hasPrefix("Message in") && twice.value == "received twice, answered once")
    #expect(all.first { $0.kind == "stranger" }?.step != nil)
    #expect(v.asks?.contains { $0.id.hasPrefix("join:") } == true)
    #expect(v.cutOff?.items.first?.name != nil && v.cutOff?.items.first?.value != nil)
    let machines = v.machines!.items
    #expect(machines.contains { $0.touch == .online } && machines.contains { $0.touch == .offline })
    let memory = machines.first!.facts.first { $0.id == "memory" }!
    #expect(memory.used != nil && memory.total != nil)
    #expect(machines.first!.facts.first { $0.id == "report" }?.at != nil)
    #expect(machines.first!.facts.contains { $0.missing })
    #expect(v.costs?.spent != nil && v.costs?.atApi != nil && v.costs?.period != nil)
    #expect(v.gaps == 0)
    let usage = v.providers!.items.compactMap(\.usage)
    #expect(usage.contains { $0.kind == "plan" && !$0.windows.isEmpty } && usage.contains { $0.kind == "key" && $0.spent != nil })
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

  @Test func chatsRows() throws {
    guard case .chats(let v) = try Fixtures.page("chats") else { Issue.record("not chats"); return }
    #expect(!v.people.isEmpty && v.rows.count == v.groups.flatMap(\.rows).count + (v.archived?.rows.count ?? 0))
    #expect(v.rows.allSatisfy { r in v.people.contains { $0.id == r.personId } && !r.engine.isEmpty && !r.machine.isEmpty })
    #expect(v.rows.contains { $0.channel == "telegram" } && v.rows.contains { $0.channel == "discord" })
    #expect(v.rows.contains { $0.archived && $0.status == nil })
    #expect(v.rows.contains { $0.status?.kind == .gone && $0.status?.state == .idle })
    #expect(v.rows.contains { $0.status?.kind == .answering && $0.status?.since != nil })
    #expect(v.rows.contains { $0.cost?.amount != nil && $0.cost?.plan == true })
  }

  @Test func chatValues() throws {
    guard case .chat(let v) = try Fixtures.page("chat-open") else { Issue.record("not a chat"); return }
    #expect(v.toolbar.contains { $0.id == "restart" && $0.action?.confirm != nil })
    #expect(v.overview?.facts.contains { $0.id == "cost" && $0.amount != nil } == true)
    #expect(v.overview?.facts.contains { $0.id == "costTotal" && $0.amount != nil } == true)
    // The tool server that is the person's tool links to it; the Hub's and Core's are names only.
    #expect(v.overview?.servers == ["hub", "imprnt", "calendar"])
    #expect(v.overview?.serverTools.map(\.server) == ["calendar"])
    #expect(v.overview?.serverTools.first?.link.path == "/settings/people/\(v.overview?.personId ?? 0)#tool-calendar" && v.overview?.serverTools.first?.mark != nil)
    #expect(v.overview?.permissions.isEmpty == false && v.overview?.personId != 0)
    #expect(v.change?.apply == true && v.change?.inputs.first { $0.name == "preset" }?.choices.contains { $0.confirm != nil } == true)
    // The agent is the preset alone: no model, effort or compaction of the chat's own (EN03).
    #expect(v.change?.inputs.map(\.name) == ["preset"])
    #expect(v.rename?.submit?.path == "/chats/\(v.chat)/rename" && v.rename?.inputs.first?.value == [v.name])
    guard case .chat(let gone) = try Fixtures.page("chat-gone") else { Issue.record("not a chat"); return }
    #expect(gone.rename == nil)
    let slow = v.slowest!.items.first!
    #expect(slow.message != nil && slow.tookSeconds != nil && slow.stamps?.came != nil)
  }

  @Test(arguments: ["chat-open", "chat-archived", "chat-gone", "chat-cut-off", "chat-paused", "chat-before", "press-chat-done", "press-chat-invalid"])
  func chat(_ name: String) throws {
    guard case .chat(let v) = try Fixtures.page(name) else { Issue.record("not a chat"); return }
    #expect(v.base.path == "/chats/\(v.chat)")
    #expect(!v.state.line.isEmpty)
    #expect(v.setup != nil && v.change != nil && v.progress != nil)
    #expect(v.history?.messages.allSatisfy { $0.id == "msg:\($0.message)" } == true)
    #expect(v.forms.allSatisfy { $0.submit != nil })
  }

  /// Every row of a chat's Settings has a household value it follows (BD75 EN37): the seeded chat follows each one,
  /// the other has its own preset and harvest, which Reset to Default sends back to following.
  @Test func chatFollows() throws {
    guard case .chat(let all) = try Fixtures.page("chat-open"), case .chat(let own) = try Fixtures.page("chat-own") else { Issue.record("not a chat"); return }
    let rows = { (c: ChatView) in [c.change, c.agent?.form, c.harvest?.form, c.harvest?.limit, c.progress].compactMap { $0?.inputs }.flatMap { $0 } }
    #expect(rows(all).count == 7 && rows(all).allSatisfy { $0.follows == true })
    #expect(rows(all).filter { $0.kind != .number }.allSatisfy { $0.resolved != nil && $0.choices.last?.value == $0.followValue })
    #expect(rows(own).filter { $0.follows == false }.map(\.name) == ["preset", "mode"])
    #expect(rows(own).first { $0.name == "mode" }?.defaultSent == ["default"])
  }

  @Test func chatForms() throws {
    guard case .chat(let v) = try Fixtures.page("chat-open") else { Issue.record("not a chat"); return }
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

  // Workers, a worker and Settings' Machines tab as values (BD61 BD69).
  @Test func workers() throws {
    guard case .workers(let v) = try Fixtures.page("workers") else { Issue.record("not workers"); return }
    #expect(v.base.path == "/workers" && !v.running.isEmpty && !v.finished.isEmpty)
    #expect(v.running.contains { $0.kind == .council } && v.running.contains { $0.state == .waiting && $0.startedAt == nil })
    #expect(v.running.allSatisfy { $0.controls.contains { $0.id == "stop" } })
    #expect(v.finished.contains { $0.state == .failed && $0.endedAt != nil && $0.cost != nil })
    guard case .worker(let done) = try Fixtures.page("worker-done"), case .worker(let working) = try Fixtures.page("worker-working") else { Issue.record("not a worker"); return }
    #expect(done.row.worker == 3 && done.result != nil && !done.commands.isEmpty && done.commands.allSatisfy { !$0.name.isEmpty })
    #expect(done.facts.contains { $0.id == "ended" && $0.at != nil } && done.facts.contains { $0.id == "cost" && $0.amount != nil })
    #expect(working.row.controls.contains { $0.id == "stop" } && !working.facts.contains { $0.id == "ended" })
  }

  @Test func machines() throws {
    guard case .machines(let v) = try Fixtures.page("machines") else { Issue.record("not machines"); return }
    #expect(v.base.path == "/settings/machines" && v.machines.count == 2)
    let pi = try #require(v.machines.first { $0.role == .main })
    #expect(pi.retire == nil && pi.rename?.inputs.first?.name == "name" && pi.slots?.form?.apply == true && pi.slots?.form?.version != nil)
    let mac = try #require(v.machines.first { $0.role == .added })
    #expect(mac.retire?.controls.map(\.id) == ["gone", "retire"] && mac.retire?.controls.last?.action?.confirm != nil)
    #expect(v.joins.first?.form?.submit?.path == "/machines/yes" && v.joins.first?.remove?.confirm != nil)
  }

  @Test func settingsTabs() throws {
    for tab in ["chats", "household"] {
      guard case .settings(let v) = try Fixtures.page("settings-" + tab) else { Issue.record("not settings"); return }
      #expect(v.tab == tab && !v.version.isEmpty && !v.groups.isEmpty)
      // The household's default preset saves with the presets, and has no key or default of its own.
      let settings = v.groups.filter { $0.submit?.path == "/settings" }
      #expect(v.groups.filter { $0.submit?.path != "/settings" }.map(\.id) == (tab == "chats" ? ["settings:chats:agent"] : []))
      #expect(settings.allSatisfy { $0.apply && $0.version == v.version })
      #expect(settings.flatMap(\.inputs).allSatisfy { $0.key != nil && $0.defaultValue != nil && ($0.help ?? "").count <= 75 })
    }
    guard case .settings(let household) = try Fixtures.page("settings-household") else { return }
    #expect(household.install != nil && household.sharedNotes?.link != nil)
    guard case .settings(let invalid) = try Fixtures.page("press-settings-invalid"), let notice = invalid.base.notice else { Issue.record("not settings"); return }
    #expect(notice.code == .invalid && notice.refused && notice.field != nil)
    guard case .settings(let done) = try Fixtures.page("press-settings-done") else { Issue.record("not settings"); return }
    #expect(done.base.notice?.code == .done)
  }

  @Test func agents() throws {
    guard case .agents(let v) = try Fixtures.page("agents") else { Issue.record("not agents"); return }
    #expect(v.base.path == "/settings/agents" && !v.presets.isEmpty && v.add?.combos.count == 4)
    #expect(v.add?.combos.allSatisfy { $0.form?.submit?.path == "/presets/add" && !$0.efforts.isEmpty } == true)
    let preset = try #require(v.presets.first { $0.household?.is == true })
    #expect(preset.form?.submit?.path == "/presets/edit" && preset.remove?.control?.confirm != nil && !preset.remove!.line.isEmpty)
    // Compaction is under More, and a preset a chat asked for says who made it (EN34).
    #expect(v.presets.allSatisfy { $0.more.contains("compaction") && $0.form?.inputs.contains { $0.name == "compaction" } == true })
    #expect(v.presets.contains { $0.usedBy?.lines.contains { $0.id == "made-by" } == true })
    #expect(preset.efforts(for: preset.model) != nil && preset.usedBy?.lines.isEmpty == false)
    #expect(v.presets.contains { $0.household?.is == false && $0.household?.ask != nil && $0.remove?.control?.confirm != nil })
    guard case .agents(let done) = try Fixtures.page("press-agents-done") else { Issue.record("not agents"); return }
    #expect(done.base.notice?.code == .done && done.landed != nil)
  }

  @Test func refusals() throws {
    guard case .chat(let v) = try Fixtures.page("press-chat-invalid") else { Issue.record("not a chat"); return }
    #expect(v.base.notice?.code == .invalid)
    guard case .machines(let machines) = try Fixtures.page("press-machines-stale"), let stale = machines.base.notice else { Issue.record("not machines"); return }
    #expect(stale.code == .stale && stale.refused)
    let line = Data(#"{"type":"said","notice":{"code":"done","said":"Saved.","stays":false}}"#.utf8)
    guard case .said(let done) = try JSONDecoder().decode(Answer.self, from: line) else { Issue.record("not said"); return }
    #expect(done.code == .done && !done.refused)
    guard case .error(let code, let said) = try Fixtures.answer("error-unavailable") else { Issue.record("not an error"); return }
    #expect(code == "unavailable" && !said.isEmpty)
    guard case .error(let tooLarge, _) = try Fixtures.answer("press-error-too-large") else { Issue.record("not an error"); return }
    #expect(tooLarge == "too-large")
  }

  @Test func unknownKindsAreUnsupported() throws {
    let page = try JSONDecoder().decode(Answer.self, from: json(#"{"type":"page","page":{"type":"watchers","path":"/watchers","title":"W","zoneLine":"","complete":true}}"#))
    guard case .page(.unsupported(let base)) = page else { Issue.record("not unsupported"); return }
    #expect(base.path == "/watchers")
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
