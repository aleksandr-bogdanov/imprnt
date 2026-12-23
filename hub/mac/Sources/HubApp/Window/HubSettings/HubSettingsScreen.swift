import HubKit
import SwiftUI

// Household settings (MA24 BD68 BD74): the Board's Chats and Household tabs as one grouped form, a section per group under its
// introduction, each holding what a person changes and then its Advanced fold. Two switches at the very top, kept for this
// Mac: Show All Advanced Settings opens every fold at once, and Include Fine-Tuning Settings, which works only with it, adds
// the Hub's own timers and limits to the folds, after the advanced rows. Search looks through every row, by name, help and
// value, and opens the fold that holds a match; Open Quickly opens the fold of the row it picks, and turns on the switches
// that row needs. Each setting applies as it is changed, its group
// saved with its tab and the settings version (P3); the tabs share that version, so a save on one reads the other again.
// Progress in chat shows its three settings as its two questions (ProgressRows), the rest of its rows as any section.
// The Charts section carries Grafana's warnings from Status, with their presses, Install among them while Docker is
// missing: Status is their home, read again here, never opened (BD65).

struct HubSettingsScreen: View {
  @Environment(AppModel.self) private var app
  @AppStorage("hubSettings.advanced") private var advanced = false
  @AppStorage("hubSettings.fine") private var fine = false
  @State private var query: String

  init(query: String = "") { _query = State(initialValue: query) }

