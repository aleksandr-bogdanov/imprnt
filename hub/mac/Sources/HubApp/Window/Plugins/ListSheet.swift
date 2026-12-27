import HubKit
import SwiftUI

// A plugin's lists (PG12): one table for each, picked at the top when there are several. A row has its name and a menu
// that applies as it is picked, and may have a text, which opens whole in a popover and is saved as that closes. Plus
// adds a row, minus takes the picked one off, and what is there already is ticked in a sheet of its own. A list may be 1
// long text instead, saved as it is left, with a way back to its default. A text that could not be saved stays as it was
// typed, with why under the list.

struct ListSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let plugin: String
  let person: Int
  @State var shown: String
  @State private var selection: String?
  @State private var adding: BoardForm?
  @State private var picking = false
  /// What was last sent of each text, so one the Board refused is not sent again by itself.
  @State private var sent: [String: [String]] = [:]

  private var table: SettingsTable? {
    guard case .plugins(let v)? = model.view else { return nil }
    return v.plugins.first { $0.id == plugin }?.people.first { $0.id == person }?.settings.tables.first { $0.lists.contains { $0.id == shown } }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let table, let list = table.lists.first(where: { $0.id == shown }) {
        Text(verbatim: table.title).font(.headline)
        if table.lists.count > 1 { tabs(table) }
        if let lead = list.lead { Text(verbatim: lead).foregroundStyle(.secondary) }
        if let input = list.input(list.text), let form = list.form {
          LongText(model: model, form: form, input: input) { save(input, in: list) }.id(list.id)
        } else {
          VStack(spacing: 8) {
            rows(list, of: table).id(list.id)
            foot(list)
          }
        }
        VStack(alignment: .leading, spacing: 3) {
          ForEach(list.lines, id: \.self) { Text(verbatim: $0).font(.callout).foregroundStyle(.secondary) }
        }
        said(list)
      }
      HStack {
        Spacer()
        Button { done() } label: { Text(verbatim: Lines.macDone) }.keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: 780, height: 600)
    .sheet(item: $adding) { FormSheet(model: model, form: $0).environment(app) }
    .sheet(isPresented: $picking) {
      if let table, let list = table.lists.first(where: { $0.id == shown }), let form = list.pick {
        PickSheet(model: model, form: form, columns: list.columns).environment(app)
      }
    }
  }

  // MARK: - Saving a text

  /// The texts of a list that differ from what the Board has.
  private func unsaved(_ list: SettingsList) -> [Input] {
    guard let form = list.form else { return [] }
    return form.inputs.filter { model.drafts.changed($0, in: form) }
  }

  /// Saves a text as it is left; one that was sent before goes again only with `again`. A list whose text was not taken
  /// is shown, with why.
  private func save(_ input: Input, in list: SettingsList, again: Bool = false) {
    guard let form = list.form, model.drafts.changed(input, in: form) else { return }
    let typed = model.drafts.value(input, in: form)
    guard again || sent[input.name] != typed else { return }
    sent[input.name] = typed
    model.apply([input], in: form, source: list.id, key: "form:" + form.id) {
      if model.drafts.changed(input, in: form) { shown = list.id } else { sent[input.name] = nil }
    }
  }

  /// Closes once every text is saved. Why one was not is said first, and after that it holds up nothing.
  private func done() {
    let lists = (table?.lists ?? []).filter { [nil, .done].contains(model.said[$0.id]?.code) }.map(\.id)
    for list in table?.lists ?? [] where lists.contains(list.id) { for input in unsaved(list) { save(input, in: list) } }
    Task {
      await model.settled()
      if !(table?.lists ?? []).contains(where: { lists.contains($0.id) && !unsaved($0).isEmpty }) { dismiss() }
    }
  }

  /// Why the last press did not take, with a way to save a text over somebody else's newer one.
  @ViewBuilder private func said(_ list: SettingsList) -> some View {
    if model.said[list.id]?.code == .stale, let form = list.form, let input = unsaved(list).first {
      Stale(now: input.value.first ?? "") { save(input, in: list, again: true) }
    } else {
      SaidLine(model: model, source: list.id)
    }
  }

  // MARK: - The list

  /// Side by side while they fit, else in a menu.
  @ViewBuilder private func tabs(_ table: SettingsTable) -> some View {
    let picker = Picker(selection: $shown) {
      ForEach(table.lists) { Text(verbatim: $0.tab).tag($0.id) }
    } label: {
      Text(verbatim: table.title)
    }
    .labelsHidden()
    if table.lists.count < 6 { picker.pickerStyle(.segmented) } else { picker.pickerStyle(.menu) }
  }

  private func rows(_ list: SettingsList, of table: SettingsTable) -> some View {
    Table(list.rows, selection: $selection) {
      if list.columns.count > 1 {
        TableColumn(list.columns[0]) { row in
          if let symbol = table.symbol { Label { Text(verbatim: row.name) } icon: { Image(systemName: symbol).foregroundStyle(.secondary) } } else { Text(verbatim: row.name).truncationMode(.middle) }
        }
        .width(min: 120, ideal: list.columns.count > 2 ? 150 : 235, max: list.columns.count > 2 ? 170 : 300)
        TableColumn(list.columns[1]) { row in value(row, in: list) }
          .width(min: 200, ideal: list.columns.count > 2 ? 205 : 450, max: list.columns.count > 2 ? 240 : .infinity)
      }
      if list.columns.count != 2 {
        TableColumn(list.columns.last ?? "") { row in
          if let input = list.input(row.text), let form = list.form {
            RowText(model: model, form: form, input: input, title: row.name) { selection = row.id } save: { save(input, in: list) }
          }
        }
        .width(min: 200, ideal: 330)
      }
    }
    .tableStyle(.bordered(alternatesRowBackgrounds: !list.rows.isEmpty))
    .overlay {
      if list.rows.isEmpty, let empty = list.empty {
        ContentUnavailableView { Label(empty.title, systemImage: empty.symbol ?? "tray") } description: { Text(verbatim: empty.line) }
      }
    }
  }

  @ViewBuilder private func value(_ row: SettingsList.Row, in list: SettingsList) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      if let input = list.input(row.input) {
        let now = input.value.first ?? "", label = Text(verbatim: input.choices.first { $0.value == now }?.shown ?? now)
        Picker(selection: Binding(get: { now }, set: { give(row, $0, in: list) })) {
          GroupedChoices(choices: input.choices)
        } label: {
          Text(verbatim: row.name)
        } currentValueLabel: {
          if now.isEmpty { label.foregroundStyle(.secondary) } else { label }
        }
        .labelsHidden()
        .buttonStyle(.borderless)
        .fixedSize()
        .disabled(!app.confirmed || model.pressing.contains(list.id))
      } else if let words = row.words {
        Text(verbatim: words).padding(.leading, 2)
      }
      if let line = row.line { Text(verbatim: line).font(.caption).foregroundStyle(.secondary).lineLimit(1).padding(.leading, 2).help(line) }
    }
  }

  private func give(_ row: SettingsList.Row, _ value: String, in list: SettingsList) {
    if let action = list.gives(row, value) { Task { await model.press(action, source: list.id) } }
  }

  private func foot(_ list: SettingsList) -> some View {
    let remove = list.rows.first { $0.id == selection }?.remove
    return HStack(spacing: 0) {
      if let add = list.add {
        Button { adding = add } label: { Image(systemName: "plus").frame(width: 24, height: 22) }
          .help(add.title)
          .accessibilityLabel(Text(verbatim: add.title))
        Divider().frame(height: 14)
      }
      Button {
        if let remove { Task { await model.press(remove, source: list.id) } }
      } label: {
        Image(systemName: "minus").frame(width: 24, height: 22)
      }
      .disabled(remove == nil || !app.confirmed || model.pressing.contains(list.id))
      .help(remove?.label ?? "")
      .accessibilityLabel(Text(verbatim: remove?.label ?? Lines.macRemoveRow))
      Spacer()
      if let pick = list.pick { Button { picking = true } label: { Text(verbatim: pick.title) }.buttonStyle(.bordered) }
    }
    .buttonStyle(.borderless)
  }
}

