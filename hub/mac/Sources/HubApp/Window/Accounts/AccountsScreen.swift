import HubKit
import SwiftUI

// Accounts (MA24 MA15): what the Hub signs in with, as one table in sections, Plans, Keys, Tool logins, Chat apps and
// the Hub's own, each row with whose it is, its state when it is not the normal one, its use from Status's Usage and
// when it was set. The selected row's facts, logins and use are in the inspector; Add Plan Login and Add Tool in the
// toolbar. Status is read again here, never opened, so reading it starts no check (BD65).

/// A sheet Accounts shows.
enum AccountSheet: Identifiable {
  case show(Action, title: String)
  case change(BoardForm)
  case login(provider: String, login: String)
  case toolKey(person: Int, form: BoardForm)
  case addPlanLogin
  case addTool(person: Int?)

  var id: String {
    switch self {
    case .show(let a, _): "show:" + (a.fields["name"]?.first ?? "")
    case .change(let f): "change:" + f.id
    case .login(let p, let l): "login:\(p):\(l)"
    case .toolKey(_, let f): "key:" + f.id
    case .addPlanLogin: "add-plan-login"
    case .addTool: "add-tool"
    }
  }
}

struct AccountsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  @State private var sheet: AccountSheet?
  /// Remove's first answer: every user named, and Remove again (SE15).
  @State private var removing: KeysView.Confirm?
  private var kept = KeptTable<AccountEntry>("accounts", sorts: [
    ("name", KeyPathComparator(\AccountEntry.name)),
    ("whose", KeyPathComparator(\AccountEntry.whose)),
    ("state", KeyPathComparator(\AccountEntry.state, order: .reverse)),
    ("usage", KeyPathComparator(\AccountEntry.usage)),
    ("set", KeyPathComparator(\AccountEntry.setAt, order: .reverse)),
  ])

  var body: some View {
    let model = app.page(Place.accounts.path!)
    let status = app.page(Place.status.path!)
    let view: KeysView? = if case .keys(let v)? = model.view { v } else { nil }
    let statusView: StatusView? = if case .status(let s)? = status.view { s } else { nil }
    let rows = view?.accounts(status: statusView, formats: app.formats) ?? []
    let selected = rows.first { selection.count == 1 && selection.contains($0.id) }
    Group {
      if let view { table(view: view, rows: rows, model: model) } else { PageContent(model: model) }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .readsAgain(status)
    .hubInspector("accounts", tabs: AccountInspector.tabs) { tab in
      if let selected { AccountInspector(model: model, entry: selected, tab: tab, sheet: $sheet) } else { NoSelection() }
    }
    .navigationTitle(Place.accounts.title)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button { sheet = .addPlanLogin } label: { Text(verbatim: Lines.macAddPlanLogin) }
          .disabled(view?.planLogins?.add == nil || !app.confirmed)
        Button { sheet = .addTool(person: selected?.section == .tools ? selected?.personId : nil) } label: { Text(verbatim: Lines.macAddTool) }
          .disabled(!app.confirmed)
        Button { app.openInBrowser(Place.accounts.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .sheet(item: $sheet) { AccountSheetView(sheet: $0, keys: model, add: view?.planLogins?.add).environment(app) }
    .confirmationDialog(removing?.line ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { c in
      if let again = c.control {
        Button(role: .destructive) { Task { await model.pressToBar(again, source: "remove:" + c.secret) } } label: { Text(verbatim: again.label) }
      }
      Button(role: .cancel) { } label: { Text(verbatim: Lines.macCancel) }
    } message: { c in
      Text(markdown: c.line)
    }
    .onChange(of: view?.confirm) { _, c in if let c { removing = c } }
    .onChange(of: app.account, initial: true) { follow(rows) }
    .onChange(of: rows.map(\.id)) { follow(rows) }
  }

  private func table(view: KeysView, rows: [AccountEntry], model: PageModel) -> some View {
    let sections = AccountEntry.Section.allCases.map { s in (s, rows.filter { $0.section == s }.sorted(using: kept.order)) }.filter { !$0.1.isEmpty }
    return Table(of: AccountEntry.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macName, value: \.name) { e in Text(verbatim: e.name).help(e.secrets.first?.secret ?? e.plan?.line ?? "") }
        .width(min: 120, ideal: 200)
        .customizationID("name")
      TableColumn(Lines.macColWhose, value: \.whose) { e in Text(verbatim: e.whose) }
        .width(min: 60, ideal: 90, max: 140)
        .customizationID("whose")
      TableColumn(Lines.macState, value: \.state) { e in
        if !e.state.isEmpty { StateMark(state: e.bad ? .bad : .idle, line: e.state) }
      }
      .width(min: 60, ideal: 120, max: 180)
      .customizationID("state")
      TableColumn(Lines.macUsageHeading, value: \.usage) { e in Text(verbatim: e.usage).monospacedDigit().foregroundStyle(.secondary).help(e.usage) }
        .width(min: 80, ideal: 170)
        .customizationID("usage")
      TableColumn(Lines.macColSet, value: \.setAt) { e in
        Text(verbatim: e.setAt.isEmpty ? "" : app.formats.listed(e.setAt)).monospacedDigit().foregroundStyle(.secondary).help(e.setLine)
      }
      .width(min: 60, ideal: 90)
      .customizationID("set")
    } rows: {
      ForEach(sections, id: \.0) { section, rows in
        Section(section.title) { ForEach(rows) { TableRow($0) } }
      }
    }
    .collectionTable(selection: selection, copy: { ids in rows.filter { ids.contains($0.id) }.map { [$0.name, $0.whose, $0.state, $0.usage, $0.setLine] } },
                     empty: rows.isEmpty ? .none(view.unread ?? view.empty ?? Place.accounts.title, symbol: Place.accounts.symbol) : nil) { ids in
      if ids.count == 1, let e = rows.first(where: { ids.contains($0.id) }) { menu(e, model: model) }
    }
    .onChange(of: selection) {
      if selection.count == 1, let id = selection.first { app.account = id }
    }
  }

  /// A row's presses: Show, Change and Remove for a secret, Remove for a plan login setting. Their lines go to the
  /// press bar (P4); Show and Change open their sheets.
  @ViewBuilder private func menu(_ e: AccountEntry, model: PageModel) -> some View {
    if let s = e.secrets.first {
      ForEach(s.controls.compactMap(\.action), id: \.id) { a in
        if a.id == "show" { Button { sheet = .show(a, title: s.title) } label: { Text(verbatim: a.label) } }
        else { MenuPress(action: a, model: model, source: e.id + "/" + a.id) }
      }
      if let form = s.set { Button { sheet = .change(form) } label: { Text(verbatim: form.submit?.label ?? form.title) } }
    }
    if let remove = e.plan?.remove { MenuPress(action: remove, model: model, source: e.id + "/remove") }
  }

  /// The row a link named: a provider by Status's id, or every tool login of a person.
  private func follow(_ rows: [AccountEntry]) {
    guard let picked = app.account else { return }
    let named = Set(rows.filter { $0.named(by: picked) }.map(\.id))
    if !named.isEmpty, named != selection { selection = named }
  }
}

/// The sheet in force, drawn from the page it presses on.
private struct AccountSheetView: View {
  @Environment(AppModel.self) private var app
  let sheet: AccountSheet
  let keys: PageModel
  let add: BoardForm?

  var body: some View {
    switch sheet {
    case .show(let a, let title): ShowOnceSheet(action: a, title: title)
    case .change(let form): SecretSheet(model: keys, form: form)
    case .login(let provider, let login): LoginSheet(model: app.page("/providers/" + provider), login: login)
    case .toolKey(let person, let form): SecretSheet(model: app.page("/settings/people/\(person)"), form: form, input: "key")
    case .addPlanLogin: if let add { FormSheet(model: keys, form: add, title: Lines.macAddPlanLogin) }
    case .addTool(let person): AddToolSheet(person: person)
    }
  }
}

/// Add Tool: whose tool, then the person's own form for it, as their page has it.
private struct AddToolSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State var person: Int?

  var body: some View {
    let people: [PersonRow] = if case .people(let v)? = app.page(Place.people.path!).view { v.people } else { [] }
    let chosen = person ?? people.first?.personId
    let model = chosen.map { app.page("/settings/people/\($0)") }
    let view: PersonView? = if case .person(let v)? = model?.view { v } else { nil }
    Group {
      if let model, let form = view?.tools?.add {
        FormSheet(model: model, form: form, title: Lines.macAddTool) {
          Section { QuietLine(text: view?.tools?.about) }
        }
      } else {
        ProgressView().padding(40)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      Picker(selection: Binding(get: { chosen ?? 0 }, set: { person = $0 })) {
        ForEach(people) { Text(verbatim: $0.name).tag($0.personId) }
      } label: {
        Text(verbatim: Lines.macColWhose)
      }
      .padding([.horizontal, .top])
    }
    .readsAgain(app.page(Place.people.path!))
    .task(id: chosen) { if let model { await model.read() } }
  }
}
