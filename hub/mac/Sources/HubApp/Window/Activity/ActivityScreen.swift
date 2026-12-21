import HubKit
import SwiftUI

// Activity (MA24): one table of what runs now, each answer in progress, worker and council, and folded under it what
// ran earlier, finished workers and councils and Status's history, newest first. Three Board pages make it, each read
// again while it shows: Chats for the answers, Workers, and Status for the history; none of them is opened from here,
// so reading them starts nothing (BD65). Stop is in the row's menu, in the toolbar and on Command-period.
// Most rows are events, which have no chat, time taken or cost, so those columns are shown only on request and What,
// the one every row fills, takes the width left.

/// A row of the table: something that ran or happened, or the fold that holds what ran earlier.
enum ActivityEntry: Identifiable, Hashable, Sendable {
  case row(ActivityRow)
  case earlier(count: Int)

  var id: String {
    switch self {
    case .row(let r): r.id
    case .earlier: "earlier"
    }
  }

  var row: ActivityRow? { if case .row(let r) = self { r } else { nil } }

  // The values the columns sort by.
  var at: String? { row?.at }
  var what: String { row?.what ?? Lines.macEarlier }
  var kind: String { row?.kind.word ?? "" }
  var chat: String { row?.chat ?? "" }
  var machine: String { row?.machine ?? "" }
  var cost: Double? { row?.cost }
}

struct ActivityScreen: View {
  @Environment(AppModel.self) private var app
  @AppStorage("activity.show") private var show = ActivityRow.Show.all.rawValue
  @AppStorage("activity.earlier") private var earlierOpen = false
  /// The part of Status's history shown, from Older; nil for the newest.
  @State private var older: String?
  @State private var selection: Set<String> = []
  private var kept = KeptTable<ActivityEntry>("activity", sorts: [
    ("time", KeyPathComparator(\ActivityEntry.at, comparator: EmptyLast<String>(), order: .reverse)),
    ("what", KeyPathComparator(\ActivityEntry.what)),
    ("kind", KeyPathComparator(\ActivityEntry.kind)),
    ("chat", KeyPathComparator(\ActivityEntry.chat)),
    ("machine", KeyPathComparator(\ActivityEntry.machine)),
    ("cost", KeyPathComparator(\ActivityEntry.cost, comparator: EmptyLast<Double>(), order: .reverse)),
  ])

