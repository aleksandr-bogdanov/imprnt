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
  /// The words searched: those typed, once typing pauses.
  @State private var asked: String
  @State private var selection: Set<String> = []

  init(query: String, handle: ConversationHandle) {
    self.query = query
    self.handle = handle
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
    // Newest first, as Mail lists what a search found.
    let hits = (view?.hits ?? []).sorted { $0.at > $1.at }
    Group {
      if view == nil {
        PageContent(model: model)
      } else {
        List(selection: $selection) {
          Section {
            ForEach(hits) { hit in
          VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
              Text(verbatim: hit.chat).lineLimit(1)
              Text(verbatim: hit.person).foregroundStyle(.secondary).lineLimit(1)
              Spacer(minLength: 6)
              Text(verbatim: app.formats.listed(hit.at)).monospacedDigit().foregroundStyle(.secondary).help(app.formats.full(hit.at))
            }
            Text(verbatim: hit.snippet).font(.subheadline).foregroundStyle(.secondary).lineLimit(2).help(hit.snippet)
          }
            }
          } footer: {
            // How far the search looked, as the Board says it.
            if let hint = view?.hint { Text(verbatim: hint) }
          }
        }
        .listStyle(.inset)
        .collection(selection: selection, copy: { ids in hits.filter { ids.contains($0.id) }.map { [$0.chat, $0.person, app.formats.time($0.at), $0.snippet] } },
                    primary: { _ in handle.focus() }, empty: view?.empty.map { .none($0, symbol: "magnifyingglass") }) { ids in
          if ids.count == 1, let hit = hits.first(where: { ids.contains($0.id) }) {
            Button { app.openInBrowser("/messages/\(hit.messageId)") } label: { Text(verbatim: Lines.macOpenInBrowser) }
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
