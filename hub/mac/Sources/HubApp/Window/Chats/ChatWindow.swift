import HubKit
import SwiftUI

// A chat in a window of its own (MA24): the conversation, the strip of what needs a person, the chat's presses and its
// inspector, as beside the list, so two chats can sit side by side. The window's title is the chat's name and its
// subtitle the chat's state. Its inspector is kept by the window, so each window shows or hides its own.

struct ChatWindow: View {
  /// The window group's id: backup history's windows are keyed by a number too.
  static let id = "chat"
  @Environment(AppModel.self) private var app
  @Environment(\.dismissWindow) private var dismissWindow
  let chat: Int
  @State private var handle = ConversationHandle()
  @SceneStorage("inspector.shown") private var inspector = true
  @SceneStorage("inspector.tab") private var tab = ChatInspector.tabs.first?.id ?? ""

  var body: some View {
    let model = app.page("/chats/\(chat)")
    let view: ChatView? = if case .chat(let v)? = model.view { v } else { nil }
    Group {
      if app.address == nil {
        NoBoardPage(place: .chats)
      } else {
        // Another Board is another set of pages: nothing of the one left keeps reading.
        ChatPane(model: model, handle: handle).id(app.address?.shown)
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) { PressBar() }
    .hubInspector(shown: $inspector, tab: $tab, tabs: ChatInspector.tabs) { tab in
      if let view { ChatInspector(model: model, view: view, tab: tab) } else { NoSelection() }
    }
    .navigationTitle(view?.name ?? Place.chats.title)
    .navigationSubtitle(view?.state.line ?? "")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let view { ChatPresses(model: model, view: view, handle: handle) }
        Button { app.openInBrowser(model.path) } label: { Label(Lines.macOpenInBrowser, systemImage: "safari") }
          .help(Lines.macOpenInBrowser)
      }
    }
    .focusedSceneValue(\.hubChat, view.map { ChatCommands(model: model, view: $0, handle: handle, own: true) })
    .findKeys(handle)
    .onAppear {
      // Started at login, or drawing pictures, the app opens no window: one the Mac brought back is closed at once.
      if app.startHidden { dismissWindow(); return }
      app.chatWindowOpened(chat)
    }
    .onDisappear { if !app.startHidden { app.chatWindowClosed(chat) } }
  }
}
