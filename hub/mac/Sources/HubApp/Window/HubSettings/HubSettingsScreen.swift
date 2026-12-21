import HubKit
import SwiftUI

// Hub settings (MA24 BD68): the Board's Chats, Household and Advanced tabs as one grouped form, a section per group.
// Common shows the Chats and Household groups, All adds Advanced's. Search filters the rows by name, help and value,
// and shows All by itself when only Advanced holds a match. Each setting applies as it is changed, its group saved with
// its tab and the settings version (P3); the three tabs share that version, so a save on one reads the others again.
// The Dashboards section carries Grafana's warnings from Status, with their presses, Install among them while Docker is
// missing: Status is their home, read again here, never opened (BD65).

struct HubSettingsScreen: View {
  @Environment(AppModel.self) private var app
  @AppStorage("hubSettings.scope") private var scope = Scope.common.rawValue
  @State private var query = ""

  enum Scope: String, CaseIterable { case common, all }

  var body: some View {
    let models = Place.settingsTabs.map { app.page($0) }
    let status = app.page(Place.status.path!)
    let tabs = models.compactMap { m -> (PageModel, SettingsTabView)? in if case .settings(let v)? = m.view { (m, v) } else { nil } }
    let readOnly = tabs.first { $0.1.readOnly }?.1.readOnlyLine
    Group {
      if tabs.isEmpty {
        PageContent(model: models[0])
      } else {
        SettingsForm(tabs: tabs, status: status, all: scope == Scope.all.rawValue, query: query)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: models[0]) }
    .modifier(AskFirst(model: models[0]))
    .modifier(AskFirst(model: models[1]))
    .modifier(AskFirst(model: models[2]))
    .modifier(AskFirst(model: status))
    .readsAgain(models[0])
    .readsAgain(models[1])
    .readsAgain(models[2])
    .readsAgain(status)
    .searchable(text: $query)
    .navigationTitle(Place.hubSettings.title)
    .navigationSubtitle(readOnly ?? "")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Picker(selection: $scope) {
          Text(verbatim: Lines.macCommon).tag(Scope.common.rawValue)
          Text(verbatim: Lines.macShowAll).tag(Scope.all.rawValue)
        } label: {
          Text(verbatim: Lines.macShowKinds)
        }
        .pickerStyle(.segmented)
        .help(Lines.macShowKinds)
        Button { app.openInBrowser(Place.hubSettings.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    // A search whose only matches are Advanced's shows them.
    .onChange(of: query) {
      guard scope == Scope.common.rawValue, !query.isEmpty else { return }
      let views = tabs.map(\.1)
      let common = views.filter { $0.tab != "advanced" }.flatMap(\.groups).contains { g in g.inputs.contains { SettingsForm.matches($0, query) } }
      let advanced = views.filter { $0.tab == "advanced" }.flatMap(\.groups).contains { g in g.inputs.contains { SettingsForm.matches($0, query) } }
      if !common && advanced { scope = Scope.all.rawValue }
    }
    // A setting picked in Open Quickly: shown even when it is Advanced's, once the tabs are read.
    .onChange(of: [app.setting ?? "", String(tabs.count)], initial: true) {
      guard let key = app.setting else { return }
      if tabs.contains(where: { $0.1.tab == "advanced" && $0.1.groups.contains { g in g.inputs.contains { $0.key == key } } }) { scope = Scope.all.rawValue }
    }
    // Every tab shares one settings version: a save on one leaves the others read with the old one, so they are read
    // again and the next change there is not refused as stale.
    .onChange(of: tabs.map(\.1.version)) { old, new in
      guard old.count == new.count, Set(new).count > 1 else { return }
      for (i, (model, _)) in tabs.enumerated() where old[i] == new[i] { Task { await model.read(again: true) } }
    }
  }
}

private struct SettingsForm: View {
  @Environment(AppModel.self) private var app
  let tabs: [(PageModel, SettingsTabView)]
  let status: PageModel
  let all: Bool
  let query: String

  /// A row a search keeps: its name, its help or its value, as its choices word it, holds the words typed.
  static func matches(_ input: Input, _ query: String) -> Bool {
    let words = query.split(separator: " ").map(String.init)
    let value = input.value.map { v in input.choices.first { $0.value == v }?.shown ?? v }.joined(separator: " ")
    let text = [input.label, input.help ?? "", value, input.unit ?? ""].joined(separator: " ")
    return words.allSatisfy { text.localizedCaseInsensitiveContains($0) }
  }

  /// A row of the page: a setting with the group and tab it saves with.
  struct Row: Identifiable {
    let model: PageModel
    let form: BoardForm
    let input: Input
    let readOnly: Bool
    var id: String { input.key ?? input.name }
  }

  /// A section: a group, and with All, Advanced's group of the same name after it, so one name is one section.
  struct Part: Identifiable {
    let id: String
    let title: String
    var about: [String]
    var rows: [Row]
    var grafana: Bool
  }

  private func parts(_ shown: [(PageModel, SettingsTabView)]) -> [Part] {
    var parts: [Part] = []
    for (model, view) in shown {
      for group in view.groups {
        let rows = group.inputs.filter { query.isEmpty || Self.matches($0, query) }.map { Row(model: model, form: group, input: $0, readOnly: view.readOnly) }
        let grafana = group.id == "settings:household:dashboards"
        if let i = parts.firstIndex(where: { $0.title == group.title }) {
          parts[i].rows += rows
          parts[i].about += [group.about].compactMap { $0 }
          parts[i].grafana = parts[i].grafana || grafana
        } else {
          parts.append(Part(id: group.id, title: group.title, about: [group.about].compactMap { $0 }, rows: rows, grafana: grafana))
        }
      }
    }
    return parts.filter { !$0.rows.isEmpty }
  }

  var body: some View {
    let shown = tabs.filter { all || $0.1.tab != "advanced" }
    let parts = parts(shown)
    ScrollViewReader { proxy in
      Form {
        ForEach(parts) { part in
          Section {
            ForEach(part.rows) { row in
              ApplyRow(model: row.model, form: row.form, input: row.input)
                .disabled(row.readOnly)
                .id("setting-" + row.id)
            }
            if part.grafana { Grafana(status: status) }
          } header: {
            Text(verbatim: part.title)
          } footer: {
            if !part.about.isEmpty { Text(verbatim: part.about.joined(separator: " ")).foregroundStyle(.secondary) }
          }
        }
        ForEach(shown, id: \.1.tab) { model, view in
          if query.isEmpty, let notes = view.sharedNotes {
            Section {
              LabeledContent {
                if let link = notes.link { ControlButton(control: .link(link), model: model, source: "shared-notes") }
              } label: {
                Text(verbatim: notes.line).foregroundStyle(.secondary)
              }
            } header: {
              Text(verbatim: notes.title)
            }
          }
          if query.isEmpty, let install = view.install {
            FactsSection(title: install.title, facts: install.facts.map { LabeledFact(label: $0.label, value: $0.value, help: $0.hint) })
          }
        }
      }
      .formStyle(.grouped)
      .overlay { if !query.isEmpty && parts.isEmpty { ContentUnavailableView.search(text: query) } }
      // The setting picked in Open Quickly, once its row is on the page: its tab may still be loading, or All coming.
      .onChange(of: app.setting.flatMap { key in parts.contains { $0.rows.contains { $0.id == key } } ? key : nil }, initial: true) { _, key in
        guard let key else { return }
        Task { @MainActor in
          withAnimation { proxy.scrollTo("setting-" + key, anchor: .center) }
          app.setting = nil
        }
      }
    }
  }
}

/// Grafana's state, as Status's warnings about it say it, each with its presses: Install while Docker is missing.
/// Nothing while it is fine, as a normal state is blank (P5).
private struct Grafana: View {
  let status: PageModel

  var body: some View {
    let warnings: [Warning] = if case .status(let s)? = status.view { ((s.warnings?.act ?? []) + (s.warnings?.info ?? [])).filter { $0.kind.hasPrefix("grafana") } } else { [] }
    ForEach(warnings) { w in
      VStack(alignment: .leading, spacing: 6) {
        LabeledContent {
          Text(verbatim: w.value ?? "").foregroundStyle(.orange).textSelection(.enabled)
        } label: {
          Text(verbatim: w.title)
        }
        .help([w.what, w.step].compactMap { $0 }.joined(separator: "\n"))
        ControlsRow(controls: w.controls, owner: w.id, model: status)
      }
    }
  }
}
