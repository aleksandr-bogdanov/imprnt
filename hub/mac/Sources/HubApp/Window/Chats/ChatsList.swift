import AppKit
import HubKit
import SwiftUI

// The chats as Mail lists mail beside a message (MA24 MA29): a list, not a table, since beside the conversation and
// an open inspector it has room for one column only. A section per person in the household's order, the open chats
// first and the archived ones in a disclosure under them. Each row is the chat's name with its time on the right and,
// when its state is not the normal one, the state's words under the name. The sort is the View menu's Sort By, as in
// Mail and Notes; it applies inside each section and each disclosure, which never move.

/// What the list is sorted by, picked in the View menu: newest message first, the name, or the state, worst first.
enum ChatsSort: String, CaseIterable, Identifiable {
  case last, chat, state
  var id: String { rawValue }

  var title: String {
    switch self {
    case .last: Lines.chatsColLast
    case .chat: Lines.chatsColChat
    case .state: Lines.chatsColState
    }
  }

  /// Ties fall to the newest message, then the name, so the order is the same at every read.
  func sorted(_ rows: [ChatRow]) -> [ChatRow] {
    let newest = EmptyLast<String>(order: .reverse)
    return rows.sorted { a, b in
      switch self {
      case .chat:
        let c = a.name.localizedStandardCompare(b.name)
        if c != .orderedSame { return c == .orderedAscending }
      case .state:
        if Self.rank(a) != Self.rank(b) { return Self.rank(a) < Self.rank(b) }
      case .last:
        break
      }
      let c = newest.compare(a.last?.at, b.last?.at)
      if c != .orderedSame { return c == .orderedAscending }
      return a.name.localizedStandardCompare(b.name) == .orderedAscending
    }
  }

  /// Worst first: needs a person, under way, quiet but not normal, normal.
  private static func rank(_ row: ChatRow) -> Int {
    guard let status = row.status else { return 3 }
    switch status.state {
    case .bad?: return 0
    case .on?: return 1
    default: return 2
    }
  }
}

extension FocusedValues {
  /// The Chats list's sort, for the View menu's Sort By while Chats is shown.
  @Entry var hubChatsSort: Binding<ChatsSort>?
}

