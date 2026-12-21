import AppKit
import HubKit
import SwiftUI

// Chats as Mail shows mail (MA24): the list on the left, the selected chat's conversation beside it, its inspector on
// the window's trailing edge. The window's title is the chat's name and its subtitle the chat's state; the chat's
// presses are in the toolbar and in the Chat menu. Command-F finds in the conversation, Option-Command-F filters the
// list.

struct ChatsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var query = ""
  @State private var handle = ConversationHandle()
  @State private var keys: Any?

  var body: some View {
    let list = app.page(Place.chats.path!)
    let chat = app.chat.map { app.page("/chats/\($0)") }
    let view: ChatView? = if case .chat(let v)? = chat?.view { v } else { nil }
    let rows: [ChatRow] = if case .chats(let v)? = list.view { v.rows } else { [] }
    let listWidth = ChatsList.widths(rows, app.formats).list
    // The list as wide as its columns need whole, the conversation the rest: it wraps, so it gives way first. The pair
    // asks the window for no least width, since one here counts the sidebar the page lies under twice and forces the
    // window wider; a split view fighting the window for room loops until AppKit stops the app when the inspector opens.
    HStack(spacing: 0) {
      Group {
        if list.view == nil { PageContent(model: list) } else { ChatsList(model: list, query: query, handle: handle) }
      }
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: list) }
      .modifier(AskFirst(model: list))
      .readsAgain(list)
      .frame(width: listWidth)
      Divider()
      Group {
        if let chat { ChatPane(model: chat, handle: handle).id(ObjectIdentifier(chat)) } else { NoSelection() }
      }
      .frame(minWidth: 0, maxWidth: .infinity)
    }
    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    .hubInspector("chats", tabs: ChatInspector.tabs) { tab in
      if let chat, let view { ChatInspector(model: chat, view: view, tab: tab) } else { NoSelection() }
    }
    .navigationTitle(view?.name ?? Place.chats.title)
    .navigationSubtitle(view?.state.line ?? "")
    .searchable(text: $query, placement: .toolbar)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let chat, let view { ChatPresses(model: chat, view: view, handle: handle) }
        Button { app.openInBrowser(app.currentPath ?? Place.chats.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .focusedSceneValue(\.hubChat, chat.flatMap { model in view.map { ChatCommands(model: model, view: $0, handle: handle) } })
    .onAppear { keys = routeKeys() }
    .onDisappear { if let keys { NSEvent.removeMonitor(keys) } }
  }

  /// Command-F goes to the conversation's find bar wherever the keyboard is, as in Mail; Option-Command-F to the
  /// list's filter. A local monitor sees the keys before the menus and the focused view do.
  private func routeKeys() -> Any? {
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [handle] event in
      guard event.charactersIgnoringModifiers == "f", let window = event.window, window.isKeyWindow else { return event }
      switch event.modifierFlags.intersection(.deviceIndependentFlagsMask) {
      case [.command]:
        return handle.find() ? nil : event
      case [.command, .option]:
        guard let field = window.toolbar?.items.compactMap({ ($0 as? NSSearchToolbarItem)?.searchField }).first else { return event }
        window.makeFirstResponder(field)
        return nil
      default:
        return event
      }
    }
  }
}

/// The chat's presses in the toolbar: the one its state calls for (Stop, Resume, Reopen or Reconnect) with its name,
/// and the rest in More, with Copy Conversation. A press shows its progress in its button, its line in the press bar.
private struct ChatPresses: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView
  let handle: ConversationHandle

  var body: some View {
    let commands = ChatCommands(model: model, view: view, handle: handle)
    if let state = commands.state {
      Button { commands.press(state) } label: {
        if commands.busy(state) {
          ProgressView().controlSize(.small)
        } else {
          Label(state.label, systemImage: ChatCommands.symbol(state.id)).labelStyle(.titleAndIcon)
        }
      }
      .disabled(!commands.can(state))
      .help(state.label)
    }
    Menu {
      ForEach(commands.more, id: \.id) { action in
        Button { commands.press(action) } label: { Text(verbatim: action.label) }
          .disabled(!commands.can(action))
      }
      if !commands.more.isEmpty { Divider() }
      Button { commands.copy() } label: { Text(verbatim: Lines.macCopyConversation) }
    } label: {
      if commands.more.contains(where: commands.busy) {
        ProgressView().controlSize(.small)
      } else {
        Label(Lines.macMore, systemImage: "ellipsis.circle")
      }
    }
    .help(Lines.macMore)
  }
}

/// The chat shown, for its toolbar and the Chat menu: the same presses, sent from either.
@MainActor struct ChatCommands {
  let model: PageModel
  let view: ChatView
  let handle: ConversationHandle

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
  }
}
