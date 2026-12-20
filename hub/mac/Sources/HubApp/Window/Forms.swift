import AppKit
import HubKit
import SwiftUI

// A Board form drawn natively: each input as the Mac draws its kind, what was typed and not saved marked so and kept
// across every read again (MA12), a refusal about one field under that field, any other line under the form (MA28).

struct FormSection: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm

  private var key: String { "form:" + form.id }

  var body: some View {
    Section {
      if let about = form.about { QuietLine(text: about).font(.callout) }
      ForEach(Array(form.lines.enumerated()), id: \.offset) { Text(markdown: $0.element).textSelection(.enabled) }
      ForEach(form.inputs) { input in
        InputRow(model: model, form: form, input: input, formKey: key)
      }
      if !form.pick, let submit = form.submit {
        HStack {
          if model.drafts.editing(form) { NotSavedMark() }
          Spacer()
          let busy = model.pressing.contains(key)
          Button {
            if let action = model.drafts.submit(form) {
              if action.confirm != nil { model.asking = Asking(action: action, source: key, form: key) }
              else { Task { await model.press(action, source: key, form: key) } }
            }
          } label: {
            Text(verbatim: submit.label)
              .opacity(busy ? 0 : 1)
              .overlay { if busy { ProgressView().controlSize(.small) } }
          }
          .buttonStyle(.borderedProminent)
          // Return saves the form typed in last, and only that one.
          .keyboardShortcut(model.drafts.editing(form) && model.drafts.last == form.id ? .defaultAction : nil)
          .disabled(busy || submit.disabled || !app.confirmed)
        }
      }
      SaidLine(model: model, source: key)
    } header: {
      Text(verbatim: form.title)
    }
  }
}

/// What was typed and not saved: the words beside the dot the Mac marks an unsaved document with.
struct NotSavedMark: View {
  var body: some View {
    Label { Text(verbatim: Lines.macNotSaved) } icon: { Image(systemName: "circle.fill").imageScale(.small) }
      .font(.caption)
      .foregroundStyle(.orange)
  }
}

struct InputRow: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input
  let formKey: String

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      control
      if let typed = input.typed { Text(verbatim: typed).font(.caption).foregroundStyle(.orange).textSelection(.enabled) }
      if let help = input.help { Text(markdown: help).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
      if model.drafts.changed(input, in: form) {
        NotSavedMark()
      }
      SaidLine(model: model, source: formKey + "/" + input.name)
    }
  }

  private var values: Binding<[String]> {
    Binding(get: { model.drafts.value(input, in: form) }, set: { model.drafts.set(input, in: form, to: $0) })
  }

  private var text: Binding<String> {
    Binding(get: { values.wrappedValue.first ?? "" }, set: { values.wrappedValue = [$0] })
  }

  @ViewBuilder private var control: some View {
    switch input.kind {
    case .text where !input.suggestions.isEmpty:
      LabeledContent {
        ComboBox(text: text, suggestions: input.suggestions, placeholder: input.placeholder ?? "")
          .frame(minWidth: 140, maxWidth: 240)
      } label: {
        Text(verbatim: input.label)
      }
    case .text:
      TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
    case .number:
      LabeledContent {
        HStack(spacing: 6) {
          TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
            .labelsHidden()
            .multilineTextAlignment(.trailing)
            .frame(width: 90)
          if let unit = input.unit { Text(verbatim: unit).foregroundStyle(.secondary) }
        }
      } label: {
        Text(verbatim: input.label)
      }
    case .choice:
      Picker(selection: text) {
        ForEach(input.choices, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
      } label: {
        Text(verbatim: input.label)
      }
      .pickerStyle(.menu)
    case .segmented:
      // Segments while their words fit beside each other; a menu of the same choices where they do not.
      VStack(alignment: .leading, spacing: 6) {
        if input.label != form.title { Text(verbatim: input.label) }
        ViewThatFits(in: .horizontal) {
          segments.pickerStyle(.segmented).labelsHidden().fixedSize()
          segments.pickerStyle(.menu).labelsHidden().fixedSize()
        }
      }
      .disabled(form.pick && (model.pressing.contains(formKey) || !app.confirmed))
    case .switch:
      Toggle(isOn: Binding(get: { !values.wrappedValue.isEmpty }, set: { values.wrappedValue = $0 ? ["on"] : [] })) {
        Text(verbatim: input.label)
      }
      .toggleStyle(.switch)
    case .textarea:
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: input.label)
        TextEditor(text: text)
          .font(.body)
          .frame(minHeight: 70)
      }
    case .unsupported:
      LabeledContent {
        Button { app.openInBrowser(model.path) } label: { Label(Lines.macOpenInBrowser, systemImage: "arrow.up.forward.square") }
          .help(Lines.macOpensInBrowser)
      } label: {
        Text(verbatim: input.label)
      }
    }
  }

  private var segments: some View {
    Picker(selection: Binding(get: { text.wrappedValue }, set: { pick($0) })) {
      ForEach(input.choices, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
    } label: {
      Text(verbatim: input.label)
    }
  }

  /// A choice of a form sent as it is picked: the press goes at once, with no Save button.
  private func pick(_ value: String) {
    text.wrappedValue = value
    guard form.pick, let action = model.drafts.submit(form) else { return }
    Task { await model.press(action, source: formKey, form: formKey) }
  }
}

/// A text field that offers values, any of which may be typed over: the Mac's own combo box.
struct ComboBox: NSViewRepresentable {
  @Binding var text: String
  let suggestions: [Choice]
  let placeholder: String
  /// Return, or a pick from the list: the value is meant, not only typed.
  var onCommit: (() -> Void)? = nil

  func makeNSView(context: Context) -> NSComboBox {
    let box = NSComboBox()
    box.target = context.coordinator
    box.action = #selector(Coordinator.commit(_:))
    // Leaving the field keeps what was typed, unsent (P3).
    box.cell?.sendsActionOnEndEditing = false
    box.usesDataSource = false
    box.completes = true
    box.isButtonBordered = true
    box.delegate = context.coordinator
    box.placeholderString = placeholder
    return box
  }

  func updateNSView(_ box: NSComboBox, context: Context) {
    context.coordinator.parent = self
    let shown = suggestions.map(\.value)
    if box.objectValues as? [String] != shown {
      box.removeAllItems()
      box.addItems(withObjectValues: shown)
    }
    // Never write over what the person is typing.
    if box.currentEditor() == nil, box.stringValue != text { box.stringValue = text }
    box.toolTip = suggestions.compactMap { s in s.label.map { "\(s.value): \($0)" } }.joined(separator: "\n")
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  final class Coordinator: NSObject, NSComboBoxDelegate {
    var parent: ComboBox
    init(_ parent: ComboBox) { self.parent = parent }

    func controlTextDidChange(_ note: Foundation.Notification) {
      guard let box = note.object as? NSComboBox else { return }
      parent.text = box.stringValue
    }

    @MainActor @objc func commit(_ box: NSComboBox) {
      parent.text = box.stringValue
      parent.onCommit?()
    }

    func comboBoxSelectionDidChange(_ note: Foundation.Notification) {
      guard let box = note.object as? NSComboBox, box.indexOfSelectedItem >= 0,
            let value = box.itemObjectValue(at: box.indexOfSelectedItem) as? String else { return }
      parent.text = value
    }
  }
}
