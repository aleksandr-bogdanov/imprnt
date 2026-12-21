import AppKit
import HubKit
import SwiftUI

// A value the Board shows once (MA15 SE13 BK40): a secret's value, or the recovery file with the two archive keys it
// holds. Asked for with its own press when the sheet opens, held only in the sheet, gone when it closes; the answer
// goes to no page, draft or line. The recovery file also offers Save, as the file it is.

/// What a show-once press answered with.
struct ShownOnce: Equatable {
  var title: String?
  var line: String?
  var value: String
  /// Lines of their own under the value, each with its name: the recovery file's two keys.
  var parts: [(name: String, value: String)] = []
  /// The name Save offers, for a value that is a file.
  var file: String?

  static func == (a: ShownOnce, b: ShownOnce) -> Bool { a.value == b.value }

  /// The value in a press's answer: a secret's on Accounts, the recovery file on Backup; nil with no value in it.
  static func of(_ page: Page) -> ShownOnce? {
    switch page {
    case .keys(let v): return v.shown.map { ShownOnce(value: $0.value) }
    case .backup(let v):
      guard let r = v.recovery else { return nil }
      let names = ["notes": Lines.secretBackupKeyNotesName, "chats": Lines.secretBackupKeyChatsName]
      return ShownOnce(title: r.title, line: r.line, value: r.text, parts: r.keys.map { (names[$0.archive] ?? $0.archive, $0.value) }, file: Lines.macRecoveryFileName)
    default: return nil
    }
  }
}

struct ShowOnceSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let action: Action
  /// The sheet's title before the answer: the value's name as it stands alone (SE12).
  let title: String?
  @State private var shown: ShownOnce?
  @State private var failed: String?

  init(action: Action, title: String? = nil, shown: ShownOnce? = nil) {
    self.action = action
    self.title = title
    // A value given here is a picture's, or one a press elsewhere answered with: no press is sent.
    _shown = State(initialValue: shown)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let heading = shown?.title ?? title { Text(verbatim: heading).font(.headline) }
      if let shown {
        ShownOnceBody(shown: shown)
      } else if let failed {
        NoticeLine(notice: Notice(code: .invalid, said: failed, stays: true))
      } else {
        ProgressView().controlSize(.small)
      }
      HStack {
        Spacer()
        if let file = shown?.file, let value = shown?.value {
          Button { save(value, as: file) } label: { Text(verbatim: Lines.macSave) }
        }
        Button { if let shown { Copy.put(shown.value) } } label: { Text(verbatim: Lines.macCopy) }
          .disabled(shown == nil)
        Button { dismiss() } label: { Text(verbatim: Lines.macDone) }
          .keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: shown?.file == nil ? 440 : 600)
    .task { await ask() }
    .onDisappear { shown = nil }
  }

  private func ask() async {
    guard shown == nil, let client = app.client, app.begin(action, on: client.address) else { return }
    let pressed = await client.press(action)
    app.end(action, on: client.address)
    switch pressed {
    case .answer(.page(let page)):
      if let value = ShownOnce.of(page) { shown = value } else { failed = page.base.notice?.said ?? Lines.macPressNoAnswer }
    case .answer(.error(_, let words)): failed = words
    case .answer(.said(let notice)): failed = notice.said
    default: failed = Lines.macPressNoAnswer
    }
  }

  private func save(_ value: String, as file: String) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = file
    guard panel.runModal() == .OK, let url = panel.url else { return }
    try? value.write(to: url, atomically: true, encoding: .utf8)
  }
}

/// The value as shown: its line, the value selectable, and each of its parts on a line of its own.
struct ShownOnceBody: View {
  let shown: ShownOnce

  var body: some View {
    if let line = shown.line { Text(markdown: line).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    if shown.file != nil {
      ReadOnlyText(text: shown.value, monospaced: true).frame(height: 200).border(.separator)
    } else {
      Text(verbatim: shown.value)
        .font(.body.monospaced())
        .textSelection(.enabled)
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background.secondary, in: .rect(cornerRadius: 6))
    }
    if !shown.parts.isEmpty {
      Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 6) {
        ForEach(shown.parts, id: \.name) { part in
          GridRow {
            Text(verbatim: part.name).foregroundStyle(.secondary)
            Text(verbatim: part.value).font(.body.monospaced()).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
            CopyButton(text: part.value).buttonStyle(.borderless)
          }
        }
      }
    }
  }
}
