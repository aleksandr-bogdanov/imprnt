import AppKit
import HubKit
import SwiftUI

// The pieces every page is drawn with: a press with its progress and its line beside it (MA28), a link that says
// where it opens (MA24), a state said in words beside its symbol (MA13), and Copy on every row (MA27).

extension Color {
  /// The Board's one accent, its teal, in light and dark (MA13).
  static let board = Color(nsColor: NSColor(name: nil) { appearance in
    appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      ? NSColor(srgbRed: 0x60 / 255, green: 0xba / 255, blue: 0xba / 255, alpha: 1)
      : NSColor(srgbRed: 0x0f / 255, green: 0x99 / 255, blue: 0x99 / 255, alpha: 1)
  })
}

/// A state as a symbol and its words, never by colour alone (MA13).
struct StateMark: View {
  let state: BoardState?
  let line: String?

  var body: some View {
    HStack(spacing: 5) {
      Image(systemName: Self.symbol(state))
        .foregroundStyle(Self.tint(state))
        .imageScale(.small)
      if let line, !line.isEmpty { Text(verbatim: line).foregroundStyle(.secondary) }
    }
  }

  static func symbol(_ state: BoardState?) -> String {
    switch state {
    case .ok?: "checkmark.circle.fill"
    case .bad?: "exclamationmark.triangle.fill"
    case .on?: "circle.dotted.circle"
    case .idle?, nil: "circle"
    }
  }

  static func tint(_ state: BoardState?) -> Color {
    switch state {
    case .ok?: .green
    case .bad?: .orange
    case .on?: Color.board
    case .idle?, nil: .secondary
    }
  }
}

/// One control the Board offers: a press, a link to a page in the app or in the browser, or one this app does not
/// know, which opens its Board page in the browser.
struct ControlButton: View {
  @Environment(AppModel.self) private var app
  let control: Control
  let model: PageModel
  /// What the control's line is kept under: its item and its own id.
  let source: String
  var form: String? = nil

  var body: some View {
    switch control {
    case .press(let action):
      PressButton(action: action, model: model, source: source, form: form)
    case .link(let link):
      Button {
        // A link to the page shown, as a chat's Read again, reads it again in place.
        if !link.browser, link.path == PageModel.page(model.path) { Task { await model.read() } }
        else { app.open(link.path, browser: link.browser) }
      } label: {
        if link.browser {
          Label(link.label, systemImage: "arrow.up.forward.square")
        } else {
          Text(verbatim: link.label)
        }
      }
      .help(link.browser ? Lines.macOpensInBrowser : link.label)
    case .unsupported(_, let label, let path):
      Button {
        app.openInBrowser(path)
      } label: {
        Label(label, systemImage: "arrow.up.forward.square")
      }
      .help(Lines.macOpensInBrowser)
    }
  }
}

/// A link drawn as the Board draws one: in its teal, never the system's blue.
struct BoardLinkStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { Drawn(configuration: configuration) }

  private struct Drawn: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    var body: some View {
      configuration.label
        .foregroundStyle(enabled ? Color.board : Color.secondary)
        .underline(hovering && enabled)
        .opacity(configuration.isPressed ? 0.6 : 1)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
  }
}

/// A press: its progress shown in place while the Board answers, pressed once, a yes asked first when the Board asks
/// one (MA14 MA28).
struct PressButton: View {
  @Environment(AppModel.self) private var app
  let action: Action
  let model: PageModel
  let source: String
  var form: String? = nil

  var body: some View {
    let busy = model.pressing.contains(source)
    styled(
      Button(role: action.style == .danger ? .destructive : nil) {
        if action.confirm != nil { model.asking = Asking(action: action, source: source, form: form) }
        else { Task { await model.press(action, source: source, form: form) } }
      } label: {
        Text(verbatim: action.label)
          .opacity(busy ? 0 : 1)
          .overlay { if busy { ProgressView().controlSize(.small) } }
      }
    )
    .disabled(busy || action.disabled || !app.confirmed || app.pressing(action))
  }

  @ViewBuilder private func styled(_ button: some View) -> some View {
    switch action.style {
    case .primary: button.buttonStyle(.borderedProminent)
    case .quiet: button.buttonStyle(.borderless)
    case .danger, .default: button.buttonStyle(.bordered)
    }
  }
}

/// A press waiting for its yes.
struct Asking: Identifiable {
  let action: Action
  let source: String
  let form: String?
  var id: String { source }
}

