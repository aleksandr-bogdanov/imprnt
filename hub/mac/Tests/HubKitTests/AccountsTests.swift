import Foundation
import Testing
@testable import HubKit

// Accounts and People from the Board API's real answers (MA24 MA15): the views decode, Accounts' rows fold each secret's
// holders and each plan's logins into one row named as Status's Usage names it, and a group of boxes posts as the page.
@Suite("Accounts and People") struct AccountsTests {
  private func keys() throws -> KeysView {
    guard case .keys(let v) = try Fixtures.page("keys") else { throw Fixtures.Failure.notAPage }
    return v
  }
  private func status() throws -> StatusView {
    guard case .status(let v) = try Fixtures.page("status") else { throw Fixtures.Failure.notAPage }
    return v
  }

  @Test func keysDecode() throws {
    let v = try keys()
    #expect(v.base.path == "/settings/keys" && v.base.complete)
    #expect(v.shown == nil && v.confirm == nil)
    let key = v.secrets.first { $0.secret == "keys/openrouter" }!
    #expect(key.controls.map(\.id) == ["show", "remove"] && key.set?.submit?.path == "/secrets/set")
    #expect(v.secrets.contains { $0.tool?.personId == 2 })
    #expect(v.planLogins?.add?.inputs.first { $0.name == "machines" }?.kind == .checks)
    #expect(v.planLogins?.items.contains { $0.personId == 2 && $0.machines == ["mac"] } == true)
  }

  @Test func showAndRemoveAnswers() throws {
    guard case .keys(let shown) = try Fixtures.page("press-keys-shown"), case .keys(let asked) = try Fixtures.page("press-keys-confirm") else {
      Issue.record("not keys"); return
    }
    #expect(shown.shown?.secret == "keys/openrouter" && shown.shown?.value.isEmpty == false)
    #expect(asked.confirm?.control?.fields["yes"] == ["yes"])
    #expect(asked.confirm.map { c in c.users.allSatisfy { c.line.contains($0) } } == true)
  }

  @Test func rows() throws {
    let rows = try keys().accounts(status: try status(), formats: Formats(zone: TimeZone(identifier: "Europe/Berlin")!))
    // Each plan's household login, then each person's own, named as Status's Usage names them.
    let plans = rows.filter { $0.section == .plans }
    #expect(Set(plans.map(\.id)) == ["provider:claude-code", "provider:codex", "provider:codex/2"])
    let claude = plans.first { $0.id == "provider:claude-code" }!
    #expect(claude.bad && claude.state == Lines.macLoginBroken && claude.secrets.count == 2 && claude.plan != nil)
    #expect(plans.first { $0.id == "provider:codex/2" }?.login == "person-2")
    // A key by its provider's id, with its spend; a secret on several holders is one row.
    let key = rows.first { $0.id == "provider:key-openrouter" }!
    #expect(key.section == .keys && !key.usage.isEmpty && key.provider == "key-openrouter")
    // Each row is named as its name stands alone, the name Status's Usage gives the same thing (SE12).
    #expect(key.name == "OpenRouter key")
    #expect(rows.allSatisfy { !$0.name.hasPrefix("the ") })
    #expect(Set(rows.map(\.id)).count == rows.count)
    // A person's tool logins, named by a link from a chat.
    let tools = rows.filter { $0.named(by: "tools:2") }
    #expect(!tools.isEmpty && tools.allSatisfy { $0.section == .tools && $0.personId == 2 })
    #expect(rows.first { $0.section == .tools && $0.state.isEmpty == false } != nil)
    // One tool of a person's, named by a chat's tool server, signed in or not.
    let calendar = rows.filter { $0.named(by: AccountEntry.toolSelector(person: 1, tool: "calendar")) }
    #expect(calendar.count == 1 && calendar[0].section == .tools && calendar[0].personId == 1)
    #expect(rows.filter { $0.named(by: AccountEntry.toolSelector(person: 2, tool: "calendar")) }.isEmpty)
  }

  @Test func provider() throws {
    guard case .provider(let v) = try Fixtures.page("provider-claude-code") else { Issue.record("not provider"); return }
    #expect(v.engine == "claude-code" && !v.logins.isEmpty && !v.days.isEmpty)
    #expect(v.logins.allSatisfy { !$0.controls.isEmpty || $0.pending != nil })
    guard case .provider(let pending) = try Fixtures.page("press-provider-pending") else { Issue.record("not provider"); return }
    #expect(pending.base.refresh == 3 && pending.base.notice?.code == .done)
    #expect(pending.logins.contains { $0.pending?.cancel != nil })
    guard case .provider(let key) = try Fixtures.page("provider-key-openrouter") else { Issue.record("not provider"); return }
    #expect(key.engine == nil && key.logins.isEmpty && key.usage?.kind == "key")
  }