/// A row's text, 2 lines of it: a click opens it whole in a popover, which saves as it closes, but not on Escape.
private struct RowText: View {
  let model: PageModel
  let form: BoardForm
  let input: Input
  let title: String
  let picked: () -> Void
  let save: () -> Void
  @State private var open = false
  /// What the text was as the popover opened, which Escape puts back.
  @State private var before: [String] = []
  @State private var kept = true

  var body: some View {
    let text = model.drafts.value(input, in: form).first ?? ""
    Button { before = [text]; kept = true; picked(); open = true } label: {
      Text(verbatim: text.isEmpty ? input.placeholder ?? "" : text).foregroundStyle(text.isEmpty ? .tertiary : .primary).lineLimit(2).multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.vertical, 2)
    .accessibilityLabel(Text(verbatim: input.label))
    .accessibilityValue(Text(verbatim: text))
    .popover(isPresented: $open, arrowEdge: .bottom) {
      RowTextEditor(title: title.isEmpty ? input.label : title, label: input.label, text: Binding(get: { model.drafts.value(input, in: form).first ?? "" }, set: { model.drafts.set(input, in: form, to: [$0]) })) { keep in
        kept = keep; open = false
      }
    }
    .onChange(of: open) { _, now in
      if now { return }
      if kept { save() } else if before == input.value { model.drafts.discard(input, in: form) } else { model.drafts.set(input, in: form, to: before) }
    }
  }
}