struct ChatsList: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow
  let model: PageModel
  let query: String
  let handle: ConversationHandle
  @State private var selection: Set<String> = []
  @AppStorage("chats.sortBy") private var sort: ChatsSort = .last
  /// The people whose archived chats are unfolded, by id.
  @SceneStorage("chats.archived") private var unfolded = ""
  /// The person whose archived chats hold the chat shown, unfolded for it until folded by hand.
  @State private var revealed: Int?

  private var view: ChatsView? { if case .chats(let v)? = model.view { v } else { nil } }

  var body: some View {
    let sections = sections
    List(selection: $selection) {
      ForEach(sections) { section in
        Section {
          ForEach(section.open) { cell($0) }
          if !section.archived.isEmpty {
            DisclosureGroup(isExpanded: fold(section.id)) {
              ForEach(section.archived) { cell($0) }
            } label: {
              Text(verbatim: Lines.chatsArchived)
                .badge(section.archived.count)
            }
          }
        } header: {
          Text(verbatim: section.name)
        }
      }
    }
    .listStyle(.inset)
    .collection(selection: selection, copy: copy, primary: primary, empty: empty(sections)) { ids in
      if ids.count == 1, let row = rows.first(where: { ids.contains($0.id) }) { menu(row) }
    }
    .focusedSceneValue(\.hubChatsSort, $sort)
    .onChange(of: selection) { pick() }
    .onChange(of: app.chat, initial: true) { follow() }
    .onChange(of: rows.contains { $0.chat == app.chat }) { follow() }
  }

  private func cell(_ row: ChatRow) -> some View {
    ChatCell(row: row, busy: busy(row), time: row.last.map { app.formats.listed($0.at) }, full: row.last.map { app.formats.full($0.at) })
      .tag(row.id)
  }

  // MARK: - Rows

  private var rows: [ChatRow] { view?.rows ?? [] }

  private struct PersonSection: Identifiable {
    let id: Int
    let name: String
    var open: [ChatRow]
    var archived: [ChatRow]
  }

  /// The household's people in order, each with their chats as the search leaves them, in the sort picked. A person
  /// with no chat left is left out; a chat of someone the list does not name gets a section of its own.
  private var sections: [PersonSection] {
    let order = (view?.people ?? []).map { ($0.id, $0.name) }
    let extra = rows.filter { r in !order.contains { $0.0 == r.personId } }.map { ($0.personId, $0.person) }
    var seen = Set<Int>()
    let people = (order + extra).filter { seen.insert($0.0).inserted }
    return people.compactMap { id, name in
      let mine = sort.sorted(rows.filter { $0.personId == id && matches($0) })
      let open = mine.filter { !$0.archived }
      let archived = mine.filter(\.archived)
      return open.isEmpty && archived.isEmpty ? nil : PersonSection(id: id, name: name, open: open, archived: archived)
    }
  }

  /// The search looks at everything a row shows, the inspector's facts the person may remember a chat by, and the
  /// person, since every Discord General is named "General".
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

  /// One chat picked shows it beside the list; several change nothing.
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

  /// The chat shown selected in the list, its disclosure opened, whoever picked it: a link, a notification, the list.
  private func follow() {
    guard let chat = app.chat, let row = rows.first(where: { $0.chat == chat }) else { return }
    if !selection.contains(row.id) { selection = [row.id] }
    revealed = row.archived ? row.personId : nil
  }

  // MARK: - Presses and copy

  private func busy(_ row: ChatRow) -> Bool {
    row.controls.contains { model.pressing.contains(row.id + "/" + $0.id) }
  }

  /// One chat's menu: the Board page in the browser, then the presses the row offers (Reopen, Reconnect). Their line
  /// goes to the press bar, since the menu is gone once picked (P4).
  @ViewBuilder private func menu(_ row: ChatRow) -> some View {
    Button { app.openInNewWindow(row.chat) { openWindow(id: ChatWindow.id, value: $0) } } label: { Text(verbatim: Lines.macOpenInNewWindow) }
    Button { app.openInBrowser("/chats/\(row.chat)") } label: { Text(verbatim: Lines.macOpenInBrowser) }
    if !row.controls.isEmpty { Divider() }
    ForEach(row.controls) { control in
      if let action = control.action { MenuPress(action: action, model: model, source: row.id + "/" + action.id) }
    }
  }

  /// The selected chats as tab-separated lines, the person included: every Discord General is named "General".
  private func copy(_ ids: Set<String>) -> [[String]] {
    rows.filter { ids.contains($0.id) }.map { r in
      [r.name, r.person, r.platform, r.status?.line ?? "", r.engine, r.model, r.last.map { app.formats.time($0.at) } ?? ""]
    }
  }
}

/// A chat as Mail shows a message in its list: the chat's app as a symbol, its name, its last message's time on the
/// right; under the name its state, only when not the normal one (MA13). Where it lives and the state's every line are
/// in the tooltips.
private struct ChatCell: View {
  let row: ChatRow
  let busy: Bool
  let time: String?
  let full: String?

  var body: some View {
    Label {
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline) {
          Text(verbatim: row.name).lineLimit(1).help(row.platform)
          Spacer(minLength: 6)
          if let time { Text(verbatim: time).monospacedDigit().foregroundStyle(.secondary).help(full ?? "") }
        }
        if busy {
          ProgressView().controlSize(.mini)
        } else if let status = row.status {
          // Something under way or needing a person beside its symbol; a quiet state, as Paused, in words alone.
          Group {
            if status.state == .bad || status.state == .on { StateMark(state: status.state, line: status.line) }
            else { Text(verbatim: status.line).foregroundStyle(.secondary) }
          }
          .font(.subheadline)
          .lineLimit(1)
          .help(([status.line] + status.lines).joined(separator: "\n"))
        }
      }
    } icon: {
      Image(systemName: row.channel == "telegram" ? "paperplane" : "number").foregroundStyle(.secondary)
    }
  }
}
