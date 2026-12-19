import HubKit
import SwiftUI

// Chats, drawn natively (MA24): the messages held for a plan, the chats whose channel is gone, each group of chats
// with its state, where it runs and its last message, and the archived ones. A chat opens in the window.

struct ChatsPage: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatsView
  @SceneStorage("chats.archived") private var archivedOpen = false
  @State private var query = ""

  var body: some View {
    List {
      if !view.held.isEmpty || !view.gone.isEmpty {
        Section {
          // A gone channel's item has its chat's id, as its chat's row does: each list keeps an identity of its own.
          ForEach(view.gone, id: \.goneKey) { ItemRow(model: model, item: $0, symbol: "link.badge.plus") }
          ForEach(view.held, id: \.heldKey) { ItemRow(model: model, item: $0, symbol: "tray.full") }
        }
      }
      if let columns = view.columns, !rowsShown.isEmpty {
        ChatColumns(columns: columns)
      }
      ForEach(view.groups) { group in
        let rows = filtered(group.rows)
        if !rows.isEmpty {
          Section {
            ForEach(rows) { ChatLine(model: model, row: $0) }
          } header: {
            Heading(title: group.title, count: rows.count)
          }
        }
      }
      if let archived = view.archived, !archived.rows.isEmpty {
        Section {
          if archivedOpen || !query.isEmpty {
            ForEach(filtered(archived.rows)) { ChatLine(model: model, row: $0) }
          }
        } header: {
          Button { withAnimation { archivedOpen.toggle() } } label: {
            HStack(spacing: 4) {
              Image(systemName: "chevron.right").rotationEffect(.degrees(archivedOpen ? 90 : 0)).imageScale(.small)
              Heading(title: archived.title, count: archived.rows.count)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      if view.groups.allSatisfy(\.rows.isEmpty) {
        QuietLine(text: view.empty ?? view.unread)
      }
    }
    .listStyle(.inset)
    .searchable(text: $query, placement: .toolbar)
  }

  private var rowsShown: [ChatRow] { view.groups.flatMap(\.rows) }

  private func filtered(_ rows: [ChatRow]) -> [ChatRow] {
    let q = query.trimmingCharacters(in: .whitespaces)
    if q.isEmpty { return rows }
    return rows.filter { [$0.name, $0.person, $0.platform, $0.runsOn, $0.state.line].contains { $0.localizedCaseInsensitiveContains(q) } }
  }

}

/// The table's column widths, shared by its heading and its rows.
enum ChatWidths {
  static let state: CGFloat = 210
  static let runsOn: CGFloat = 150
  static let last: CGFloat = 170
  static let spacing: CGFloat = 12
}

private extension Item {
  var goneKey: String { "gone/" + id }
  var heldKey: String { "held/" + id }
}

/// A chat's own page, which the Board's chat row links to by its number (the row carries no link of its own).
func chatLink(_ row: ChatRow) -> BoardLink {
  BoardLink(id: "open", label: row.name, path: "/chats/\(row.chat)", browser: false)
}

/// The table's column names, as the Board heads them.
struct ChatColumns: View {
  let columns: ChatsView.Columns

  var body: some View {
    HStack(spacing: ChatWidths.spacing) {
      Text(verbatim: columns.chat).frame(maxWidth: .infinity, alignment: .leading)
      Text(verbatim: columns.state).frame(width: ChatWidths.state, alignment: .leading)
      Text(verbatim: columns.runsOn).frame(width: ChatWidths.runsOn, alignment: .leading)
      Text(verbatim: columns.last).frame(width: ChatWidths.last, alignment: .trailing)
    }
    .font(.caption.weight(.medium))
    .foregroundStyle(.secondary)
    .selectionDisabled()
  }
}

struct ChatLine: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let row: ChatRow

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
    HStack(spacing: ChatWidths.spacing) {
      HStack(spacing: 9) {
        Image(systemName: Self.platformSymbol(row.platform))
          .foregroundStyle(.secondary)
          .frame(width: 18)
        VStack(alignment: .leading, spacing: 1) {
          Text(verbatim: row.name).font(.body.weight(.medium))
          Text(verbatim: [row.person, row.server].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.caption).foregroundStyle(.secondary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      VStack(alignment: .leading, spacing: 1) {
        StateMark(state: row.state.state, line: row.state.line)
        if let switching = row.switching { Text(verbatim: switching).font(.caption).foregroundStyle(.secondary) }
      }
      .frame(width: ChatWidths.state, alignment: .leading)
      Text(verbatim: ([row.runsOn] + row.runsOnMore).joined(separator: ", "))
        .foregroundStyle(.secondary)
        .frame(width: ChatWidths.runsOn, alignment: .leading)
      HStack(spacing: 6) {
        Text(verbatim: row.lastLine).foregroundStyle(.secondary).monospacedDigit()
        ForEach(row.controls) { ControlButton(control: $0, model: model, source: row.id + "/" + $0.id) }
      }
      .frame(width: ChatWidths.last, alignment: .trailing)
    }
    .lineLimit(1)
    .padding(.vertical, 3)
    .help(row.state.line)
    // A press on the row, such as Reopen, says what it got beside the row.
    ForEach(row.controls) { SaidLine(model: model, source: row.id + "/" + $0.id) }
    }
    // One click opens the chat, as a link does; the row's own presses keep their clicks.
    .contentShape(Rectangle())
    .onTapGesture { app.open(chatLink(row).path) }
    .contextMenu {
      RowMenu(controls: [Control.link(chatLink(row))] + row.controls, owner: row.id, model: model, copy: copyText)
    }
  }

  private var copyText: String {
    [row.name, row.person, row.state.line, row.runsOn, row.lastLine].filter { !$0.isEmpty }.joined(separator: "\t")
  }

  static func platformSymbol(_ platform: String) -> String {
    switch platform.lowercased() {
    case "telegram": "paperplane"
    case "discord": "gamecontroller"
    default: "bubble.left"
    }
  }
}
