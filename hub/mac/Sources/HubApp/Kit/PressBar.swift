import HubKit
import SwiftUI

// Where a press's line goes when no row or form holds the control that sent it (P4 MA28): a press from the toolbar, a
// context menu, a menu, or a setting applied as it changed. One strip under the page; a done line fades after six
// seconds, a refusal or a line meant to stay keeps until it is closed, and its words can be selected.
// The progress of a press shows in its own control, never here.

@MainActor @Observable final class PressBarModel {
  struct Line: Identifiable, Equatable {
    let id = UUID()
    let said: String
    /// A refusal or a line that stays: shown with a warning symbol and a close button.
    let stays: Bool
    let refused: Bool
  }

  private(set) var line: Line?

  func show(_ notice: Notice) { line = Line(said: notice.said, stays: notice.stays || notice.refused, refused: notice.refused) }
  func close() { line = nil }
}

struct PressBar: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    if let line = app.bar.line {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Image(systemName: line.refused ? "exclamationmark.triangle.fill" : "info.circle")
          .foregroundStyle(line.refused ? Color.orange : Color.secondary)
        Text(markdown: line.said)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
        if line.stays {
          Button { app.bar.close() } label: { Label(Lines.macClose, systemImage: "xmark") }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .help(Lines.macClose)
        }
      }
      .font(.callout)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(.bar)
      .overlay(alignment: .top) { Divider() }
      .task(id: line.id) {
        guard !line.stays else { return }
        try? await Task.sleep(for: .seconds(6))
        if app.bar.line?.id == line.id { withAnimation { app.bar.close() } }
      }
    }
  }
}
