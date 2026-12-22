import AppKit
import HubKit
import SwiftUI

// Chats as Mail shows mail (MA24): the window's split in three, the sidebar, the list of chats and the selected chat's
// conversation, with the chat's inspector on the window's trailing edge. The window's title is the chat's name and its
// subtitle the chat's state; the chat's presses are in the toolbar and in the Chat menu. The search over the list finds
// chats by name, or with its Messages scope the messages of every chat. Command-F is the Edit menu's Find, which opens
// the conversation's find bar when it has the keyboard, and Find in the chat's More menu opens it from anywhere; the
// Edit menu's Filter puts the keyboard in the list's search.

struct ChatsScreen<Sidebar: View>: View {
  @Environment(AppModel.self) private var app
  @State private var handle = ConversationHandle()
  @FocusState private var filtering: Bool
  let sidebar: Sidebar

  var body: some View {
    let list = app.page(Place.chats.path!)
    let chat = app.chat.map { app.page("/chats/\($0)") }
    let view: ChatView? = if case .chat(let v)? = chat?.view { v } else { nil }
    let messages = app.chatsScope == .messages && !MessageSearch.words(app.chatsQuery).isEmpty
    NavigationSplitView {
      sidebar
    } content: {
      Group {
        if messages { MessageSearch(query: app.chatsQuery, handle: handle) }
        else if list.view == nil { PageContent(model: list) }
        else { ChatsList(model: list, query: app.chatsQuery, handle: handle) }
      }
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: list) }
      .modifier(AskFirst(model: list))
      .readsAgain(list)
      // The window's title, which a three-way split shows over the list.
      .navigationTitle(view?.name ?? Place.chats.title)
      .navigationSubtitle(view?.state.line ?? "")
      .searchable(text: Bindable(app).chatsQuery, placement: .toolbar,
                  prompt: Text(verbatim: app.chatsScope == .messages ? Lines.macSearchMessagesPrompt : Lines.macSearchChatsPrompt))
      .searchScopes(Bindable(app).chatsScope) {
        Text(verbatim: Lines.navChats).tag(ChatsScope.chats)
        Text(verbatim: Lines.macScopeMessages).tag(ChatsScope.messages)
      }
      .modifier(SearchOverList())
      .modifier(FilterFocus(focused: $filtering))
      // Until dragged, a name of about twenty letters and its time; never less than about fifteen and a time.
      .navigationSplitViewColumnWidth(min: 220, ideal: 300, max: 640)
    } detail: {
      Group {
        if let chat { ChatPane(model: chat, handle: handle).id(ObjectIdentifier(chat)) } else { NoSelection() }
      }
      .frame(minWidth: 320)
      .hubInspector("chats", tabs: ChatInspector.tabs) { tab in
        if let chat, let view { ChatInspector(model: chat, view: view, tab: tab) } else { NoSelection() }
      }
      .toolbar {
        ToolbarItemGroup(placement: .primaryAction) {
          if let chat, let view { ChatPresses(model: chat, view: view, handle: handle) }
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) { PressBar() }
    }
    .focusedSceneValue(\.hubChat, chat.flatMap { model in view.map { ChatCommands(model: model, view: $0, handle: handle) } })
    .focusedSceneValue(\.hubFilter, FilterFocus.can ? { filtering = true } : nil)
  }
}

extension FocusedValues {
  /// Puts the keyboard in the list's filter, for the Edit menu's Filter (Option-Command-F), as Mail's Mailbox Search.
  @Entry var hubFilter: (() -> Void)?
}

/// The search field over the list's column, as Mail has it: macOS 26 places a column's search item in that column's
/// part of the toolbar; before it, the field stays at the toolbar's trailing end.
private struct SearchOverList: ViewModifier {
  func body(content: Content) -> some View {
    if #available(macOS 26, *) {
      content.toolbar { DefaultToolbarItem(kind: .search, placement: .automatic) }
    } else {
      content
    }
  }
}

/// The list's filter as the keyboard's place: the Mac's own search focus, which macOS 15 brought.
private struct FilterFocus: ViewModifier {
  let focused: FocusState<Bool>.Binding