  var body: some View {
    let models = Place.settingsTabs.map { app.page($0) }
    let status = app.page(Place.status.path!)
    let tabs = models.compactMap { m -> (PageModel, SettingsTabView)? in if case .settings(let v)? = m.view { (m, v) } else { nil } }
    let readOnly = tabs.first { $0.1.readOnly }?.1.readOnlyLine
    Group {
      if tabs.isEmpty {
        PageContent(model: models[0])
      } else {
        SettingsForm(tabs: tabs, status: status, advanced: $advanced, fine: $fine, query: query)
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
    // A setting picked in Open Quickly, once the tabs are read: one of the fine-tuning needs both switches, and one in a
    // section of advanced settings alone the first.
    .onChange(of: [app.setting ?? "", String(tabs.count)], initial: true) {
      guard let key = app.setting else { return }
      guard let group = tabs.flatMap(\.1.groups).first(where: { $0.inputs.contains { $0.key == key } }) else { return }
      if group.inputs.contains(where: { $0.key == key && $0.fine }) { advanced = true; fine = true }
      if group.inputs.allSatisfy({ $0.advanced || $0.fine }) { advanced = true }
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
  @Binding var fine: Bool
  let query: String
  @AppStorage(ProgressDesign.key) private var progressDesign = ProgressDesign.recommended
  /// The sections whose Advanced a person set the other way than the switch at the top: all start as it says.
  @State private var turned: Set<String> = []

  /// A row a search keeps: its name, its help or its value, as its choices word it, holds the words typed.
  static func matches(_ input: Input, _ query: String) -> Bool {
    let text = [input.label, input.help ?? "", input.value.map(input.worded).joined(separator: " "), input.unit ?? ""].joined(separator: " ")
    return found(query, in: text)
  }
  static func found(_ query: String, in text: String) -> Bool {
    query.split(separator: " ").allSatisfy { text.localizedCaseInsensitiveContains($0) }
  }

  /// A row of the page: a setting with the group and tab it saves with. The whole group goes with each apply, so a
  /// row not shown still sends its value.
  struct Row: Identifiable {
    let model: PageModel
    let form: BoardForm
    let input: Input
    let readOnly: Bool
    var id: String { input.key ?? input.name }
  }

  /// A section: a group, with the rows shown now and those in its fold.
  struct Part: Identifiable {
    let id: String
    let title: String
    let about: String?
    let rows: [Row]
    let folded: [Row]
    let grafana: Bool
    /// Progress in chat, in the section that holds it, with those of its two rows a search keeps.
    var progress: ProgressForm?
    var questions: [ProgressPart] = []

    func holds(_ key: String) -> Bool {
      (rows + folded).contains { $0.id == key } || questions.contains { $0.settings.contains { $0.rawValue == key } }
    }
  }

  /// Whether Status holds a warning about Grafana, which its section shows even with no row shown.
  private var grafanaWarns: Bool {
    guard case .status(let s)? = status.view else { return false }
    return ((s.warnings?.act ?? []) + (s.warnings?.info ?? [])).contains { $0.kind.hasPrefix("grafana") }
  }

  private var parts: [Part] {
    tabs.flatMap { model, view in
      view.groups.map { group in
        let asked = group.inputs.filter { ProgressScene.Setting(rawValue: $0.name) != nil }
        let progress = asked.isEmpty ? nil : ProgressForm(app: app, model: model, form: group, readOnly: view.readOnly)
        let rows = group.inputs.filter { !asked.contains($0) }
          .filter { group.asks($0) { model.drafts.value($0, in: group) } }
          .filter { query.isEmpty ? (advanced && fine) || !$0.fine : Self.matches($0, query) }
          .map { Row(model: model, form: group, input: $0, readOnly: view.readOnly) }
        return Part(id: group.id, title: group.title, about: group.about, rows: rows.filter { !$0.input.advanced && !$0.input.fine },
                    folded: rows.filter { $0.input.advanced && !$0.input.fine } + rows.filter(\.input.fine), grafana: group.id == "settings:household:dashboards",
                    progress: progress, questions: progress.map { p in ProgressPart.allCases.filter { p.matches($0) { Self.found(query, in: $0) } } } ?? [])
      }
    }
    // A section of advanced rows alone is not worth its heading while they are folded: it shows with the first switch.
    .filter { !$0.rows.isEmpty || !$0.questions.isEmpty || (!$0.folded.isEmpty && (advanced || !query.isEmpty)) || ($0.grafana && query.isEmpty && grafanaWarns) }
  }

  var body: some View {
    let parts = parts
    ScrollViewReader { proxy in
      Form {
        if query.isEmpty {
          Section {
            Toggle(isOn: Binding(get: { advanced }, set: { advanced = $0; turned = [] })) { Text(verbatim: Lines.macShowAllAdvanced) }
            Toggle(isOn: $fine) {
              Text(verbatim: Lines.macIncludeFine)
              Text(verbatim: Lines.macIncludeFineAbout)
            }
            .disabled(!advanced)
          }
        }
        ForEach(parts) { part in
          Section {
            if let progress = part.progress {
              if query.isEmpty { ProgressRows(design: progressDesign, form: progress) }
              else { ForEach(part.questions) { ProgressRow(form: progress, part: $0) } }
            }
            rows(part.rows)
            if !part.folded.isEmpty { fold(part) }
            if part.grafana { Grafana(status: status) }
          } header: {
            SectionHead(title: part.title, about: part.about).id("section-" + part.id)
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
      // The setting picked in Open Quickly, once its tab is read and its switches on: its fold opens, and its section comes
      // to the top. A form scrolls to a section's heading, never to a row by its id.
      .onChange(of: app.setting.flatMap { key in parts.contains { $0.holds(key) } ? key : nil }, initial: true) { _, key in
        guard let key else { return }
        guard let part = parts.first(where: { $0.holds(key) }) else { return }
        if part.folded.contains(where: { $0.id == key }) { show(part, true) }
        Task { @MainActor in
          try? await Task.sleep(for: .milliseconds(150))
          withAnimation { proxy.scrollTo("section-" + part.id, anchor: .top) }
          app.setting = nil
        }
      }
    }
  }

  private func rows(_ rows: [Row]) -> some View {
    ForEach(rows) { row in
      Group {
        if row.form.id == "settings:chats:agent" {
          PresetMenuRow(model: row.model, form: row.form, input: row.input)
        } else {
          ApplyRow(model: row.model, form: row.form, input: row.input)
        }
      }
      .disabled(row.readOnly)
    }
  }

  /// A section's advanced rows under a disclosure row: a search opens it, as it then holds a match. The rows stand after
  /// it, not in it, since a disclosure group's own content is one row of the form.
  @ViewBuilder private func fold(_ part: Part) -> some View {
    let shown = !query.isEmpty || advanced != turned.contains(part.id)
    Fold(isExpanded: Binding(get: { shown }, set: { show(part, $0) })) {
      EmptyView()
    } label: {
      Text(verbatim: Lines.macAdvanced)
    }
    if shown { rows(part.folded) }
  }

  private func show(_ part: Part, _ open: Bool) {
    if open == advanced { turned.remove(part.id) } else { turned.insert(part.id) }
  }
}

/// A section's heading, with what the section is about under it.
struct SectionHead: View {
  let title: String
  let about: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(verbatim: title)
      if let about { Text(verbatim: about).font(.callout).fontWeight(.regular).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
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
