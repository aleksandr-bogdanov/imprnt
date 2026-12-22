import HubKit
import SwiftUI

// Hub settings (MA24 BD68 BD74): the Board's Chats and Household tabs as one grouped form, a section per group, each
// holding what a person changes and then its advanced tuning. One stock toggle at the top, Show Advanced Settings, kept
// for this Mac, shows the advanced rows in their own sections; a section of tuning alone shows only with it. Search
// filters every row, advanced ones included, by name, help and value, and Open Quickly turns the toggle on for an
// advanced row it picks. Each setting applies as it is changed, its group saved with its tab and the settings version
// (P3); the tabs share that version, so a save on one reads the other again. The Dashboards section carries Grafana's
// warnings from Status, with their presses, Install among them while Docker is missing: Status is their home, read
// again here, never opened (BD65); they show while advanced rows are hidden too.

struct HubSettingsScreen: View {
  @Environment(AppModel.self) private var app
  @AppStorage("hubSettings.advanced") private var advanced = false
  @State private var query = ""

  var body: some View {
    let models = Place.settingsTabs.map { app.page($0) }
    let status = app.page(Place.status.path!)
    let tabs = models.compactMap { m -> (PageModel, SettingsTabView)? in if case .settings(let v)? = m.view { (m, v) } else { nil } }
    let readOnly = tabs.first { $0.1.readOnly }?.1.readOnlyLine
    Group {
      if tabs.isEmpty {
        PageContent(model: models[0])
      } else {
        SettingsForm(tabs: tabs, status: status, advanced: $advanced, query: query)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: models[0]) }
    .modifier(AskFirst(model: models[0]))
    .modifier(AskFirst(model: models[1]))
    .modifier(AskFirst(model: status))
    .readsAgain(models[0])
    .readsAgain(models[1])
    .readsAgain(status)
    .searchable(text: $query)
    .navigationTitle(Place.hubSettings.title)
    .navigationSubtitle(readOnly ?? "")
    // A setting picked in Open Quickly: an advanced one turns the toggle on, once the tabs are read.
    .onChange(of: [app.setting ?? "", String(tabs.count)], initial: true) {
      guard let key = app.setting else { return }
      if tabs.contains(where: { $0.1.groups.contains { g in g.inputs.contains { $0.key == key && $0.advanced } } }) { advanced = true }
    }
    // Both tabs share one settings version: a save on one leaves the other read with the old one, so it is read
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
  @Binding var advanced: Bool
  let query: String
  @AppStorage(ProgressDesign.key) private var progress = ProgressDesign.today

  /// Progress in chat in the design under trial, its tuning after it; while a search filters rows, the rows are plain.
  private func pictured(_ part: Part) -> ProgressForm? {
    guard progress != .today, query.isEmpty, part.id == "settings:chats:card", let row = part.rows.first else { return nil }
    return ProgressForm(app: app, model: row.model, form: row.form)
  }

  /// A row a search keeps: its name, its help or its value, as its choices word it, holds the words typed.
  static func matches(_ input: Input, _ query: String) -> Bool {
    let words = query.split(separator: " ").map(String.init)
    let value = input.value.map { v in input.choices.first { $0.value == v }?.shown ?? v }.joined(separator: " ")
    let text = [input.label, input.help ?? "", value, input.unit ?? ""].joined(separator: " ")
    return words.allSatisfy { text.localizedCaseInsensitiveContains($0) }
  }

  /// A row of the page: a setting with the group and tab it saves with. The whole group goes with each apply, so a
  /// hidden advanced row still sends its value.
  struct Row: Identifiable {
    let model: PageModel
    let form: BoardForm
    let input: Input
    let readOnly: Bool
    var id: String { input.key ?? input.name }
  }

  /// A section: a group, with the rows shown now.
  struct Part: Identifiable {
    let id: String
    let title: String
    let about: String?
    let rows: [Row]
    let grafana: Bool
  }

  /// Whether Status holds a warning about Grafana, which its section shows even with no row shown.
  private var grafanaWarns: Bool {
    guard case .status(let s)? = status.view else { return false }
    return ((s.warnings?.act ?? []) + (s.warnings?.info ?? [])).contains { $0.kind.hasPrefix("grafana") }
  }

  private var parts: [Part] {
    tabs.flatMap { model, view in
      view.groups.map { group in
        let rows = group.inputs
          .filter { query.isEmpty ? advanced || !$0.advanced : Self.matches($0, query) }
          .map { Row(model: model, form: group, input: $0, readOnly: view.readOnly) }
        return Part(id: group.id, title: group.title, about: group.about, rows: rows, grafana: group.id == "settings:household:dashboards")
      }
    }
    .filter { !$0.rows.isEmpty || ($0.grafana && query.isEmpty && grafanaWarns) }
  }

  var body: some View {
    let parts = parts
    ScrollViewReader { proxy in
      Form {
        if query.isEmpty {
          Section {
            Toggle(isOn: $advanced) { Text(verbatim: Lines.macShowAdvanced) }
          }
        }
        ForEach(parts) { part in
          let pictures = pictured(part)
          Section {
            if let pictures {
              ProgressRows(design: progress, form: pictures).disabled(part.rows[0].readOnly)
            }
            ForEach(part.rows.filter { pictures == nil || ProgressScene.Setting(rawValue: $0.id) == nil }) { row in
              ApplyRow(model: row.model, form: row.form, input: row.input)
                .disabled(row.readOnly)
                .id("setting-" + row.id)
            }
            if part.grafana { Grafana(status: status) }
          } header: {
            Text(verbatim: part.title).id("section-" + part.id)
          } footer: {
            if let about = pictures.flatMap(progress.note) ?? part.about { Text(verbatim: about).foregroundStyle(.secondary) }
          }
        }
        ForEach(tabs, id: \.1.tab) { model, view in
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
      // The setting picked in Open Quickly, once its row is on the page: its tab may still be loading, or its toggle
      // just turned on.
      .onChange(of: app.setting.flatMap { key in parts.contains { $0.rows.contains { $0.id == key } } ? key : nil }, initial: true) { _, key in
        guard let key else { return }
        Task { @MainActor in
          // Drawn as pictures, the settings of Progress in chat are one block: its heading comes to the top.
          let block = progress != .today && query.isEmpty && ProgressScene.Setting(rawValue: key) != nil
          withAnimation { block ? proxy.scrollTo("section-settings:chats:card", anchor: .top) : proxy.scrollTo("setting-" + key, anchor: .center) }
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
          StateMark(state: .bad, line: w.value).textSelection(.enabled)
        } label: {
          Text(verbatim: w.title)
        }
        .help([w.what, w.step].compactMap { $0 }.joined(separator: "\n"))
        ControlsRow(controls: w.controls, owner: w.id, model: status)
      }
    }
  }
}
