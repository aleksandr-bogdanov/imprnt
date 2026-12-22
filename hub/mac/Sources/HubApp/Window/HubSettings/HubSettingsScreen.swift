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
//
// The household's settings can also stand divided over several pages (SidebarDesign), so the sections are a view of
// their own that any grouped form holds: SettingsPane is a form of them alone, SettingsSections goes inside another.
// The designs under trial decide which rows show, how the advanced ones are marked and what is explained.

struct HubSettingsScreen: View {
  @Environment(AppModel.self) private var app
  var place = Place.hubSettings
  @State private var query = ""

  var body: some View {
    let status = app.page(Place.status.path!)
    let readOnly = app.settingsTabs.first { $0.view.readOnly }?.view.readOnlyLine
    SettingsPane(place: place, query: query)
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: app.page(Place.settingsTabs[0])) }
      .modifier(AskFirst(model: status))
      .readsAgain(status)
      .searchable(text: $query)
      .navigationTitle(place.title)
      .navigationSubtitle(readOnly ?? "")
  }
}

/// A Board settings tab as read, with the page its changes are sent through.
struct SettingsTab {
  let model: PageModel
  let view: SettingsTabView
}

extension AppModel {
  /// The household's settings, as far as they are read.
  var settingsTabs: [SettingsTab] {
    Place.settingsTabs.compactMap { path in
      let model = page(path)
      return if case .settings(let v)? = model.view { SettingsTab(model: model, view: v) } else { nil }
    }
  }
}

/// The settings of one page as a form of their own.
struct SettingsPane: View {
  @Environment(AppModel.self) private var app
  let place: Place
  var query = ""

  var body: some View {
    Group {
      if app.settingsTabs.isEmpty {
        PageContent(model: app.page(Place.settingsTabs[0]))
      } else {
        Form { SettingsSections(place: place, query: query) }
          .formStyle(.grouped)
      }
    }
    .readsSettings()
  }
}

extension View {
  /// Under a page's table, the settings that stand on that page in the structure in use, as Hub programs has its log.
  @ViewBuilder func settingsBelow(_ place: Place) -> some View {
    if SidebarDesign.current.holdsSettings(place) {
      VSplitView {
        frame(minHeight: 120, idealHeight: 200, maxHeight: 300)
        SettingsPane(place: place).frame(minHeight: 200)
      }
    } else {
      self
    }
  }

  /// A page with settings on it: both tabs read while it is shown, and the setting picked in Open Quickly scrolled to.
  @ViewBuilder func readsSettings(if holds: Bool = true) -> some View {
    if holds { modifier(ReadsSettings()) } else { self }
  }
}

private struct ReadsSettings: ViewModifier {
  @Environment(AppModel.self) private var app
  @AppStorage("hubSettings.advanced") private var advanced = false
  @AppStorage(MarkingDesign.key) private var marking = MarkingDesign.today
  @AppStorage(ProgressDesign.key) private var progress = ProgressDesign.today

  func body(content: Content) -> some View {
    let models = Place.settingsTabs.map { app.page($0) }
    let tabs = app.settingsTabs
    ScrollViewReader { proxy in
      content
        // The setting picked, once its tab is read: an advanced one turns the toggle on or opens its fold first.
        .onChange(of: app.setting.flatMap { key in tabs.contains { $0.view.groups.contains { $0.inputs.contains { $0.settingKey == key } } } ? key : nil }, initial: true) { _, key in
          guard let key else { return }
          if marking != .fold, tabs.contains(where: { $0.view.groups.contains { $0.inputs.contains { $0.settingKey == key && $0.advanced } } }) { advanced = true }
          Task { @MainActor in
            // The rows just shown are laid out before they are scrolled to.
            try? await Task.sleep(for: .milliseconds(150))
            // Drawn as pictures, the settings of Progress in chat are one block: its heading comes to the top.
            let block = progress != .today && ProgressScene.Setting(rawValue: key) != nil
            withAnimation { block ? proxy.scrollTo("section-settings:chats:card", anchor: .top) : proxy.scrollTo("setting-" + key, anchor: .center) }
            app.setting = nil
          }
        }
    }
    .modifier(AskFirst(model: models[0]))
    .modifier(AskFirst(model: models[1]))
    .readsAgain(models[0])
    .readsAgain(models[1])
    // Both tabs share one settings version: a save on one leaves the other read with the old one, so it is read
    // again and the next change there is not refused as stale.
    .onChange(of: tabs.map(\.view.version)) { old, new in
      guard old.count == new.count, Set(new).count > 1 else { return }
      for (i, tab) in tabs.enumerated() where old[i] == new[i] { Task { await tab.model.read(again: true) } }
    }
  }
}

extension Input {
  /// What a setting is found by: its key, or its name for the household's preset, which has none.
  var settingKey: String { key ?? name }
}