/// The confirmation a page shows for the press waiting for its yes, worded as the Board's (MA14).
struct AskFirst: ViewModifier {
  @Bindable var model: PageModel

  func body(content: Content) -> some View {
    content.confirmationDialog(
      model.asking?.action.confirm ?? "",
      isPresented: Binding(get: { model.asking != nil }, set: { if !$0 { model.asking = nil } }),
      presenting: model.asking
    ) { asking in
      Button(role: asking.action.style == .danger ? .destructive : nil) {
        Task { await model.press(asking.action, source: asking.source, form: asking.form) }
      } label: {
        Text(verbatim: asking.action.label)
      }
      Button(role: .cancel) {} label: { Text(verbatim: Lines.macCancel) }
    }
  }
}

/// A row of controls, and under them the line any of them got back.
struct ControlsRow: View {
  let controls: [Control]
  let owner: String
  let model: PageModel

  var body: some View {
    if !controls.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 8) {
          ForEach(controls) { c in
            ControlButton(control: c, model: model, source: owner + "/" + c.id)
          }
        }
        ForEach(controls) { c in
          SaidLine(model: model, source: owner + "/" + c.id)
        }
      }
    }
  }
}

/// The line a press got back, beside what sent it: a done line fades, a refusal stays (MA28).
struct SaidLine: View {
  let model: PageModel
  let source: String

  var body: some View {
    if let notice = model.said[source] {
      NoticeLine(notice: notice)
        .task(id: notice) {
          guard notice.code == .done, !notice.stays else { return }
          try? await Task.sleep(for: .seconds(6))
          model.dismiss(source)
        }
    }
  }
}

struct NoticeLine: View {
  let notice: Notice

  var body: some View {
    Label {
      Text(markdown: notice.said)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    } icon: {
      Image(systemName: symbol).foregroundStyle(tint)
    }
    .font(.callout)
  }

  private var symbol: String {
    switch notice.code {
    case .done: "checkmark.circle.fill"
    case .said: "info.circle.fill"
    case .stale, .invalid: "exclamationmark.circle.fill"
    }
  }

  private var tint: Color {
    switch notice.code {
    case .done: .green
    case .said: .secondary
    case .stale, .invalid: .red
    }
  }
}

extension Text {
  /// A Board line with its bold, code and links kept: the Board words lines in a small markdown.
  init(markdown: String) {
    if let a = try? AttributedString(markdown: markdown, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
      self.init(a)
    } else {
      self.init(verbatim: markdown)
    }
  }
}

/// Copy, for every row's context menu (MA27).
struct CopyButton: View {
  let text: String
  var body: some View {
    Button {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    } label: {
      Label(Lines.macCopy, systemImage: "doc.on.doc")
    }
  }
}

/// The presses and links of a row, in its context menu, then Copy (MA27).
struct RowMenu: View {
  @Environment(AppModel.self) private var app
  let controls: [Control]
  let owner: String
  let model: PageModel
  let copy: String

  var body: some View {
    ForEach(controls) { c in
      switch c {
      case .press(let a):
        Button {
          if a.confirm != nil { model.asking = Asking(action: a, source: owner + "/" + a.id, form: nil) }
          else { Task { await model.press(a, source: owner + "/" + a.id) } }
        } label: {
          Text(verbatim: a.label)
        }
        .disabled(a.disabled || !app.confirmed || model.pressing.contains(owner + "/" + a.id) || app.pressing(a))
      case .link(let l):
        Button { app.open(l.path, browser: l.browser) } label: { Text(verbatim: l.label) }
      case .unsupported(_, let label, let path):
        Button { app.openInBrowser(path) } label: { Text(verbatim: label) }
      }
    }
    if !controls.isEmpty { Divider() }
    CopyButton(text: copy)
  }
}

/// A title with its count, for a section header.
struct Heading: View {
  let title: String
  var count: Int = 0

  var body: some View {
    HStack(spacing: 6) {
      Text(verbatim: title)
      if count > 0 {
        Text(verbatim: String(count))
          .font(.caption.weight(.semibold).monospacedDigit())
          .padding(.horizontal, 6)
          .padding(.vertical, 1)
          .background(.quaternary, in: Capsule())
      }
    }
  }
}

/// A Board line shown quietly: an empty list's line, a line that could not be read.
struct QuietLine: View {
  let text: String?
  var body: some View {
    if let text, !text.isEmpty {
      Text(markdown: text)
        .foregroundStyle(.secondary)
        .textSelection(.enabled)
    }
  }
}
