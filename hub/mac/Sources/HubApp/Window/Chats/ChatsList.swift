import AppKit
import HubKit
import SwiftUI

// The chats as one sortable table beside the conversation (MA24 MA29): a section per person in the household's order,
// the open chats first and the archived ones folded under them. A chat's state shows only when it is not the normal
// one. The sort applies inside each section and each fold; sections and folds never move.

/// A row of the table: a chat, or the fold that holds a person's archived chats.
enum ChatEntry: Identifiable, Hashable, Sendable {
  case chat(ChatRow)
  case archived(person: Int, count: Int)

  var id: String {
    switch self {
    case .chat(let row): row.id
    case .archived(let person, _): "archived:\(person)"
    }
  }

  var row: ChatRow? { if case .chat(let r) = self { r } else { nil } }

  // The values the columns sort by.
  var name: String { row?.name ?? Lines.chatsArchived }
  /// Worst first: needs a person, under way, quiet but not normal, normal.
  var rank: Int {
    guard let status = row?.status else { return 3 }
    switch status.state {
    case .bad?: return 0
    case .on?: return 1
    default: return 2
    }
  }
  var last: String? { row?.last?.at }
  var engine: String { row?.engine ?? "" }
  var model: String { row?.model ?? "" }
  var cost: Double? { row?.cost?.amount }
  var machine: String { row?.machine ?? "" }
  var place: String { row?.platform ?? "" }
}

