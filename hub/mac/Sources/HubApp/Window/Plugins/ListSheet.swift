import HubKit
import SwiftUI

// A plugin's lists (PG12): one table for each, picked at the top when there are several. A row has its name and a menu
// that applies as it is picked; plus adds a row, minus takes the picked one off, and what is there already is ticked in
// a sheet of its own.

struct ListSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let plugin: String
  let person: Int
  @State var shown: String
  @State private var selection: String?
  @State private var asking: BoardForm?
  @State private var picking = false

  private var table: SettingsTable? {
    guard case .plugins(let v)? = model.view else { return nil }
    return v.plugins.first { $0.id == plugin }?.people.first { $0.id == person }?.settings.table
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let table, let list = table.lists.first(where: { $0.id == shown }) {
        Text(verbatim: table.title).font(.headline)
        if table.lists.count > 1 { tabs(table) }
        if let lead = list.lead { Text(verbatim: lead).foregroundStyle(.secondary) }
        VStack(spacing: 8) {
          rows(list, of: table)
          foot(list)
        }
        ForEach(list.lines, id: \.self) { Text(verbatim: $0).font(.callout).foregroundStyle(.secondary) }
        SaidLine(model: model, source: list.id)
      }
      HStack {
        Spacer()
        Button { dismiss() } label: { Text(verbatim: Lines.macDone) }.keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: 540, height: 560)
    .sheet(item: $asking) { FormSheet(model: model, form: $0).environment(app) }
    .sheet(isPresented: $picking) {
      if let table, let list = table.lists.first(where: { $0.id == shown }), let form = list.pick {
        PickSheet(model: model, form: form, columns: table.columns).environment(app)
      }
    }
  }

  /// Side by side while they fit, else in a menu.
  @ViewBuilder private func tabs(_ table: SettingsTable) -> some View {
    let picker = Picker(selection: $shown) {
      ForEach(table.lists) { Text(verbatim: $0.tab).tag($0.id) }
    } label: {
      Text(verbatim: table.title)
    }
    .labelsHidden()
    if table.lists.count < 4 { picker.pickerStyle(.segmented) } else { picker.pickerStyle(.menu) }
  }

  private func rows(_ list: SettingsList, of table: SettingsTable) -> some View {
    Table(list.rows, selection: $selection) {
      TableColumn(table.columns.first ?? "") { row in
        if let symbol = table.symbol { Label { Text(verbatim: row.name) } icon: { Image(systemName: symbol).foregroundStyle(.secondary) } } else { Text(verbatim: row.name) }
      }
      .width(min: 120, ideal: 190)
      TableColumn(table.columns.last ?? "") { row in value(row, in: list) }
        .width(min: 200, ideal: 290)
    }
    .tableStyle(.bordered(alternatesRowBackgrounds: true))
  }

  @ViewBuilder private func value(_ row: SettingsList.Row, in list: SettingsList) -> some View {
    VStack(alignment: .leading, spacing: 1) {
      if let input = list.form.inputs.first(where: { $0.name == row.input }) {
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
      if let line = row.line { Text(verbatim: line).font(.caption).foregroundStyle(.secondary).lineLimit(1).help(line) }
    }
  }

  private func give(_ row: SettingsList.Row, _ value: String, in list: SettingsList) {
    if let action = list.gives(row, value) { Task { await model.press(action, source: list.id) } } else { asking = list.asks(row, value) }
  }

  private func foot(_ list: SettingsList) -> some View {
    let remove = list.rows.first { $0.id == selection }?.remove
    return HStack(spacing: 0) {
      Button { asking = list.add } label: { Image(systemName: "plus").frame(width: 24, height: 22) }
        .help(list.add.title)
        .accessibilityLabel(Text(verbatim: list.add.title))
      Divider().frame(height: 14)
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