  static var can: Bool { if #available(macOS 15, *) { true } else { false } }

  func body(content: Content) -> some View {
    if #available(macOS 15, *) { content.searchFocused(focused) } else { content }
  }
}

/// The chat's presses in the toolbar: the one its state calls for (Stop, Resume, Reopen or Reconnect) with its name,
/// and the rest in More, with Find and Copy Conversation. A press runs with a spinner beside its button, its line in
/// the press bar.
struct ChatPresses: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView
  let handle: ConversationHandle

  var body: some View {
    let commands = ChatCommands(model: model, view: view, handle: handle)
    if let state = commands.state {
      Button { commands.press(state) } label: {
        Label(state.label, systemImage: ChatCommands.symbol(state.id)).labelStyle(.titleAndIcon)
      }
      .disabled(!commands.can(state))
      .help(state.label)
      .busy(commands.busy(state))
    }
    Menu {
      ForEach(commands.more, id: \.id) { action in
        Button { commands.press(action) } label: { Text(verbatim: action.label) }
          .disabled(!commands.can(action))
      }
      if !commands.more.isEmpty { Divider() }
      Button { handle.find() } label: { Text(verbatim: Lines.macFindInChat) }
      Button { commands.copy() } label: { Text(verbatim: Lines.macCopyConversation) }
    } label: {
      Label(Lines.macMore, systemImage: "ellipsis.circle")
    }
    .help(Lines.macMore)
    .busy(commands.more.contains(where: commands.busy))
  }
}

/// The chat shown, for its toolbar and the Chat menu: the same presses, sent from either.
@MainActor struct ChatCommands {
  let model: PageModel
  let view: ChatView
  let handle: ConversationHandle
  /// Shown in a window of its own, which Open in New Window has no use for.
  var own = false

  /// The chat's id, from its page's address.
  var chat: Int? { Int(model.path.dropFirst("/chats/".count)) }

  private var presses: [Action] { view.toolbar.compactMap(\.action) }
  /// The press the chat's state calls for, at most one.
  var state: Action? { presses.first { $0.style != .quiet } }
  var more: [Action] { presses.filter { $0.style == .quiet } }

  private func source(_ a: Action) -> String { "toolbar/" + a.id }
  func busy(_ a: Action) -> Bool { model.pressing.contains(source(a)) }
  func can(_ a: Action) -> Bool { !a.disabled && !busy(a) && AppModel.shared.confirmed && !AppModel.shared.pressing(a) }

  /// Sent at once, or after the Board's own question (Restart while an answer runs); its line to the press bar.
  func press(_ a: Action) {
    if a.confirm != nil { model.asking = Asking(action: a, source: source(a), form: nil, bar: true) }
    else { Task { await model.pressToBar(a, source: source(a)) } }
  }

  func copy() {
    if let whole = handle.whole { Copy.put(whole) }
  }

  static func symbol(_ id: String) -> String {
    switch id {
    case "stop": "stop.fill"
    case "resume": "play.fill"
    case "reopen": "tray.and.arrow.up"
    case "reconnect": "link"
    default: "circle"
    }
  }
}

extension FocusedValues {
  @Entry var hubChat: ChatCommands?
}

/// The Chat menu (P8): every press of the chat shown, Show older messages and Copy Conversation, with the Mac's usual
/// keys.
struct ChatMenu: View {
  let chat: ChatCommands?
  let newWindow: (Int) -> Void

  var body: some View {
    if let state = chat?.state {
      Button(state.label) { chat?.press(state) }
        .keyboardShortcut(".")
        .disabled(chat?.can(state) != true)
    }
    ForEach(chat?.more ?? [], id: \.id) { action in
      Button(action.label) { chat?.press(action) }
        .disabled(chat?.can(action) != true)
    }
    Divider()
    Button(Lines.macShowOlder) { if let model = chat?.model { Task { await model.fetchOlder() } } }
      .disabled(chat?.model.older == nil)
    Button(Lines.macCopyConversation) { chat?.copy() }
      .keyboardShortcut("c", modifiers: [.command, .shift])
      .disabled(chat == nil)
    Divider()
    Button(Lines.macOpenInNewWindow) { if let id = chat?.chat { newWindow(id) } }
      .disabled(chat?.chat == nil || chat?.own == true)
  }
}
