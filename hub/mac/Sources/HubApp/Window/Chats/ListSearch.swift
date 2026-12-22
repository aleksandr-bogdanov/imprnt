import AppKit
import HubKit
import SwiftUI

// The search on top of the chats' list (MA24): the Mac's own search field and, while it is in use, what it looks
// through under it. It is placed by hand because macOS puts a split view's own search at the window's trailing edge,
// over the inspector, where it reads as a search of the chat shown.

/// The list's search field as the Edit menu's Filter reaches it.
@MainActor final class ListSearchHandle {
  fileprivate(set) weak var field: NSSearchField?

  func focus() {
    guard let field else { return }
    field.window?.makeFirstResponder(field)
  }
}

struct ListSearch: View {
  @Environment(AppModel.self) private var app
  let handle: ListSearchHandle
  @State private var editing = false

  var body: some View {
    let app = Bindable(app)
    VStack(spacing: 6) {
      SearchField(text: app.chatsQuery, editing: $editing, handle: handle,
                  prompt: app.wrappedValue.chatsScope == .messages ? Lines.macSearchMessagesPrompt : Lines.macSearchChatsPrompt)
      if editing || !app.wrappedValue.chatsQuery.isEmpty {
        Picker(selection: app.chatsScope) {
          Text(verbatim: Lines.navChats).tag(ChatsScope.chats)
          Text(verbatim: Lines.macScopeMessages).tag(ChatsScope.messages)
        } label: { EmptyView() }
          .pickerStyle(.segmented)
          .labelsHidden()
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
  }
}

private struct SearchField: NSViewRepresentable {
  @Binding var text: String
  @Binding var editing: Bool
  let handle: ListSearchHandle
  let prompt: String

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> NSSearchField {
    let field = NSSearchField()
    field.delegate = context.coordinator
    field.setContentHuggingPriority(.defaultLow, for: .horizontal)
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    handle.field = field
    return field
  }

  func updateNSView(_ field: NSSearchField, context: Context) {
    context.coordinator.parent = self
    if field.stringValue != text { field.stringValue = text }
    if field.placeholderString != prompt {
      field.placeholderString = prompt
      field.setAccessibilityLabel(prompt)
    }
  }

  @MainActor final class Coordinator: NSObject, NSSearchFieldDelegate {
    var parent: SearchField
    init(_ parent: SearchField) { self.parent = parent }

    func controlTextDidBeginEditing(_ note: Notification) { parent.editing = true }
    func controlTextDidEndEditing(_ note: Notification) { parent.editing = false }
    func controlTextDidChange(_ note: Notification) {
      if let field = note.object as? NSSearchField { parent.text = field.stringValue }
    }
  }
}