/// A page's settings as sections of the form they stand in.
struct SettingsSections: View {
  @Environment(AppModel.self) private var app
  let place: Place
  var query = ""
  @AppStorage("hubSettings.advanced") private var advanced = false
  @AppStorage(MarkingDesign.key) private var marking = MarkingDesign.today
  @AppStorage(ExplainingDesign.key) private var explaining = ExplainingDesign.today
  @AppStorage(ListDesign.key) private var list = ListDesign.today
  @AppStorage(ProgressDesign.key) private var progress = ProgressDesign.today
  /// The sections whose advanced rows are unfolded.
  @State private var open: Set<String> = []

  /// Progress in chat in the design under trial; while a search filters rows, its rows are plain.
  private func pictured(_ part: Part) -> ProgressForm? {
    guard progress != .today, query.isEmpty, part.id == "settings:chats:card", let row = part.basic.first else { return nil }
    return ProgressForm(app: app, model: row.model, form: row.form)
  }

  /// A row a search keeps: its name, its help or its value, as its choices word it, holds the words typed.
  static func matches(_ input: Input, _ query: String) -> Bool {
    let words = query.split(separator: " ").map(String.init)
    let text = [input.label, input.help ?? "", input.value.map(input.worded).joined(separator: " "), input.unit ?? ""].joined(separator: " ")
    return words.allSatisfy { text.localizedCaseInsensitiveContains($0) }
  }

  /// A row of the page: a setting with the group and tab it saves with. The whole group goes with each apply, so a
  /// hidden advanced row still sends its value.
  struct Row: Identifiable {
    let model: PageModel
    let form: BoardForm
    let input: Input
    let readOnly: Bool
    var id: String { input.settingKey }
  }

  /// A section: a group, with its rows and its advanced ones.
  struct Part: Identifiable {
    let id: String
    let title: String
    let about: String?
    var basic: [Row] = []
    var tuning: [Row] = []
    var grafana: Bool { id == "settings:household:dashboards" }
  }

  /// Whether Status holds a warning about Grafana, which its section shows even with no row shown.
  private var grafanaWarns: Bool {
    guard case .status(let s)? = app.page(Place.status.path!).view else { return false }
    return ((s.warnings?.act ?? []) + (s.warnings?.info ?? [])).contains { $0.kind.hasPrefix("grafana") }
  }

  /// The page's sections in the Board's order, every setting that stands here in its own.
  private var parts: [Part] {
    let design = SidebarDesign.current
    let groups = app.settingsTabs.flatMap { tab in tab.view.groups.map { (tab, $0) } }
    var parts = groups.map { Part(id: $0.1.id, title: $0.1.title, about: $0.1.about) }
    for (tab, group) in groups {
      for input in group.inputs where list.shows(input.settingKey) && design.page(group: group.id, key: input.settingKey) == place && (query.isEmpty || Self.matches(input, query)) {
        // A setting that does nothing under the values its section has now is not asked.
        guard group.asks(input, now: { tab.model.drafts.value($0, in: group) }) else { continue }
        let row = Row(model: tab.model, form: group, input: input, readOnly: tab.view.readOnly)
        guard let i = parts.firstIndex(where: { $0.id == design.section(group: group.id, key: row.id) }) else { continue }
        if input.advanced { parts[i].tuning.append(row) } else { parts[i].basic.append(row) }
      }
    }
    return parts.filter { !$0.basic.isEmpty || !$0.tuning.isEmpty || ($0.grafana && query.isEmpty && grafanaWarns && design.page(group: $0.id, key: "") == place) }
  }

  var body: some View {
    let all = parts
    // A search looks through the advanced rows too, so it shows them plainly wherever they are.
    let searching = !query.isEmpty
    let folds = marking == .fold && !searching
    // A page of advanced rows alone has nothing else to show, so it asks for no switch.
    let onlyTuning = all.allSatisfy(\.basic.isEmpty)
    let shows = searching || advanced || onlyTuning
    let foot = marking == .foot && !searching
    if !searching, !folds, !onlyTuning, all.contains(where: { !$0.tuning.isEmpty }) {
      Section {
        Toggle(isOn: $advanced) { Text(verbatim: Lines.macShowAdvanced) }
      }
    }
    ForEach(all) { part in
      let tuning = shows && !foot && !folds ? part.tuning : []
      let pictures = pictured(part)
      if !part.basic.isEmpty || !tuning.isEmpty || (folds && !part.tuning.isEmpty) || (part.grafana && !searching && grafanaWarns) {
        Section {
          if let pictures { ProgressRows(design: progress, form: pictures).disabled(part.basic[0].readOnly) }
          rows(part.basic.filter { pictures == nil || ProgressScene.Setting(rawValue: $0.id) == nil })
          if marking == .caption, !searching, !tuning.isEmpty {
            Text(verbatim: Lines.macAdvanced).font(.caption).foregroundStyle(.secondary)
          }
          rows(tuning, advanced: true)
          if folds, !part.tuning.isEmpty {
            DisclosureGroup(isExpanded: Binding(get: { open.contains(part.id) }, set: { if $0 { open.insert(part.id) } else { open.remove(part.id) } })) {
              EmptyView()
            } label: {
              Text(verbatim: Lines.macAdvanced)
            }
            // The setting picked in Open Quickly opens its fold.
            .onChange(of: app.setting, initial: true) { _, key in
              if part.tuning.contains(where: { $0.id == key }) { open.insert(part.id) }
            }
            // Under the fold, not in it: a fold's own content is one row, its settings run together.
            if open.contains(part.id) { rows(part.tuning) }
          }
          if part.grafana { Grafana(status: app.page(Place.status.path!)) }
        } header: {
          SectionHead(lead: lead(part, in: all), title: part.title, intro: intro(part), rows: part.basic + (shows || folds ? part.tuning : []), explaining: explaining)
            .id("section-" + part.id)
        } footer: {
          if let about = pictures.flatMap(progress.note) ?? part.about { Text(verbatim: about).foregroundStyle(.secondary) }
        }
      }
    }
    if foot, shows {
      let tuned = all.filter { !$0.tuning.isEmpty }
      ForEach(tuned) { part in
        Section {
          rows(part.tuning)
        } header: {
          SectionHead(lead: part.id == tuned.first?.id ? Lines.macAdvanced : nil, title: part.title, intro: part.basic.isEmpty ? intro(part) : nil, rows: part.tuning, explaining: explaining)
        }
      }
    }
    if !searching { rest }
    if searching, all.isEmpty { ContentUnavailableView.search(text: query) }
  }