struct ChatsList: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow
  let model: PageModel
  let query: String
  let handle: ConversationHandle
  /// The list's width, which its Chat, State and Last message columns share.
  let width: CGFloat
  @State private var selection: Set<String> = []
  /// The people whose archived chats are unfolded, by id.
  @SceneStorage("chats.archived") private var unfolded = ""
  /// The person whose fold holds the chat shown, opened for it until it is folded by hand.
  @State private var revealed: Int?
  private var kept = KeptTable<ChatEntry>("chats", sorts: [
    ("last", KeyPathComparator(\ChatEntry.last, comparator: EmptyLast<String>(), order: .reverse)),
    ("chat", KeyPathComparator(\ChatEntry.name)),
    ("state", KeyPathComparator(\ChatEntry.rank)),
    ("engine", KeyPathComparator(\ChatEntry.engine)),
    ("model", KeyPathComparator(\ChatEntry.model)),
    ("cost", KeyPathComparator(\ChatEntry.cost, comparator: EmptyLast<Double>(), order: .reverse)),
    ("machine", KeyPathComparator(\ChatEntry.machine)),
    ("where", KeyPathComparator(\ChatEntry.place)),
  ])

  init(model: PageModel, query: String, handle: ConversationHandle, width: CGFloat) {
    self.model = model
    self.query = query
    self.handle = handle
    self.width = width
  }

  private var view: ChatsView? { if case .chats(let v)? = model.view { v } else { nil } }

  var body: some View {
    let sections = sections
    let needs = Self.widths(rows, app.formats)
    let widths = ChatsSplit.columns(list: width, state: needs.state, last: needs.last, times: needs.times)
    Table(of: ChatEntry.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.chatsColChat, value: \.name) { NameCell(entry: $0) }
        .width(widths.name)
        .customizationID("chat")
      TableColumn(Lines.chatsColState, value: \.rank) { StateCell(entry: $0, busy: busy($0), words: widths.state > ChatsSplit.mark) }
        .width(widths.state)
        .customizationID("state")
      TableColumn(Lines.chatsColLast, value: \.last, comparator: EmptyLast<String>()) { e in
        Text(verbatim: e.last.map { app.formats.listed($0) } ?? "")
          .monospacedDigit()
          .foregroundStyle(.secondary)
          .help(e.last.map { app.formats.full($0) } ?? "")
      }
      .width(widths.last)
      .customizationID("last")
      TableColumn(Lines.macColEngine, value: \.engine) { Text(verbatim: $0.engine) }
        .width(min: 60, ideal: 90)
        .customizationID("engine")
        .defaultVisibility(.hidden)
      TableColumn(Lines.macColModel, value: \.model) { e in
        Text(verbatim: e.model).truncationMode(.middle).help(e.row.map(modelHelp) ?? "")
      }
      .width(min: 60, ideal: 140)
      .customizationID("model")
      .defaultVisibility(.hidden)
      TableColumn(Lines.macColCost, value: \.cost, comparator: EmptyLast<Double>()) { e in
        Text(verbatim: e.cost.map { app.formats.amount($0) } ?? "")
          .monospacedDigit()
          .help(e.row?.cost?.plan == true ? Lines.macCostAtApi : "")
      }
      .width(min: 50, ideal: 70)
      .customizationID("cost")
      .defaultVisibility(.hidden)
      TableColumn(Lines.macMachine, value: \.machine) { Text(verbatim: $0.machine) }
        .width(min: 40, ideal: 60)
        .customizationID("machine")
        .defaultVisibility(.hidden)
      TableColumn(Lines.macColWhere, value: \.place) { Text(verbatim: $0.place) }
        .width(min: 60, ideal: 110)
        .customizationID("where")
        .defaultVisibility(.hidden)
    } rows: {
      ForEach(sections) { section in
        Section {
          ForEach(section.open) { TableRow($0) }
          if !section.archived.isEmpty {
            DisclosureTableRow(ChatEntry.archived(person: section.id, count: section.archived.count), isExpanded: fold(section.id)) {
              ForEach(section.archived) { TableRow($0) }
            }
          }
        } header: {
          HStack {
            Text(verbatim: section.name)
            Spacer()
            Text(verbatim: String(section.open.count)).monospacedDigit().foregroundStyle(.secondary)
          }
        }
      }
    }
    .collectionTable(selection: selection, copy: copy, primary: primary, empty: empty(sections)) { ids in
      if ids.count == 1, let row = rows.first(where: { ids.contains($0.id) }) { menu(row) }
    }
    .onChange(of: selection) { pick() }
    .onChange(of: app.chat, initial: true) { follow() }
    .onChange(of: rows.contains { $0.chat == app.chat }) { follow() }
  }

  // MARK: - Widths

  /// Room for a chat name of about twenty letters with its symbol.
  static let nameWidth: CGFloat = 150

  /// What the State and Last message columns need for the words they hold, their times alone, and the list's width
  /// that shows them whole beside a typical name, until the person drags it (MA24).
  static func widths(_ rows: [ChatRow], _ formats: Formats) -> (state: CGFloat, last: CGFloat, times: CGFloat, list: CGFloat) {
    let measure = { (words: [String], font: NSFont) in words.map { ceil(($0 as NSString).size(withAttributes: [.font: font]).width) }.max() ?? 0 }
    let body = NSFont.systemFont(ofSize: NSFont.systemFontSize)
    let header = NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .medium)
    // A state's dot and its gap before the words, at most what Channel deleted takes: a longer one, as Held until with
    // its time, is cut and whole in its tooltip. The sort mark beside the header of the column sorted by.
    let words = min(measure(rows.compactMap { $0.status?.line }, body), 100)
    let state = max(measure([Lines.chatsColState], header), words + 12)
    let times = measure(rows.compactMap { $0.last.map { formats.listed($0.at) } }, .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)) + 8
    let last = max(measure([Lines.chatsColLast], header) + 14, times)
    return (state, last, times, nameWidth + state + last + ChatsSplit.tableEdges)
  }

  // MARK: - Rows

  private var rows: [ChatRow] { view?.rows ?? [] }

  private struct PersonSection: Identifiable {
    let id: Int
    let name: String
    var open: [ChatEntry]
    var archived: [ChatEntry]
  }

  /// The household's people in order, each with their chats as the search leaves them, sorted by the column picked. A
  /// person with no chat left is left out; a chat of someone the list does not name gets a section of its own.
  private var sections: [PersonSection] {
    let order = (view?.people ?? []).map { ($0.id, $0.name) }
    let extra = rows.filter { r in !order.contains { $0.0 == r.personId } }.map { ($0.personId, $0.person) }
    var seen = Set<Int>()
    let people = (order + extra).filter { seen.insert($0.0).inserted }
    let sort = kept.order + [KeyPathComparator(\ChatEntry.name)]
    return people.compactMap { id, name in
      let mine = rows.filter { $0.personId == id && matches($0) }.map(ChatEntry.chat)
      let open = mine.filter { $0.row?.archived == false }.sorted(using: sort)
      let archived = mine.filter { $0.row?.archived == true }.sorted(using: sort)
      return open.isEmpty && archived.isEmpty ? nil : PersonSection(id: id, name: name, open: open, archived: archived)
    }
  }

  /// The search looks at everything a row shows or hides in a column, and the person, since every Discord General is
  /// named "General".
  private func matches(_ r: ChatRow) -> Bool {
    let q = query.trimmingCharacters(in: .whitespaces)
    if q.isEmpty { return true }
    return [r.name, r.person, r.platform, r.status?.line ?? "", r.engine, r.model, r.machine].contains { $0.localizedCaseInsensitiveContains(q) }
  }

  private func empty(_ sections: [PersonSection]) -> TableEmpty? {
    guard sections.isEmpty else { return nil }
    if !query.trimmingCharacters(in: .whitespaces).isEmpty { return .search(query) }
    return .none(view?.unread ?? view?.empty ?? Lines.noChats, symbol: Place.chats.symbol)
  }

  /// A person's archived chats: unfolded as left, and always while a search looks through them.
  private func fold(_ person: Int) -> Binding<Bool> {
    Binding(get: { !query.isEmpty || folds.contains(person) || revealed == person }, set: { open in
      if !open, revealed == person { revealed = nil }
      var f = folds
      if open { f.insert(person) } else { f.remove(person) }
      unfolded = f.sorted().map(String.init).joined(separator: ",")
    })
  }

  private var folds: Set<Int> { Set(unfolded.split(separator: ",").compactMap { Int($0) }) }

  // MARK: - Selection

  /// One chat picked shows it beside the list; the Archived row and several chats change nothing.
  /// Return moves to the conversation; a double-click opens the chat in a window of its own (MA24).
  private func primary(_ ids: Set<String>) {
    if NSApp.currentEvent?.type == .keyDown { handle.focus(); return }
    guard ids.count == 1, let row = rows.first(where: { ids.contains($0.id) }) else { return }
    app.openInNewWindow(row.chat) { openWindow(id: ChatWindow.id, value: $0) }
  }

  private func pick() {
    guard selection.count == 1, let row = rows.first(where: { selection.contains($0.id) }), row.chat != app.chat else { return }
    app.page("/chats/\(row.chat)").opened = true
    app.chat = row.chat
  }

  /// The chat shown selected in the list, its fold opened, whoever picked it: a link, a notification, the list.
  private func follow() {
    guard let chat = app.chat, let row = rows.first(where: { $0.chat == chat }) else { return }
    if !selection.contains(row.id) { selection = [row.id] }
    revealed = row.archived ? row.personId : nil
  }

  // MARK: - Presses and copy

  private func busy(_ e: ChatEntry) -> Bool {
    guard let row = e.row else { return false }
    return row.controls.contains { model.pressing.contains(row.id + "/" + $0.id) }
  }

  /// One chat's menu: the Board page in the browser, then the presses the row offers (Reopen, Reconnect). Their line
  /// goes to the press bar, since the menu is gone once picked (P4).
  @ViewBuilder private func menu(_ row: ChatRow) -> some View {
    Button { app.openInNewWindow(row.chat) { openWindow(id: ChatWindow.id, value: $0) } } label: { Text(verbatim: Lines.macOpenInNewWindow) }
    Button { app.openInBrowser("/chats/\(row.chat)") } label: { Text(verbatim: Lines.macOpenInBrowser) }
    if !row.controls.isEmpty { Divider() }
    ForEach(row.controls) { control in
      if let action = control.action {
        let source = row.id + "/" + action.id
        Button {
          if action.confirm != nil { model.asking = Asking(action: action, source: source, form: nil, bar: true) }
          else { Task { await model.pressToBar(action, source: source) } }
        } label: {
          Text(verbatim: action.label)
        }
        .disabled(action.disabled || !app.confirmed || model.pressing.contains(source) || app.pressing(action))
      }
    }
  }

  /// The selected chats as tab-separated lines, the person included: every Discord General is named "General".
  private func copy(_ ids: Set<String>) -> [[String]] {
    rows.filter { ids.contains($0.id) }.map { r in
      [r.name, r.person, r.platform, r.status?.line ?? "", r.engine, r.model, r.last.map { app.formats.time($0.at) } ?? ""]
    }
  }

  private func modelHelp(_ row: ChatRow) -> String {
    [row.preset, row.effort].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

/// The chat's app as a symbol, then its name; where it lives in the tooltip.
private struct NameCell: View {
  let entry: ChatEntry

  var body: some View {
    switch entry {
    case .chat(let row):
      Label {
        Text(verbatim: row.name)
      } icon: {
        Image(systemName: row.channel == "telegram" ? "paperplane" : "number").foregroundStyle(.secondary)
      }
      .help(row.platform)
    case .archived(_, let count):
      HStack {
        Text(verbatim: Lines.chatsArchived)
        Text(verbatim: String(count)).monospacedDigit().foregroundStyle(.secondary)
      }
    }
  }
}

/// A state only when it is not the normal one: a dot for something under way (the accent) or for something that needs
/// a person (orange), the words beside it while the column has room for them; a quiet state in grey with no dot (MA13).
/// The words are always in the tooltip.
private struct StateCell: View {
  let entry: ChatEntry
  let busy: Bool
  let words: Bool

  var body: some View {
    if let status = entry.row?.status {
      HStack(spacing: 5) {
        if busy {
          ProgressView().controlSize(.mini)
        } else if status.state == .bad || status.state == .on {
          Image(systemName: "circle.fill")
            .font(.system(size: 7))
            .foregroundStyle(status.state == .bad ? Color.orange : Color.accentColor)
        }
        if words { Text(verbatim: status.line).foregroundStyle(status.state == .idle ? .secondary : .primary) }
      }
      .help(([status.line] + status.lines).joined(separator: "\n"))
    } else if busy {
      ProgressView().controlSize(.mini)
    }
  }
}