  @Test func people() throws {
    guard case .people(let v) = try Fixtures.page("people") else { Issue.record("not people"); return }
    #expect(v.people.count == 2 && v.people.allSatisfy { $0.openChats > 0 })
    #expect(v.people.contains { $0.own && $0.controls.first?.action?.path == "/presets/person" })
    guard case .person(let p) = try Fixtures.page("person-2") else { Issue.record("not person"); return }
    #expect(p.rename?.submit?.path == "/people/name" && p.runsOn?.form?.version != nil)
    #expect(p.runsOn?.login?.link?.browser == false)
    #expect(p.quiet?.form?.apply == true && p.quiet?.limits?.names.isEmpty == false)
    #expect(p.harvest?.apply == true && p.councils?.submit?.path == "/presets/councils")
    #expect(p.tools?.logins.first?.key != nil)
    #expect(p.instructions?.items.first?.all?.pick == true && p.instructions?.add?.submit?.path == "/instructions/save")
    guard case .personAdd(let add) = try Fixtures.page("press-person-add-invalid") else { Issue.record("not person-add"); return }
    #expect(add.base.notice?.code == .invalid)
    #expect(add.form?.inputs.first { $0.name == "account" }?.value == ["not-a-number"])
  }

  // The sample is made up: the demo Board's plugins have nothing connected.
  @Test func plugins() throws {
    struct Sample: Decodable { var page: Page; var status: [StatusView.Plugin] }
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../plugins-sample.json").standardizedFileURL
    let sample = try JSONDecoder().decode(Sample.self, from: Data(contentsOf: file))
    guard case .plugins(let v) = sample.page else { Issue.record("not plugins"); return }
    #expect(v.base.path == Place.plugins.path && v.plugins.map(\.on) == [true, false] && v.plugins.map(\.state) == [.on, .idle])
    let mail = v.plugins[0], off = v.plugins[1]
    // The switch applies as it changes, so the page finds its form by its id.
    #expect(mail.switch?.apply == true && sample.page.form("plugin:mail:switch")?.submit?.path == "/plugins/mail/switch")
    #expect(off.people.isEmpty && off.line != nil && off.source != nil)
    let mine = try #require(mail.people.first?.settings)
    #expect(mine.items.map(\.item.state) == [.on, .bad] && mine.items[0].item.controls.count == 2 && mine.items[0].forms.first?.inputs.first?.kind == .secret)
    #expect(mine.forms.first?.inputs.last?.kind == .switch && mail.people[1].settings.empty != nil)
    let connect = try #require(mine.add.first), server = try #require(connect.inputs.first { $0.name == "server" })
    #expect(!connect.asks(server) && connect.asks(server) { _ in ["other"] })
    // The lists: a row's menu sends its pick, and a text what was typed, each with the rest of the form as read.
    let folders = try #require(mine.tables.first), list = try #require(folders.lists.first), form = try #require(list.form)
    #expect(folders.lists.map(\.item) == mine.items.map(\.id) && mail.people[1].settings.tables.isEmpty && list.pick?.inputs.first?.kind == .checks && list.columns.count == 3)
    let row = try #require(list.rows.first { $0.text != nil }), menu = try #require(row.input), was = try #require(list.input(menu)).value, text = try #require(list.input(row.text))
    let given = try #require(list.gives(row, ""))
    #expect(given.fields[menu] == [""] && given.fields[menu.replacingOccurrences(of: "row", with: "was")] == was && given.fields[text.name] == text.value)
    #expect(sample.page.form(form.id) == form && list.rows.last?.words != nil && list.rows.last?.remove == nil && list.rows.last?.text == nil)
    var drafts = Drafts(path: v.base.path)
    drafts.set(text, in: form, to: ["the landlord"])
    let sent = try #require(drafts.submit(form, only: [text]))
    #expect(sent.fields[text.name] == ["the landlord"] && sent.fields["was-" + text.name] == text.value && sent.fields[menu] == was)
    // The texts the person and the AI share: opened from a form, rules as rows, corrections with no form, and long texts with a default.
    let texts = try #require(mine.tables.last)
    #expect(mine.forms.map(\.id).contains(texts.form ?? "") && texts.button != nil && texts.lists.map(\.columns.count) == [1, 2, 0, 0, 0])
    #expect(texts.lists[1].form == nil && texts.lists[1].rows.allSatisfy { $0.line != nil && $0.words != nil } && texts.lists[1].empty != nil)
    #expect(texts.lists[2].input(texts.lists[2].text)?.differs == true && texts.lists[4].input(texts.lists[4].text)?.differs == false)
    #expect(sample.status.map(\.name) == ["Mail"] && sample.status[0].items.count == 2)
  }

  // A Board of before gives 1 table, with its headings beside its lists.
  @Test func oneTable() throws {
    let old = #"{"items":[],"forms":[],"add":[],"table":{"title":"Where mail goes","columns":["Folder","What goes in"],"lists":[{"id":"l","tab":"t","item":"i","button":"b","rows":[],"lines":[]}]}}"#
    let s = try JSONDecoder().decode(PluginSettings.self, from: Data(old.utf8))
    #expect(s.tables.count == 1 && s.tables[0].lists[0].columns == ["Folder", "What goes in"])
  }

  // None ticked posts the empty value after the boxes, as the page's form does, so it reads as none.
  @Test func boxesPostAsThePage() throws {
    guard case .person(let p) = try Fixtures.page("person-2"), let form = p.quiet?.form else { Issue.record("no quiet hours"); return }
    let important = form.inputs.first { $0.kind == .checks }!
    var drafts = Drafts(path: p.base.path)
    #expect(drafts.submit(form, only: important)?.fields["important"] == [""])
    drafts.set(important, in: form, to: [important.choices[0].value])
    #expect(drafts.submit(form, only: important)?.fields["important"] == [important.choices[0].value, ""])
  }
}
