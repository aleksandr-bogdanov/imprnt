import AppKit
import HubKit
import SwiftUI

// People (MA24): the household's people as one table, with their chat app, what their new chats run on, its machine
// and their open chats, and Use household default in a row's menu where they have their own. The selected person's
// page is read for the inspector: Setup, Quiet hours and Plugins. + adds a person in a sheet.

struct PeopleScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  @State private var adding = false
  private var kept = KeptTable<PersonRow>("people", sorts: [
    ("name", KeyPathComparator(\PersonRow.name)),
    ("runsOn", KeyPathComparator(\PersonRow.runsOn)),
    ("chats", KeyPathComparator(\PersonRow.openChats, order: .reverse)),
  ])

  var body: some View {
    let model = app.page(Place.people.path!)
    let view: PeopleView? = if case .people(let v)? = model.view { v } else { nil }
    let people = (view?.people ?? []).sorted(using: kept.order)
    let selected = people.first { selection.count == 1 && selection.contains($0.id) }
    Group {
      if let view { table(view: view, people: people, model: model) } else { PageContent(model: model) }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .hubInspector("people", tabs: PersonInspector.tabs) { tab in
      if let selected { PersonInspector(person: selected.personId, tab: tab) } else { NoSelection() }
    }
    .navigationTitle(Place.people.title)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button { adding = true } label: { Label(view?.addLabel ?? Lines.macAddPerson, systemImage: "plus") }
          .help(Lines.macAddPerson)
          .disabled(!app.confirmed)
        Button { app.openInBrowser(Place.people.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .sheet(isPresented: $adding) { AddPersonSheet(model: app.page("/settings/people/new")).environment(app) }
    .onChange(of: app.person, initial: true) { follow(people) }
    .onChange(of: people.map(\.id)) { follow(people) }
  }

  private func table(view: PeopleView, people: [PersonRow], model: PageModel) -> some View {
    Table(of: PersonRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macName, value: \.name) { p in
        HStack(spacing: 6) {
          Text(verbatim: p.name)
          if let needs = p.needs { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).imageScale(.small).help(needs) }
        }
      }
      .width(min: 80, ideal: 120)
      .customizationID("name")
      TableColumn(Lines.macColApp) { p in Text(verbatim: p.appLine ?? "").foregroundStyle(.secondary) }
        .width(min: 60, ideal: 110)
        .customizationID("app")
      TableColumn(Lines.macColRunsOn, value: \.runsOn) { p in
        // Their own setup reads as a value, the household's quietly; nothing to run on is a state in its words.
        if p.none { StateMark(state: .bad, line: p.runsOn) }
        else { Text(verbatim: p.setup ?? p.runsOn).foregroundStyle(p.own ? .primary : .secondary).help([p.runsOn, p.pill].compactMap { $0 }.joined(separator: "\n")) }
      }
      .width(min: 120, ideal: 220)
      .customizationID("runsOn")
      TableColumn(Lines.macMachine) { p in Text(verbatim: p.machine ?? "").foregroundStyle(.secondary) }
        .width(min: 50, ideal: 70, max: 110)
        .customizationID("machine")
      TableColumn(Lines.macColOpenChats, value: \.openChats) { p in Text(verbatim: String(p.openChats)).monospacedDigit() }
        .width(min: 50, ideal: 80, max: 100)
        .customizationID("chats")
    } rows: {
      ForEach(people) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { ids in people.filter { ids.contains($0.id) }.map { [$0.name, $0.appLine ?? "", $0.runsOn, $0.machine ?? "", String($0.openChats)] } },
                     empty: people.isEmpty ? .none(view.unread ?? view.empty ?? Place.people.title, symbol: Place.people.symbol) : nil) { ids in
      if ids.count == 1, let p = people.first(where: { ids.contains($0.id) }) {
        ForEach(p.controls.compactMap(\.action), id: \.id) { MenuPress(action: $0, model: model, source: p.id + "/" + $0.id) }
      }
    }
    .onChange(of: selection) {
      if selection.count == 1, let p = people.first(where: { selection.contains($0.id) }) { app.person = p.personId }
    }
  }

  private func follow(_ people: [PersonRow]) {
    guard let n = app.person, let p = people.first(where: { $0.personId == n }), !selection.contains(p.id) else { return }
    selection = [p.id]
  }
}

/// Add a person: the Board's form, its line in the sheet, and the bot's invite link once Add gives one. A refused Add
/// keeps what was typed; one that adds stays open while there is an invite link to open.
struct AddPersonSheet: View {
  @Environment(\.dismiss) private var dismiss
  let model: PageModel

  private var view: PersonAddView? { if case .personAdd(let v)? = model.view { v } else { nil } }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let view, let form = view.form {
        Form {
          Section {
            DraftFields(model: model, form: form)
          } header: {
            Text(verbatim: form.title)
          } footer: {
            QuietLine(text: view.about)
          }
          SaidLine(model: model, source: "form:" + form.id)
          if let invite = view.invite, let url = URL(string: invite.url) {
            Button { NSWorkspace.shared.open(url) } label: { Label(invite.label, systemImage: "arrow.up.forward.square") }
          }
        }
        .formStyle(.grouped)
        HStack {
          Spacer()
          Button(role: .cancel) { dismiss() } label: { Text(verbatim: view.invite == nil ? Lines.macCancel : Lines.macDone) }
            .keyboardShortcut(.cancelAction)
          if let submit = model.drafts.submit(form) {
            PressButton(action: submit, model: model, source: "form:" + form.id, form: "form:" + form.id)
              .keyboardShortcut(.defaultAction)
          }
        }
        .padding()
      } else {
        PageContent(model: model).frame(height: 200)
      }
    }
    .frame(width: 500)
    .readsAgain(model)
  }
}
