import AppKit
import HubKit
import SwiftUI

// A collection is a table (P1 MA27 MA29). The page keeps its own `Table`, with its own columns and rows (sections,
// outline rows), and adds two pieces from here, so every table behaves the same:
//
//   private var kept = KeptTable<ChatRow>("chats", sorts: [("last", KeyPathComparator(\.lastAt, comparator: EmptyLast<String>(), order: .reverse)), ("chat", KeyPathComparator(\.name))])
//   Table(of: ChatRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) { ... } rows: { ... }
//     .collectionTable(selection: selection, copy: { ids in ids.map { [cells] } }, primary: { open($0) }) { ids in ...menu... }
//
// Rows are sorted by the page with `kept.order` (inside each section), so sections and sorting never fight.

/// What a table keeps for each page across launches: its sort and its columns, which may be hidden or reordered from
/// the header. The sort is kept by name, since a comparator holds a key path that cannot be written down.
struct KeptTable<Row: Identifiable & Sendable>: DynamicProperty {
  @SceneStorage private var sortKept: String
  @SceneStorage private var columnsKept: TableColumnCustomization<Row>
  /// The table's sortable columns by a name to keep them under; the first is the default sort.
  let sorts: [(name: String, comparator: KeyPathComparator<Row>)]

  init(_ page: String, sorts: [(String, KeyPathComparator<Row>)]) {
    _sortKept = SceneStorage(wrappedValue: "", page + ".sort")
    _columnsKept = SceneStorage(wrappedValue: TableColumnCustomization<Row>(), page + ".columns")
    self.sorts = sorts.map { (name: $0.0, comparator: $0.1) }
  }

  /// The sort in force: the one kept, else the default.
  var order: [KeyPathComparator<Row>] {
    let parts = sortKept.split(separator: " ")
    if parts.count == 2, var c = sorts.first(where: { $0.name == parts[0] })?.comparator {
      c.order = parts[1] == "reverse" ? .reverse : .forward
      return [c]
    }
    return sorts.first.map { [$0.comparator] } ?? []
  }

  var sort: Binding<[KeyPathComparator<Row>]> {
    Binding(get: { order }, set: { picked in
      guard let first = picked.first, let name = sorts.first(where: { $0.comparator.keyPath == first.keyPath })?.name else { return }
      sortKept = name + (first.order == .reverse ? " reverse" : " forward")
    })
  }

  var columns: Binding<TableColumnCustomization<Row>> { $columnsKept }
}

/// What an empty table shows in its place: one line, or the system's "no results" for a search.
enum TableEmpty {
  case none(String, symbol: String)
  case search(String)
}

extension View {
  /// A table's shared behaviour, drawn in the Mac's own table style: see `collection`.
  func collectionTable<ID: Hashable, Items: View>(
    selection: Set<ID>,
    copy: @escaping (Set<ID>) -> [[String]],
    primary: @escaping (Set<ID>) -> Void = { _ in },
    empty: TableEmpty? = nil,
    @ViewBuilder menu: @escaping (Set<ID>) -> Items
  ) -> some View {
    collection(selection: selection, copy: copy, primary: primary, empty: empty, menu: menu)
  }

  /// The shared behaviour of a table or a list: a context menu over the selection in one order (the page's items, then
  /// Copy), Return or a double-click for the primary action, Command-C copying the selected rows as tab-separated
  /// lines, and the empty state.
  func collection<ID: Hashable, Items: View>(
    selection: Set<ID>,
    copy: @escaping (Set<ID>) -> [[String]],
    primary: @escaping (Set<ID>) -> Void = { _ in },
    empty: TableEmpty? = nil,
    @ViewBuilder menu: @escaping (Set<ID>) -> Items
  ) -> some View {
    contextMenu(forSelectionType: ID.self) { ids in
        if !ids.isEmpty {
          menu(ids)
          Divider()
          CopyButton(text: CopyText.tsv(copy(ids)))
        }
      } primaryAction: { ids in
        if !ids.isEmpty { primary(ids) }
      }
      .onCopyCommand {
        selection.isEmpty ? [] : [NSItemProvider(object: CopyText.tsv(copy(selection)) as NSString)]
      }
      .overlay {
        switch empty {
        case .none(let line, let symbol)?: ContentUnavailableView { Label(line, systemImage: symbol) }
        case .search(let text)?: ContentUnavailableView.search(text: text)
        case nil: EmptyView()
        }
      }
  }
}
