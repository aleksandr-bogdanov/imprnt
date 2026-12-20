import HubKit
import SwiftUI

// The selected chat beside the list (MA24): what needs a person in a strip on top, then the conversation, read again
// every 10 seconds while it is shown (MA12).

struct ChatPane: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let handle: ConversationHandle

  var body: some View {
    Group {
      if case .chat(let view)? = model.view {
        conversation(view)
          .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
              OutageBanner(model: model)
              NeedsStrip(model: model, view: view)
            }
          }
      } else {
        PageContent(model: model)
      }
    }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
  }

  @ViewBuilder private func conversation(_ view: ChatView) -> some View {
    let messages = model.messages
    if messages.isEmpty {
      ContentUnavailableView { Label(view.history?.empty ?? Lines.macNoMessages, systemImage: Place.chats.symbol) }
    } else {
      Conversation(model: model, messages: messages, reveal: model.reveal, handle: handle)
        .overlay(alignment: .top) {
          // Older messages are fetched on request, at the top, outside the text: Command-A never copies the button.
          if handle.atTop {
            if model.older != nil {
              Button { Task { await model.fetchOlder() } } label: { Text(verbatim: Lines.macShowOlder) }
                .buttonStyle(.link)
                .disabled(model.fetchingOlder)
                .padding(6)
                .background(.bar, in: Capsule())
                .padding(.top, 6)
            } else if let moved = view.history?.moved {
              HStack {
                Text(markdown: moved.line).foregroundStyle(.secondary)
                ControlButton(control: .link(moved.link), model: model, source: "moved/" + moved.link.id)
              }
              .font(.callout)
              .padding(6)
              .background(.bar, in: Capsule())
              .padding(.top, 6)
            }
          }
        }
        .overlay(alignment: .bottomTrailing) {
          if !handle.atEnd {
            Button { handle.scrollToEnd() } label: { Label(Lines.macNewest, systemImage: "arrow.down") }
              .labelStyle(.iconOnly)
              .buttonBorderShape(.circle)
              .controlSize(.large)
              .help(Lines.macNewest)
              .padding(14)
          }
        }
    }
  }
}

/// What waits for a person in this chat, one row each, with its presses at the trailing end. The archived note and a
/// deleted channel are left out: the subtitle says the state, and Reopen or Reconnect is in the toolbar.
private struct NeedsStrip: View {
  let model: PageModel
  let view: ChatView

  private var items: [(Item, download: Bool)] {
    view.needs.filter { $0.id != "archived" && $0.id != "reconnect" }.map { ($0, false) } + view.downloads.map { ($0, true) }
  }

  var body: some View {
    let items = items
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(items, id: \.0.id) { item, download in
          VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              if download { ProgressView().controlSize(.mini) }
              // One paragraph, so a narrow pane wraps it as text rather than as two columns.
              (Text(markdown: item.title).fontWeight(.medium) + Text(verbatim: " ") + Text(markdown: item.lines.joined(separator: " ")).foregroundStyle(.secondary))
                .frame(maxWidth: .infinity, alignment: .leading)
              ForEach(item.controls) { ControlButton(control: $0, model: model, source: "need/" + item.id + "/" + $0.id).controlSize(.small) }
            }
            .textSelection(.enabled)
            ForEach(item.controls) { SaidLine(model: model, source: "need/" + item.id + "/" + $0.id) }
          }
        }
      }
      .font(.callout)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(.bar)
      .overlay(alignment: .bottom) { Divider() }
    }
  }
}
