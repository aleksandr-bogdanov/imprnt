import HubKit
import SwiftUI

// Backup (MA24 MA15, page 214): one grouped form. Destination with Change, the actions that failed with Retry, the
// Copies table of each machine's archives with Retry in its rows, what each machine copies as a grid of boxes, and
// the settings, applied as they change (P3). The toolbar has Back Up Now, Restore a File, Show Recovery File and
// Restore a Machine. Reading again starts no backup work; a copy's files and chat history are read only when asked
// (BD65).

/// A sheet Backup shows.
enum BackupSheet: Identifiable {
  case change
  case restoreFile
  /// A press whose answer is shown once: Show Recovery File, or the Retry of a failed setup, which ends with it.
  case shown(Action)
  case restoreMachine

  var id: String {
    switch self {
    case .change: "change"
    case .restoreFile: "restore-file"
    case .shown(let a): "shown:" + a.path + (a.fields.values.flatMap { $0 }.joined())
    case .restoreMachine: "restore-machine"
    }
  }
}

/// A row of the Copies table: one machine's archive at the destination.
struct BackupEntry: Identifiable, Hashable, Sendable {
  let row: BackupArchiveRow

  var id: String { row.id }
  // The values the columns sort by.
  var machine: String { row.machineName }
  var archive: String { row.archive == "chats" ? Lines.macArchiveChats : Lines.macArchiveNotes }
  var lastGood: String { row.lastGood ?? "" }
  var kind: String { row.kind == "full" ? Lines.macKindFull : row.kind == "daily" ? Lines.macKindDaily : "" }
  var kept: Int { row.kept }
  var state: String { row.line ?? "" }
}

struct BackupScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  @State private var sheet: BackupSheet?
  private var kept = KeptTable<BackupEntry>("backup", sorts: [
    ("machine", KeyPathComparator(\BackupEntry.machine)),
    ("archive", KeyPathComparator(\BackupEntry.archive)),
    ("last", KeyPathComparator(\BackupEntry.lastGood, order: .reverse)),
    ("kind", KeyPathComparator(\BackupEntry.kind)),
    ("kept", KeyPathComparator(\BackupEntry.kept)),
    ("state", KeyPathComparator(\BackupEntry.state, order: .reverse)),
  ])

  var body: some View {
    let model = app.page(Place.backup.path!)
    let view: BackupView? = if case .backup(let v)? = model.view { v } else { nil }
    Group {
      if let view { page(view: view, model: model) } else { PageContent(model: model) }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .navigationTitle(Place.backup.title)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let now = view?.destination?.now {
          ToolbarPress(action: Self.named(now, Lines.macBackUpNow), model: model, source: "now")
        }
        Button { sheet = .restoreFile } label: { Text(verbatim: Lines.macRestoreFile) }
          .disabled(view?.restore?.copies.isEmpty ?? true)
        Button { if let a = view?.destination?.recovery { sheet = .shown(a) } } label: { Text(verbatim: Lines.macShowRecovery) }
          .disabled(view?.destination?.recovery == nil || !app.confirmed)
        Button { sheet = .restoreMachine } label: { Text(verbatim: Lines.macRestoreMachine) }
          .disabled(view?.destination?.recovery == nil)
        Button { app.openInBrowser(Place.backup.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .sheet(item: $sheet) { BackupSheetView(sheet: $0, model: model).environment(app) }
  }

  /// A press under the app's own name for it, as the toolbar words it.
  static func named(_ action: Action, _ label: String) -> Action {
    var a = action
    a.label = label
    return a
  }

  private func page(view: BackupView, model: PageModel) -> some View {
    Form {
      destination(view, model: model)
      if !view.failures.isEmpty {
        Section {
          ForEach(view.failures) { f in
            HStack(alignment: .firstTextBaseline) {
              StateMark(state: .bad, line: f.line)
              Spacer()
              if let retry = f.control { retryButton(retry, work: f.work, model: model, source: "failure:" + f.id) }
            }
            SaidLine(model: model, source: "failure:" + f.id)
          }
        }
      }
      if !view.archives.isEmpty {
        Section { copies(view, model: model) } header: { Text(verbatim: Lines.macCopies) }
      }
      if let ticks = view.ticks, !view.grid.isEmpty {
        Section { TickGrid(model: model, form: ticks, machines: view.grid) } header: { Text(verbatim: ticks.title) }
      }
      if let settings = view.settings {
        Section {
          ForEach(settings.inputs) { ApplyRow(model: model, form: settings, input: $0) }
        } header: {
          Text(verbatim: settings.title)
        }
      }
    }
    .formStyle(.grouped)
  }

  @ViewBuilder private func destination(_ view: BackupView, model: PageModel) -> some View {
    Section {
      HStack(alignment: .firstTextBaseline) {
        if let d = view.destination {
          Text(markdown: d.line)
        } else if let none = view.none {
          VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: none.line)
            QuietLine(text: none.about)
          }
        }
        Spacer()
        Button { sheet = .change } label: { Text(verbatim: Lines.macChange) }
          .disabled(!app.confirmed)
      }
      if let d = view.destination {
        ForEach([d.switching, d.bothOff, d.keeps, d.kept].compactMap { $0 }, id: \.self) { QuietLine(text: $0) }
      }
      if let notice = view.base.notice, notice.stays { NoticeLine(notice: notice) }
    } header: {
      Text(verbatim: Lines.macDestination)
    }
  }

  private func copies(_ view: BackupView, model: PageModel) -> some View {
    let rows = view.archives.map(BackupEntry.init).sorted(using: kept.order)
    return Table(of: BackupEntry.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macMachine, value: \.machine) { e in Text(verbatim: e.machine) }
        .width(min: 60, ideal: 110)
        .customizationID("machine")
      TableColumn(Lines.macColArchive, value: \.archive) { e in Text(verbatim: e.archive) }
        .width(min: 50, ideal: 70)
        .customizationID("archive")
      TableColumn(Lines.macColLastGood, value: \.lastGood) { e in
        Text(verbatim: e.lastGood.isEmpty ? "" : app.formats.listed(e.lastGood)).monospacedDigit()
          .help(Formats.date(e.lastGood).map(app.formats.full) ?? "")
      }
      .width(min: 80, ideal: 120)
      .customizationID("last")
      TableColumn(Lines.macColKind, value: \.kind) { e in Text(verbatim: e.kind).foregroundStyle(.secondary) }
        .width(min: 40, ideal: 60)
        .customizationID("kind")
      TableColumn(Lines.macColKept, value: \.kept) { e in Text(verbatim: String(e.kept)).monospacedDigit().foregroundStyle(.secondary) }
        .width(min: 36, ideal: 50)
        .customizationID("kept")
      TableColumn(Lines.macState, value: \.state) { e in
        if e.row.state != .ok { StateMark(state: .bad, line: e.state) }
      }
      .width(min: 80, ideal: 200)
      .customizationID("state")
    } rows: {
      ForEach(rows) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { ids in
      rows.filter { ids.contains($0.id) }.map { [$0.machine, $0.archive, $0.lastGood.isEmpty ? "" : app.formats.listed($0.lastGood), $0.kind, String($0.kept), $0.state] }
    }) { ids in
      if ids.count == 1, let e = rows.first(where: { ids.contains($0.id) }) {
        ForEach(e.row.controls, id: \.id) { MenuPress(action: $0, model: model, source: e.id + "/" + $0.id) }
      }
    }
    .scrollDisabled(true)
    .frame(height: CGFloat(rows.count) * 24 + 30)
  }

  /// Retry: a failed setup's ends with the recovery file, shown once in its sheet; any other's answers here.
  @ViewBuilder private func retryButton(_ action: Action, work: String, model: PageModel, source: String) -> some View {
    if work == "setup" {
      Button { sheet = .shown(action) } label: { Text(verbatim: action.label) }
        .disabled(!app.confirmed)
    } else {
      PressButton(action: action, model: model, source: source)
    }
  }
}