  private func rows(_ rows: [Row], advanced: Bool = false) -> some View {
    ForEach(rows) { row in
      Group {
        if row.form.id == "settings:chats:agent" {
          PresetMenuRow(model: row.model, form: row.form, input: row.input)
        } else {
          ApplyRow(model: row.model, form: row.form, input: row.input)
        }
      }
      .environment(\.rowLook, RowLook(quiet: advanced && marking == .quiet, symbol: advanced && marking == .symbol,
                                     line: explaining == .lines ? SettingTrial.settings[row.id].flatMap { $0.shown ? $0.help : nil } : nil))
      .disabled(row.readOnly)
      .id("setting-" + row.id)
    }
  }

  /// What the section is about. On Backup it holds only its few rows about old messages and retries, which the
  /// section's own words say little of.
  private func intro(_ part: Part) -> String? { place == .backup ? nil : SettingTrial.intros[part.id] }

  /// On Chat defaults, whose first sections a chat can set for itself and whose others it cannot, a line before each kind.
  private func lead(_ part: Part, in all: [Part]) -> String? {
    guard place == .chatDefaults, query.isEmpty else { return nil }
    let own = ["settings:chats:agent", "settings:chats:activity", "settings:chats:harvest", "settings:chats:card"]
    if part.id == all.first(where: { own.contains($0.id) })?.id { return Lines.macChatsCanSetOwn }
    return part.id == all.first(where: { !own.contains($0.id) })?.id ? Lines.macSameForEveryChat : nil
  }

  /// What the tabs hold besides settings: the shared notes' rules and what the install set.
  @ViewBuilder private var rest: some View {
    let design = SidebarDesign.current
    ForEach(app.settingsTabs, id: \.view.tab) { tab in
      if let notes = tab.view.sharedNotes, design.page(group: "shared-notes", key: "") == place {
        Section {
          LabeledContent {
            if let link = notes.link { ControlButton(control: .link(link), model: tab.model, source: "shared-notes") }
          } label: {
            Text(verbatim: notes.line).foregroundStyle(.secondary)
          }
        } header: {
          Text(verbatim: notes.title)
        }
      }
      if let install = tab.view.install, design.page(group: "install", key: "") == place {
        FactsSection(title: install.title, facts: install.facts.map { LabeledFact(label: $0.label, value: $0.value, help: $0.hint) })
      }
    }
  }
}

/// A section's heading, with what it is about under it, or behind a help button that also says what each row shown does.
private struct SectionHead: View {
  /// A line over this section and those after it.
  let lead: String?
  let title: String
  let intro: String?
  let rows: [SettingsSections.Row]
  let explaining: ExplainingDesign
  @State private var helping = false

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let lead { Text(verbatim: lead).font(.title3).fontWeight(.regular).padding(.bottom, 14) }
      HStack {
        Text(verbatim: title)
        if explaining == .button {
          Spacer()
          HelpLink { helping = true }
            .controlSize(.small)
            .popover(isPresented: $helping, arrowEdge: .trailing) { SectionHelp(title: title, intro: intro, rows: rows) }
        }
      }
      if explaining == .intros || explaining == .lines, let intro {
        Text(verbatim: intro).font(.callout).fontWeight(.regular).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

/// What a section's help button opens: what it is about, then each of its settings under its name.
struct SectionHelp: View {
  let title: String
  let intro: String?
  let rows: [SettingsSections.Row]

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(verbatim: title).font(.headline)
      if let intro { Text(verbatim: intro) }
      ForEach(rows) { row in
        if let help = SettingTrial.settings[row.id]?.help {
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: row.input.label).fontWeight(.medium)
            Text(verbatim: help).foregroundStyle(.secondary)
          }
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(width: 320, alignment: .leading)
    .padding()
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
