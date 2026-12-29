import HubKit
import SwiftUI

// AI presets (MA24): the household's presets as a table, the selected one in the inspector, and + to add one in a
// sheet. A preset that cannot run says why beside its name, with its warning sign (MA13). A save that gives a preset another ID
// keeps it selected under the new one, as the Board's answer names it (EN04).

/// A row of the table: a preset, with the values its columns sort by.
extension PresetRow {
  var paysWord: String { pays == "plan" ? Lines.macPaysPlan : Lines.macPaysKey }
  /// Subscriptions, which have no price of their own, before every price.
  var priceIn: Double { price?.input ?? -1 }
  var priceOut: Double { price?.output ?? -1 }
  static func amount(_ n: Double?) -> String { n?.formatted(.number.precision(.fractionLength(2...4)).locale(Locale(identifier: "en_GB"))) ?? "" }
  var chats: Int { usedBy?.chats ?? 0 }
  var isDefault: Int { household?.is == true ? 0 : 1 }
}

struct PresetsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  @State private var adding = false
  private var kept = KeptTable<PresetRow>("presets", sorts: [
    ("name", KeyPathComparator(\PresetRow.name)),
    ("engine", KeyPathComparator(\PresetRow.engineLine)),
    ("pays", KeyPathComparator(\PresetRow.paysWord)),
    ("model", KeyPathComparator(\PresetRow.model)),
    ("effort", KeyPathComparator(\PresetRow.effort)),
    ("priceIn", KeyPathComparator(\PresetRow.priceIn)),
    ("priceOut", KeyPathComparator(\PresetRow.priceOut)),
    ("chats", KeyPathComparator(\PresetRow.chats, order: .reverse)),
    ("default", KeyPathComparator(\PresetRow.isDefault)),
  ])

  var body: some View {
    let model = app.page(Place.presets.path!)
    let view: AgentsView? = if case .agents(let v)? = model.view { v } else { nil }
    let presets = (view?.presets ?? []).sorted(using: kept.order)
    let selected = presets.first { selection.count == 1 && selection.contains($0.id) }
    Group {
      if let view {
        VStack(spacing: 0) {
          if let line = view.noHousehold { Banner(symbol: "exclamationmark.triangle", lines: [line]) }
          table(view: view, presets: presets, model: model)
        }
      } else {
        PageContent(model: model)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .hubInspector("presets") { _ in
      if let selected, let view { PresetInspector(model: model, row: selected, machine: view.machine) } else { NoSelection() }
    }
    .navigationTitle(Place.presets.title)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button { adding = true } label: { Label(Lines.macAddPreset, systemImage: "plus") }
          .help(Lines.macAddPreset)
          .disabled(view?.add == nil || !app.confirmed)
      }
    }
    .sheet(isPresented: $adding) {
      if let add = view?.add { AddPresetSheet(model: model, add: add) { landed in if let landed { selection = [landed] } } }
    }
    // A press that gave the preset a new ID, or added one, names where it landed.
    .onChange(of: view?.landed, initial: true) {
      guard let landed = view?.landed else { return }
      // What the save said goes with it, so it still shows under the form.
      if let was = selection.first, was != landed { model.carry(from: "form:preset:" + was, to: "form:preset:" + landed) }
      selection = [landed]
    }
  }

  private func table(view: AgentsView, presets: [PresetRow], model: PageModel) -> some View {
    Table(of: PresetRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macName, value: \.name) { NameCell(row: $0) }
        .width(min: 140, ideal: 190)
        .customizationID("name")
      TableColumn(Lines.macColEngine, value: \.engineLine) { Text(verbatim: $0.engineLine) }
        .width(min: 95, ideal: 95, max: 120)
        .customizationID("engine")
      TableColumn(Lines.macColPays, value: \.paysWord) { r in Text(verbatim: r.paysWord).foregroundStyle(.secondary).help(r.paysLine) }
        .width(min: 35, ideal: 40, max: 60)
        .customizationID("pays")
      TableColumn(Lines.macColModel, value: \.model) { Text(verbatim: $0.model) }
        .width(min: 80, ideal: 110)
        .customizationID("model")
      TableColumn(Lines.macColEffort, value: \.effort) { r in Text(verbatim: r.efforts(for: r.model)?.first { $0.value == r.effort }?.shown ?? r.effort) }
        .width(min: 50, ideal: 70, max: 110)
        .customizationID("effort")
      TableColumn(Lines.macColPriceIn, value: \.priceIn) { Text(verbatim: PresetRow.amount($0.price?.input)).monospacedDigit() }
        .width(min: 50, ideal: 55, max: 80)
        .customizationID("priceIn")
      TableColumn(Lines.macColPriceOut, value: \.priceOut) { Text(verbatim: PresetRow.amount($0.price?.output)).monospacedDigit() }
        .width(min: 55, ideal: 60, max: 80)
        .customizationID("priceOut")
      TableColumn(Lines.macColChats, value: \.chats) { Text(verbatim: String($0.chats)).monospacedDigit() }
        .width(min: 35, ideal: 40, max: 60)
        .customizationID("chats")
      TableColumn(Lines.macColDefault, value: \.isDefault) { r in
        if r.household?.is == true { Image(systemName: "checkmark").help(r.household?.line ?? "") }
      }
      .width(min: 45, ideal: 50, max: 60)
      .customizationID("default")
    } rows: {
      ForEach(presets) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { ids in presets.filter { ids.contains($0.id) }.map { [$0.name, $0.engineLine, $0.paysWord, $0.model, $0.effort, PresetRow.amount($0.price?.input), PresetRow.amount($0.price?.output), String($0.chats)] } },
                     empty: presets.isEmpty ? .none(view.empty ?? Place.presets.title, symbol: Place.presets.symbol) : nil) { ids in
      if ids.count == 1, let row = presets.first(where: { ids.contains($0.id) }) { menu(row, model: model) }
    }
  }

  /// A preset's presses from its row: Install on each machine its engine is missing on, then Remove. Their lines go to
  /// the press bar (P4).
  @ViewBuilder private func menu(_ row: PresetRow, model: PageModel) -> some View {
    ForEach(row.offers) { o in
      ForEach(o.controls.filter { $0.id == "install" }, id: \.id) { install in
        MenuPress(action: install, model: model, source: row.id + "/" + o.id + "/install")
      }
    }
    if let remove = row.remove?.control { MenuPress(action: remove, model: model, source: row.id + "/remove") }
  }
}

/// A preset's name, and beside it what keeps it from running with its warning sign, all of it in the tooltip.
private struct NameCell: View {
  let row: PresetRow

  var body: some View {
    HStack(spacing: 6) {
      Text(verbatim: row.name).lineLimit(1).truncationMode(.tail)
      if let first = row.problems.first {
        StateMark(state: .bad, line: first).lineLimit(1)
      }
    }
    .help(([row.name] + row.problems).joined(separator: "\n"))
  }
}