/// What each machine copies: machines by rows, notes, chats and its settings files by columns, each box applied as it
/// is ticked with the whole grid sent, as the page's Save sends it (P3).
struct TickGrid: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let machines: [BackupView.Machine]

  private static let archives = ["notes", "chats", "settings"]
  private var source: String { "form:" + form.id }

  var body: some View {
    let busy = model.pressing.contains { $0 == source || $0.hasPrefix(source + "/") }
    Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 8) {
      GridRow {
        Text(verbatim: "")
        ForEach([Lines.macArchiveNotes, Lines.macArchiveChats, Lines.macColSettingsFiles], id: \.self) {
          Text(verbatim: $0).foregroundStyle(.secondary).gridColumnAlignment(.center)
        }
      }
      ForEach(machines) { m in
        GridRow {
          Text(verbatim: m.name)
          ForEach(Self.archives, id: \.self) { k in
            if let input = form.inputs.first(where: { $0.name == m.machine + ":" + k }) { box(input) } else { Text(verbatim: "") }
          }
        }
      }
    }
    .disabled(busy || !app.confirmed)
    ForEach(form.inputs.filter { model.said[source + "/" + $0.name]?.refused == true }) { input in
      if let notice = model.said[source + "/" + input.name] { NoticeLine(notice: notice) }
    }
  }

  private func box(_ input: Input) -> some View {
    Toggle(isOn: Binding(get: { !model.drafts.value(input, in: form).isEmpty }, set: { on in
      model.drafts.set(input, in: form, to: on ? ["on"] : [])
      guard let action = model.drafts.submit(form, only: input) else { return }
      let at = source + "/" + input.name
      Task {
        await model.press(action, source: at, form: source, input: input.name)
        if let notice = model.said[at], !notice.refused { app.bar.show(notice); model.dismiss(at) }
        else if model.said[at]?.refused == true { model.drafts.discard(input, in: form) }
      }
    })) { Text(verbatim: input.label) }
      .toggleStyle(.checkbox)
      .labelsHidden()
      .help(input.label)
  }
}

/// The sheet in force, drawn from the Backup page it presses on.
private struct BackupSheetView: View {
  let sheet: BackupSheet
  let model: PageModel

  var body: some View {
    switch sheet {
    case .change: DestinationSheet(model: model)
    case .restoreFile: RestoreFileSheet(backup: model)
    case .shown(let a): ShowOnceSheet(action: a)
    case .restoreMachine: RestoreMachineSheet(recovery: { if case .backup(let v)? = model.view { v.destination?.recovery } else { nil } }())
    }
  }
}
