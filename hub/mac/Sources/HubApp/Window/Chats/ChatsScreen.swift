import AppKit
import HubKit
import SwiftUI

// Chats as Mail shows mail (MA24): the list on the left, the selected chat's conversation beside it, its inspector on
// the window's trailing edge. The window's title is the chat's name and its subtitle the chat's state; the chat's
// presses are in the toolbar and in the Chat menu. Command-F finds in the conversation, Option-Command-F filters the
// list.

struct ChatsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var handle = ConversationHandle()
  /// The list's width as the person dragged it, kept across launches; 0 until then, the columns' own width.
  @AppStorage("chats.listWidth") private var wanted: Double = 0
  /// The page's whole width, which the list and the conversation share.
  @State private var room: CGFloat = 0
  /// The list's width shown when a drag of the divider began.
  @State private var dragFrom: CGFloat?

  var body: some View {
    let list = app.page(Place.chats.path!)
    let chat = app.chat.map { app.page("/chats/\($0)") }
    let view: ChatView? = if case .chat(let v)? = chat?.view { v } else { nil }
    let rows: [ChatRow] = if case .chats(let v)? = list.view { v.rows } else { [] }
    let messages = app.chatsScope == .messages && !MessageSearch.words(app.chatsQuery).isEmpty
    let listWidth = ChatsSplit.list(room: room, wanted: wanted > 0 ? wanted : ChatsList.widths(rows, app.formats).list)
    // The list and the conversation share the page's width by arithmetic, not by a split view: the page lies under the
    // sidebar and the inspector, and a split view here counted their hidden widths toward its panes' least widths,
    // forcing the window wider each time the inspector came back.
    HStack(spacing: 0) {
      Group {
        if messages { MessageSearch(query: app.chatsQuery, handle: handle, width: listWidth) }
        else if list.view == nil { PageContent(model: list) }
        else { ChatsList(model: list, query: app.chatsQuery, handle: handle, width: listWidth) }
      }
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: list) }
      .modifier(AskFirst(model: list))
      .readsAgain(list)
      .frame(width: listWidth)
      ListDivider { by in
        guard let by else { dragFrom = nil; return }
        let from = dragFrom ?? listWidth
        dragFrom = from
        wanted = ChatsSplit.dragged(from: from, by: by)
      }
      Group {
        if let chat { ChatPane(model: chat, handle: handle).id(ObjectIdentifier(chat)) } else { NoSelection() }
      }
      .frame(minWidth: 0, maxWidth: .infinity)
    }
    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
    .hubInspector("chats", tabs: ChatInspector.tabs) { tab in
      if let chat, let view { ChatInspector(model: chat, view: view, tab: tab) } else { NoSelection() }
    }
    .navigationTitle(view?.name ?? Place.chats.title)
    .navigationSubtitle(view?.state.line ?? "")
    .searchable(text: Bindable(app).chatsQuery, placement: .toolbar)
    .searchScopes(Bindable(app).chatsScope) {
      Text(verbatim: Lines.navChats).tag(ChatsScope.chats)
      Text(verbatim: Lines.macScopeMessages).tag(ChatsScope.messages)
    }
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let chat, let view { ChatPresses(model: chat, view: view, handle: handle) }
        Button { app.openInBrowser(app.currentPath ?? Place.chats.path!) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .focusedSceneValue(\.hubChat, chat.flatMap { model in view.map { ChatCommands(model: model, view: $0, handle: handle) } })
    .findKeys(handle)
  }
}

extension View {
  /// Command-F goes to the conversation's find bar wherever the keyboard is in this view's window, as in Mail;
  /// Option-Command-F to the window's filter. A local monitor sees the keys before the menus and the focused view do,
  /// and every window's monitor sees every key, so each acts only on its own window's.
  func findKeys(_ handle: ConversationHandle) -> some View { modifier(FindKeys(handle: handle)) }
}

private struct FindKeys: ViewModifier {
  let handle: ConversationHandle
  @State private var keys: Any?
  @State private var window = WindowBox()

  func body(content: Content) -> some View {
    content
      .background(WindowReader(box: window))
      .onAppear { keys = monitor() }
      .onDisappear { if let keys { NSEvent.removeMonitor(keys) } }
  }

  private func monitor() -> Any? {
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [handle, window] event in
      guard event.charactersIgnoringModifiers == "f", let own = window.window, event.window === own else { return event }
      switch event.modifierFlags.intersection(.deviceIndependentFlagsMask) {
      case [.command]:
        return handle.find() ? nil : event
      case [.command, .option]:
        guard let field = own.toolbar?.items.compactMap({ ($0 as? NSSearchToolbarItem)?.searchField }).first else { return event }
        own.makeFirstResponder(field)
        return nil
      default:
        return event
      }
    }
  }
}

/// The window a view is in, as AppKit has it.
@MainActor final class WindowBox {
  weak var window: NSWindow?
}

private struct WindowReader: NSViewRepresentable {
  let box: WindowBox
  func makeNSView(context: Context) -> NSView { Reader(box: box) }
  func updateNSView(_ view: NSView, context: Context) {}

  final class Reader: NSView {
    let box: WindowBox
    init(box: WindowBox) { self.box = box; super.init(frame: .zero) }
    required init?(coder: NSCoder) { nil }
    override func viewDidMoveToWindow() { box.window = window }
  }
}

/// The line between the list and the conversation, dragged to set the list's width (MA24). Its grip reaches a few
/// points either side of the line, as a split view's divider does.
private struct ListDivider: View {
  /// The drag's distance from where it began, then nil when it ends.
  let moved: (CGFloat?) -> Void

  var body: some View {
    Divider()
      .overlay {
        Color.clear
          .frame(width: 8)
          .contentShape(Rectangle())
          .onHover { over in if over { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() } }
          // Measured on the screen: the divider moves under the pointer as it is dragged.
          .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { moved($0.translation.width) }
            .onEnded { _ in moved(nil) })
      }
      .zIndex(1)
  }
}

/// The chat's presses in the toolbar: the one its state calls for (Stop, Resume, Reopen or Reconnect) with its name,
/// and the rest in More, with Copy Conversation. A press shows its progress in its button, its line in the press bar.
struct ChatPresses: View {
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
