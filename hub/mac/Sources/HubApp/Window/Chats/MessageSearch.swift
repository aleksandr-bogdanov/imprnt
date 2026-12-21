import HubKit
import SwiftUI

// The Chats filter's Messages scope (MA24 BD71): the messages that hold the words typed, across every chat, in place
// of the list. Picking one shows its chat beside it with that message in view, marked as a found word is.

/// What the Chats filter looks through: the chats themselves, or every chat's messages.
enum ChatsScope: String, Hashable {
  case chats, messages
}

struct MessageSearch: View {
  @Environment(AppModel.self) private var app
  let query: String
  let handle: ConversationHandle
  /// The list's width: the time keeps what it needs, the message takes the rest.
  let width: CGFloat
  /// The words searched: those typed, once typing pauses.
  @State private var asked: String
  @State private var selection: Set<String> = []
  @State private var sort = [KeyPathComparator(\SearchHit.at, order: .reverse)]

  init(query: String, handle: ConversationHandle, width: CGFloat) {
    self.query = query
    self.handle = handle
    self.width = width
    _asked = State(initialValue: Self.words(query))
  }

  static func words(_ query: String) -> String { query.trimmingCharacters(in: .whitespaces) }

  /// The Board's search page for the words, as its own address names it: every character but a few marks escaped, as a
  /// browser's form escapes them.
  static func path(_ words: String) -> String {
    let kept = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
    return "/chats/search?q=" + (words.addingPercentEncoding(withAllowedCharacters: kept) ?? words)
  }

  var body: some View {
    let model = app.page(Self.path(asked))
    let view: ChatsSearchView? = if case .search(let v)? = model.view { v } else { nil }
    let hits = (view?.hits ?? []).sorted(using: sort)
    let time: CGFloat = 60
    Group {
      if view == nil {
        PageContent(model: model)
      } else {
        Table(of: SearchHit.self, selection: $selection, sortOrder: $sort) {
          TableColumn(Lines.macMessage, value: \.chat) { hit in
            VStack(alignment: .leading, spacing: 2) {
              HStack(spacing: 6) {
                Text(verbatim: hit.chat).fontWeight(.medium)
                Text(verbatim: hit.person).foregroundStyle(.secondary)
              }
              Text(verbatim: hit.snippet).foregroundStyle(.secondary).lineLimit(2)
            }
            .help(hit.snippet)
          }
          // The table's frame and the gaps beside its two columns take the rest.
          .width(max(80, width - time - 49))
          TableColumn(Lines.macColTime, value: \.at) { hit in
            Text(verbatim: app.formats.listed(hit.at)).monospacedDigit().foregroundStyle(.secondary).help(app.formats.full(hit.at))
          }
          .width(time)
        } rows: {
          ForEach(hits) { TableRow($0) }
        }
        .collectionTable(selection: selection, copy: { ids in hits.filter { ids.contains($0.id) }.map { [$0.chat, $0.person, app.formats.time($0.at), $0.snippet] } },
                         primary: { _ in handle.focus() }, empty: view?.empty.map { .none($0, symbol: "magnifyingglass") }) { ids in
          if ids.count == 1, let hit = hits.first(where: { ids.contains($0.id) }) {
            Button { app.openInBrowser("/messages/\(hit.messageId)") } label: { Text(verbatim: Lines.macOpenInBrowser) }
          }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
          if let hint = view?.hint {
            Text(verbatim: hint).font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(6).background(.bar)
          }
        }
      }
    }
    .task(id: Self.words(query)) {
      // A search once typing pauses, not one for each letter; a read, which starts nothing (BD65).
      let words = Self.words(query)
      if words != asked {
        try? await Task.sleep(for: .milliseconds(350))
        if Task.isCancelled { return }
        asked = words
      }
      await app.page(Self.path(words)).read(again: true)
    }
    .onChange(of: selection) { open() }
  }

  /// One match picked: its chat beside the list, the message brought into view.
  private func open() {
    guard selection.count == 1, let id = selection.first, case .search(let v)? = app.page(Self.path(asked)).view,
          let hit = v.hits.first(where: { $0.id == id }) else { return }
    let chat = app.page("/chats/\(hit.chatId)")
    chat.opened = true
    app.chat = hit.chatId
    Task { await chat.bring(message: hit.messageId) }
  }
}