  var body: some View {
    let workers = app.page(Place.activity.path!)
    let chats = app.page(Place.chats.path!)
    let status = app.page(older ?? Place.status.path!)
    let activity = activity(workers: workers, chats: chats, status: status)
    let selected = (activity.running + activity.earlier).first { selection.count == 1 && selection.contains($0.id) }
    content(activity, workers: workers, chats: chats)
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: workers) }
      .modifier(AskFirst(model: workers))
      .modifier(AskFirst(model: chats))
      .readsAgain(workers)
      .readsAgain(chats)
      .readsAgain(status)
      .hubInspector("activity", tabs: selected?.work?.worker != nil ? ActivityInspector.tabs : []) { tab in
        if let selected { ActivityInspector(row: selected, tab: tab, stop: { stop(selected) }) } else { NoSelection() }
      }
      .navigationTitle(Place.activity.title)
      .navigationSubtitle(activity.running.isEmpty ? "" : Lines.macRunningCount(n: String(activity.running.count)))
      .toolbar { toolbar(selected: selected, status: status) }
      .onChange(of: app.work, initial: true) { follow(activity) }
  }

  @ViewBuilder private func content(_ activity: Activity, workers: PageModel, chats: PageModel) -> some View {
    if workers.view == nil, chats.view == nil {
      PageContent(model: workers)
    } else {
      let filter = ActivityRow.Show(rawValue: show) ?? .all
      let running = activity.running.filter { filter.keeps($0.kind) }.map(ActivityEntry.row).sorted(using: kept.order)
      let earlier = activity.earlier.filter { filter.keeps($0.kind) }.map(ActivityEntry.row).sorted(using: kept.order)
      table(running: running, earlier: earlier, all: activity.running + activity.earlier)
    }
  }

  @ToolbarContentBuilder private func toolbar(selected: ActivityRow?, status: PageModel) -> some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      Picker(selection: $show) {
        ForEach(ActivityRow.Show.allCases, id: \.rawValue) { Text(verbatim: $0.word).tag($0.rawValue) }
      } label: {
        Text(verbatim: Lines.macShowKinds)
      }
      .pickerStyle(.segmented)
      .help(Lines.macShowKinds)
      stopButton(selected)
      olderButtons(status: status)
      Button { app.openInBrowser(Place.activity.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
        .help(Lines.macOpenInBrowser)
    }
  }

  /// Stop for the selected row, on Command-period, whichever row it is.
  private func stopButton(_ selected: ActivityRow?) -> some View {
    let row = selected?.stop == nil ? nil : selected
    return Button { if let row { stop(row) } } label: { Label(row?.stop?.label ?? Lines.chatStop, systemImage: "stop.fill") }
      .keyboardShortcut(".")
      .disabled(row.map { !can($0) } ?? true)
      .help(row?.stop?.label ?? Lines.chatStop)
  }

  private func activity(workers: PageModel, chats: PageModel, status: PageModel) -> Activity {
    let w: WorkersView? = if case .workers(let v)? = workers.view { v } else { nil }
    let c: ChatsView? = if case .chats(let v)? = chats.view { v } else { nil }
    let s: StatusView? = if case .status(let v)? = status.view { v } else { nil }
    return Activity(chats: c, workers: w, history: s?.history?.rows ?? [])
  }

  // MARK: - The table

  private func table(running: [ActivityEntry], earlier: [ActivityEntry], all: [ActivityRow]) -> some View {
    Table(of: ActivityEntry.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macColTime, value: \.at, comparator: EmptyLast<String>()) { e in
        // As Mail lists mail: today the time, earlier the day; the whole time is in the tooltip and the inspector.
        Text(verbatim: e.at.map { app.formats.listed($0) } ?? "")
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .help(e.at.map { app.formats.full($0) } ?? "")
      }
      .width(min: 70, ideal: 80, max: 90)
      .customizationID("time")
      TableColumn(Lines.macColWhat, value: \.what) { WhatCell(entry: $0, busy: busy($0)) }
        .width(min: 200, ideal: 560)
        .customizationID("what")
      TableColumn(Lines.macColKind, value: \.kind) { Text(verbatim: $0.kind).foregroundStyle(.secondary) }
        .width(min: 50, ideal: 60, max: 70)
        .customizationID("kind")
      TableColumn(Lines.chatsColChat, value: \.chat) { Text(verbatim: $0.chat) }
        .width(min: 60, ideal: 80, max: 140)
        .customizationID("chat")
        .defaultVisibility(.hidden)
      TableColumn(Lines.macMachine, value: \.machine) { Text(verbatim: $0.machine) }
        .width(min: 40, ideal: 60, max: 100)
        .customizationID("machine")
        .defaultVisibility(.hidden)
      TableColumn(Lines.macTook) { e in
        // A running row's time grows while it shows.
        TimelineView(.periodic(from: .now, by: 30)) { _ in
          Text(verbatim: e.row?.took(now: app.formats.now).map(Formats.duration) ?? "").monospacedDigit()
        }
      }
      .width(min: 75, ideal: 80, max: 90)
      .customizationID("took")
      .defaultVisibility(.hidden)
      TableColumn(Lines.macColCost, value: \.cost, comparator: EmptyLast<Double>()) { e in
        Text(verbatim: e.cost.map { app.formats.amount($0) } ?? "").monospacedDigit()
      }
      .width(min: 60, ideal: 65, max: 90)
      .customizationID("cost")
      .defaultVisibility(.hidden)
    } rows: {
      if !running.isEmpty {
        Section {
          ForEach(running) { TableRow($0) }
        } header: {
          Heading(title: Lines.macRunning, count: running.count)
        }
      }
      if !earlier.isEmpty {
        DisclosureTableRow(ActivityEntry.earlier(count: earlier.count), isExpanded: $earlierOpen) {
          ForEach(earlier) { TableRow($0) }
        }
      }
    }
    .collectionTable(selection: selection, copy: { copy($0, all) }, primary: { ids in openChat(ids, all) },
                     empty: running.isEmpty && earlier.isEmpty ? .none(Lines.macNothingRan, symbol: Place.activity.symbol) : nil) { ids in
      if ids.count == 1, let row = all.first(where: { ids.contains($0.id) }) { menu(row) }
    }
    .onChange(of: selection) {
      if selection.count == 1, let id = selection.first, id != "earlier" { app.work = id }
    }
  }

  @ViewBuilder private func menu(_ row: ActivityRow) -> some View {
    if row.stop != nil {
      Button { stop(row) } label: { Text(verbatim: row.stop?.label ?? "") }.disabled(!can(row))
    }
    if row.chatId != nil {
      Button { openChat([row.id], [row]) } label: { Text(verbatim: Lines.macOpenChat) }
    }
  }

  /// Older pages back through Status's history; Newest comes back to the latest.
  @ViewBuilder private func olderButtons(status: PageModel) -> some View {
    let history: String? = if case .status(let v)? = status.view { v.history?.older } else { nil }
    if older != nil {
      Button { older = nil } label: { Label(Lines.macNewest, systemImage: "chevron.forward.to.line") }
        .help(Lines.macNewest)
    }
    if let history {
      Button { older = history; earlierOpen = true } label: { Label(Lines.macOlder, systemImage: "chevron.backward") }
        .help(Lines.macOlder)
    }
  }

  // MARK: - Stop, Open Chat, Copy

  /// The model a row's Stop goes through: an answer's is the chat's, on Chats; the rest are Workers'.
  private func owner(_ row: ActivityRow) -> PageModel { app.page(row.kind == .answer ? Place.chats.path! : Place.activity.path!) }

  private func can(_ row: ActivityRow) -> Bool {
    guard let stop = row.stop else { return false }
    return !stop.disabled && app.confirmed && !app.pressing(stop) && !owner(row).pressing.contains(row.id + "/stop")
  }

  /// Stop works without the agent (BD52 BD53 BD59); its line goes to the press bar.
  private func stop(_ row: ActivityRow) {
    guard let action = row.stop else { return }
    let model = owner(row)
    if action.confirm != nil { model.asking = Asking(action: action, source: row.id + "/stop", form: nil, bar: true) }
    else { Task { await model.pressToBar(action, source: row.id + "/stop") } }
  }

  private func busy(_ e: ActivityEntry) -> Bool {
    guard let row = e.row, row.stop != nil else { return false }
    return owner(row).pressing.contains(row.id + "/stop")
  }

  private func openChat(_ ids: Set<String>, _ all: [ActivityRow]) {
    guard let chat = all.first(where: { ids.contains($0.id) })?.chatId else { return }
    app.open("/chats/\(chat)")
  }

  private func copy(_ ids: Set<String>, _ all: [ActivityRow]) -> [[String]] {
    all.filter { ids.contains($0.id) }.map { r in
      [r.at.map { app.formats.time($0) } ?? "", r.what, r.state ?? "", r.kind.word, r.chat, r.machine,
       r.took(now: app.formats.now).map(Formats.duration) ?? "", r.cost.map { app.formats.amount($0) } ?? ""]
    }
  }

  /// A worker opened from elsewhere is selected, its fold opened.
  private func follow(_ activity: Activity) {
    guard let work = app.work, !selection.contains(work) else { return }
    selection = [work]
    if activity.earlier.contains(where: { $0.id == work }) { earlierOpen = true }
  }
}

/// What ran: its task or the warning's title and state, and beside it its state only when it is not the normal one,
/// in orange for a failure (MA13).
private struct WhatCell: View {
  let entry: ActivityEntry
  let busy: Bool

  var body: some View {
    switch entry {
    case .row(let row):
      HStack(spacing: 6) {
        if busy { ProgressView().controlSize(.mini) }
        else if row.running { Image(systemName: "circle.fill").font(.system(size: 7)).foregroundStyle(Color.accentColor) }
        // A long line wraps to a second rather than losing its end (MA24).
        Text(verbatim: row.what).lineLimit(2).truncationMode(.tail).fixedSize(horizontal: false, vertical: true)
        if let state = row.state {
          Text(verbatim: state).lineLimit(1).fixedSize().foregroundStyle(row.bad ? Color.orange : Color.secondary)
        }
      }
      .help(row.help ?? row.what)
    case .earlier(let count):
      HStack {
        Text(verbatim: Lines.macEarlier)
        Text(verbatim: String(count)).monospacedDigit().foregroundStyle(.secondary)
      }
    }
  }
}
