import HubKit
import SwiftUI

// Machines (MA24): one home per machine. The machines as a table, their health joined from Status's machines, the
// join requests above them with Let it join and Refuse, and Update all machines in the toolbar while a newer version
// waits. The selected machine's name, update, working chats and retiring are in the inspector. Status is read again
// here, never opened, so reading it starts no check (BD65).

/// A row of the table: a machine, with its health from Status when Status has read it.
struct MachineEntry: Identifiable, Hashable, Sendable {
  let machine: MachineRow
  let health: MachineHealth?

  var id: String { machine.id }
  // The values the columns sort by.
  var name: String { machine.name }
  var role: String { machine.role == .main ? Lines.macRoleMain : Lines.macRoleAdded }
  var version: String { machine.version ?? "" }
  var reported: String { machine.lastSeen }
}

struct MachinesScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  private var kept = KeptTable<MachineEntry>("machines", sorts: [
    ("machine", KeyPathComparator(\MachineEntry.name)),
    ("role", KeyPathComparator(\MachineEntry.role)),
    ("version", KeyPathComparator(\MachineEntry.version)),
    ("reported", KeyPathComparator(\MachineEntry.reported, order: .reverse)),
  ])

  var body: some View {
    let model = app.page(Place.machines.path!)
    let status = app.page(Place.status.path!)
    let view: MachinesView? = if case .machines(let v)? = model.view { v } else { nil }
    let health: [String: MachineHealth] = if case .status(let s)? = status.view { s.health(app.formats) } else { [:] }
    let machines = (view?.machines ?? []).map { MachineEntry(machine: $0, health: health[$0.id]) }.sorted(using: kept.order)
    let selected = machines.first { selection.count == 1 && selection.contains($0.id) }
    Group {
      if let view {
        VStack(spacing: 0) {
          if !view.joins.isEmpty { Joins(title: view.joinsTitle, joins: view.joins, model: model) }
          table(view: view, machines: machines, model: model)
        }
      } else {
        PageContent(model: model)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .readsAgain(status)
    .hubInspector("machines", tabs: MachineInspector.tabs(main: selected?.machine.role == .main)) { tab in
      if let selected { MachineInspector(model: model, row: selected.machine, health: selected.health, tab: tab) } else { NoSelection() }
    }
    .navigationTitle(Place.machines.title)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let update = view?.update?.control { ToolbarPress(action: update, model: model, source: "update") }
        if let sync = app.statusPresses.first(where: { $0.path != "/check" }) { ToolbarPress(action: sync, model: status, source: "status/" + sync.id) }
        Button { app.openInBrowser(Place.machines.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .onChange(of: app.machine, initial: true) { follow(machines) }
    .onChange(of: machines.map(\.id)) { follow(machines) }
  }

  private func table(view: MachinesView, machines: [MachineEntry], model: PageModel) -> some View {
    Table(of: MachineEntry.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macMachine, value: \.name) { Text(verbatim: $0.name) }
        .width(min: 60, ideal: 80, max: 120)
        .customizationID("machine")
      TableColumn(Lines.macColRole, value: \.role) { e in Text(verbatim: e.role).foregroundStyle(.secondary).help(e.machine.roleLine) }
        .width(min: 40, ideal: 50)
        .customizationID("role")
        .defaultVisibility(.hidden)
      TableColumn(Lines.macState) { e in StateCell(entry: e) }
        .width(min: 50, ideal: 70, max: 90)
        .customizationID("state")
      TableColumn(Lines.macColVersion, value: \.version) { e in
        Text(verbatim: e.version).monospacedDigit().help(e.machine.older ?? e.version)
      }
      .width(min: 95, ideal: 105, max: 120)
      .customizationID("version")
      healthColumn(Lines.macColMemory, "memory", min: 105, ideal: 110, max: 130)
      healthColumn(Lines.macColDisk, "disk", min: 115, ideal: 120, max: 140)
      healthColumn(Lines.macColLoad, "load", ideal: 50, hidden: true)
      healthColumn(Lines.macColTemperature, "temperature", ideal: 60, hidden: true)
      healthColumn(Lines.macColAgents, "chats", ideal: 55, max: 70)
      TableColumn(Lines.macColReported, value: \.reported) { e in
        Text(verbatim: app.formats.time(e.reported)).monospacedDigit().foregroundStyle(.secondary).help(app.formats.full(e.reported))
      }
      .width(min: 50, ideal: 70)
      .customizationID("reported")
      .defaultVisibility(.hidden)
    } rows: {
      ForEach(machines) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { copy($0, machines) },
                     empty: machines.isEmpty ? .none(view.unread ?? Lines.settingsGroupMachines, symbol: Place.machines.symbol) : nil) { ids in
      if ids.count == 1, let e = machines.first(where: { ids.contains($0.id) }) { menu(e.machine, model: model) }
    }
    .onChange(of: selection) {
      if selection.count == 1, let e = machines.first(where: { selection.contains($0.id) }) { app.machine = e.name }
    }
  }

  /// A health value as Status's grid shows it: short, a risk marked with its sign and its words in the tooltip.
  private func healthColumn(_ title: String, _ id: String, min: CGFloat = 40, ideal: CGFloat, max: CGFloat? = nil, hidden: Bool = false) -> some TableColumnContent<MachineEntry, Never> {
    TableColumn(title) { (e: MachineEntry) in HealthCell(cell: e.health?[id]) }
      .width(min: min, ideal: ideal, max: max)
      .customizationID(id)
      .defaultVisibility(hidden ? .hidden : .automatic)
  }

  /// A machine's presses, then Copy. Their lines go to the press bar (P4).
  @ViewBuilder private func menu(_ m: MachineRow, model: PageModel) -> some View {
    let presses = (m.update?.controls ?? []).compactMap(\.action) + (m.retire?.controls ?? []).compactMap(\.action)
    ForEach(presses, id: \.id) { MenuPress(action: $0, model: model, source: m.id + "/" + $0.id) }
  }

  private func copy(_ ids: Set<String>, _ all: [MachineEntry]) -> [[String]] {
    all.filter { ids.contains($0.id) }.map { e in
      let health: [String] = ["memory", "disk", "load", "temperature", "chats"].map { e.health?[$0]?.shown ?? "" }
      return [e.name, e.role, e.health?.state.shown ?? "", e.version] + health + [app.formats.time(e.reported)]
    }
  }

  /// The machine picked elsewhere, by its name or its key, as a machine's name on Status picks it.
  private func follow(_ machines: [MachineEntry]) {
    guard let name = app.machine, let e = machines.first(where: { $0.name == name || $0.machine.machine == name }), !selection.contains(e.id) else { return }
    selection = [e.id]
  }
}

/// The machines asking to join, above the table while any waits, each with Let it join and Refuse.
private struct Joins: View {
  @Environment(AppModel.self) private var app
  let title: String
  let joins: [MachinesView.Join]
  let model: PageModel

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Heading(title: title, count: joins.count).font(.headline)
      ForEach(joins) { j in
        HStack(spacing: 8) {
          Text(verbatim: j.machine).fontWeight(.medium)
          if let at = j.askedAt { Text(verbatim: app.formats.time(at)).monospacedDigit().foregroundStyle(.secondary).help(app.formats.full(at)) }
          Spacer()
          if let form = j.form, let yes = model.drafts.submit(form) { PressButton(action: yes, model: model, source: j.id + "/yes") }
          if let remove = j.remove { PressButton(action: remove, model: model, source: j.id + "/remove") }
        }
        .environment(\.pressesBordered, true)
        .help(j.title)
        SaidLine(model: model, source: j.id + "/yes")
        SaidLine(model: model, source: j.id + "/remove")
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .background(.background.secondary)
    .overlay(alignment: .bottom) { Divider() }
  }
}

/// A machine's state as a value: online, offline or its report late, and an update under way.
private struct StateCell: View {
  let entry: MachineEntry

  var body: some View {
    HStack(spacing: 6) {
      if let h = entry.health { HealthCell(cell: h.state) }
      if let update = entry.machine.update, update.state != "done" { Text(verbatim: update.line).foregroundStyle(.secondary).lineLimit(1).help(update.line) }
    }
  }
}

/// A short value from Status, quiet when not recorded; a real risk in orange with the warning sign, its words in the
/// tooltip, since a column has no room for them (MA13).
struct HealthCell: View {
  let cell: MachineGrid.Cell?

  var body: some View {
    if let cell {
      // A value past its line shows in orange, as a failed run does on Activity; its words are in the tooltip and the
      // inspector, so the column stays as narrow as its numbers.
      Text(verbatim: cell.text.isEmpty ? cell.pill ?? "" : cell.text)
        .monospacedDigit()
        .foregroundStyle(cell.pill != nil ? Color.orange : cell.missing ? Color.secondary : Color.primary)
        .accessibilityLabel(Text(verbatim: [cell.text, cell.pill ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")))
      .help([cell.pill, cell.hint].compactMap { $0 }.joined(separator: "\n"))
    }
  }
}

/// A press from a toolbar: its progress in place, its line in the press bar (P4).
struct ToolbarPress: View {
  @Environment(AppModel.self) private var app
  let action: Action
  let model: PageModel
  let source: String

  var body: some View {
    let busy = model.pressing.contains(source)
    Button {
      if action.confirm != nil { model.asking = Asking(action: action, source: source, form: nil, bar: true) }
      else { Task { await model.pressToBar(action, source: source) } }
    } label: {
      if busy { ProgressView().controlSize(.small) } else { Text(verbatim: action.label) }
    }
    .disabled(busy || action.disabled || !app.confirmed || app.pressing(action))
    .help(action.label)
  }
}

/// A press from a context menu or a menu: its line in the press bar, since the menu is gone once picked (P4).
struct MenuPress: View {
  @Environment(AppModel.self) private var app
  let action: Action
  let model: PageModel
  let source: String

  var body: some View {
    Button {
      if action.confirm != nil { model.asking = Asking(action: action, source: source, form: nil, bar: true) }
      else { Task { await model.pressToBar(action, source: source) } }
    } label: {
      Text(verbatim: action.label)
    }
    .disabled(action.disabled || !app.confirmed || model.pressing.contains(source) || app.pressing(action))
  }
}