/// The whole of a row's text, wrapped, and scrolled when it is longer than the box. Return and Escape close it.
struct RowTextEditor: View {
  let title: String
  let label: String
  @Binding var text: String
  /// Whether what was typed is kept.
  let close: (Bool) -> Void
  @FocusState private var focused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: title).font(.headline)
      TextEditor(text: $text)
        .font(.body)
        .focused($focused)
        .onKeyPress(.return) { close(true); return .handled }
        .onKeyPress(.escape) { close(false); return .handled }
        .scrollContentBackground(.hidden)
        .padding(6)
        .background(Color(nsColor: .textBackgroundColor))
        .overlay { Rectangle().stroke(Color(nsColor: .separatorColor)) }
        .frame(height: 130)
        .accessibilityLabel(Text(verbatim: label))
    }
    .padding(14)
    .frame(width: 380)
    .onAppear { focused = true }
  }
}

/// A list that is 1 long text: saved as it is left, with what it is now and the way back to its default.
private struct LongText: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input
  let save: () -> Void
  @FocusState private var focused: Bool
  @State private var asking = false

  var body: some View {
    let text = Binding(get: { model.drafts.value(input, in: form).first ?? "" }, set: { model.drafts.set(input, in: form, to: [$0]) })
    VStack(alignment: .leading, spacing: 10) {
      TextEditor(text: text)
        .font(.body)
        .lineSpacing(2)
        .focused($focused)
        .scrollContentBackground(.hidden)
        .padding(.horizontal, 5)
        .padding(.vertical, 8)
        .background(Color(nsColor: .textBackgroundColor))
        .overlay { Rectangle().stroke(Color(nsColor: .separatorColor)) }
        .accessibilityLabel(Text(verbatim: input.label))
      HStack {
        if let standard = input.defaultValue, text.wrappedValue != standard {
          Text(verbatim: Lines.macChanged).foregroundStyle(.secondary)
          Button { asking = true } label: { Text(verbatim: Lines.macResetToDefault) }
            .disabled(!app.confirmed)
            .confirmationDialog(Text(verbatim: Lines.macResetAsk), isPresented: $asking) {
              Button { text.wrappedValue = standard; save() } label: { Text(verbatim: Lines.macResetToDefault) }
            }
        } else {
          Text(verbatim: Lines.macColDefault).foregroundStyle(.secondary)
        }
        if model.pressing.contains(form.id) { ProgressView().controlSize(.small) }
      }
      .frame(height: 22)
    }
    .onChange(of: focused) { was, now in if was, !now { save() } }
    // Another tab picked while it is typed in.
    .onDisappear(perform: save)
  }
}

/// What is there already, ticked to be put on the list, and beside each ticked one what comes with it.
private struct PickSheet: View {
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let form: BoardForm
  let columns: [String]
  @State private var ticked: Set<String>

  private var input: Input? { form.inputs.first }
  private var choices: [Choice] { input?.choices ?? [] }

  init(model: PageModel, form: BoardForm, columns: [String]) {
    self.model = model; self.form = form; self.columns = columns
    _ticked = State(initialValue: Set(form.inputs.first?.value ?? []))
  }

  var body: some View {
    let source = "form:" + form.id
    VStack(alignment: .leading, spacing: 12) {
      if let about = form.about { Text(verbatim: about).font(.headline) }
      Table(choices.map(Row.init)) {
        TableColumn(columns.first ?? "") { row in
          Toggle(isOn: Binding(get: { ticked.contains(row.id) }, set: { if $0 { ticked.insert(row.id) } else { ticked.remove(row.id) } })) { Text(verbatim: row.choice.shown) }
            .toggleStyle(.checkbox)
        }
        .width(min: 120, ideal: 190)
        TableColumn(columns.last ?? "") { row in Text(verbatim: ticked.contains(row.id) ? row.choice.line ?? "" : "") }
          .width(min: 160, ideal: 210)
      }
      .tableStyle(.bordered(alternatesRowBackgrounds: true))
      SaidLine(model: model, source: source)
      HStack {
        Button { ticked = Set(choices.map(\.value)) } label: { Text(verbatim: Lines.macSelectAll) }
        Spacer()
        Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }.keyboardShortcut(.cancelAction)
        if let submit = form.submit, let input {
          PressButton(action: submit.with(input.name, choices.map(\.value).filter(ticked.contains)), model: model, source: source)
            .keyboardShortcut(.defaultAction)
            .disabled(ticked.isEmpty)
        }
      }
    }
    .padding(20)
    .frame(width: 480, height: 400)
    .onChange(of: model.said[source]) { _, notice in if notice?.code == .done { dismiss() } }
  }

  private struct Row: Identifiable {
    let choice: Choice
    var id: String { choice.value }
  }
}
