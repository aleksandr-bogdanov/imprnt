import HubKit
import SwiftUI

// A setting applied as it is changed, with no Save button (P3 MA12 MA28), for a Board form the API marks `apply`:
//
//   Section { ForEach(form.inputs) { ApplyRow(model: model, form: form, input: $0) } }
//
// - A choice (switch, picker, segments) applies when picked; a typed value applies on Return. A field left with Tab
//   or a click keeps what was typed, marked not saved.
// - Each apply sends the whole form, this one change and every other input as the Board has it, with the version it
//   was read with (Drafts.submit(_:only:)), so the Board reads no absent switch as off and a value typed elsewhere in
//   the form and not applied stays unsent. Once taken, only this input's draft goes.
// - While it runs, a small spinner stands at the control's trailing edge and the rest of its form is disabled.
// - A refusal shows under the control in the Board's words; a choice goes back to the saved value, a typed value
//   stays. A stale refusal offers Save Again, with the value the Board has now beside it. Nothing is re-sent by itself.
// - A done line goes to the press bar: the control itself already shows the new value.
// - A Hub setting that differs from its default shows its name in bold, with Reset to Default in its menu, as Xcode's
//   build settings do.
// - In a form saved as one with its own Save (a preset's card, P3's exception), `applies` is false: a change is only
//   kept as typed, and the form's Save sends it.

struct ApplyRow: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input
  var applies = true

  private var formKey: String { "form:" + form.id }
  private var source: String { formKey + "/" + input.name }
  private var picks: Bool { [.choice, .segmented, .switch, .checks].contains(input.kind) }

  var body: some View {
    let busy = model.pressing.contains(source)
    let formBusy = model.pressing.contains { $0 == formKey || $0.hasPrefix(formKey + "/") }
    let notice = model.said[source]
    VStack(alignment: .leading, spacing: 4) {
      LabeledContent {
        HStack(spacing: 6) {
          control
            .labelsHidden()
            .disabled(formBusy || !app.confirmed)
          if busy { ProgressView().controlSize(.small) }
        }
      } label: {
        Text(verbatim: input.label).fontWeight(input.differs ? .semibold : nil)
      }
      .help(input.tip ?? input.help ?? "")
      .contextMenu {
        if input.differs, applies {
          Button { reset() } label: { Text(verbatim: Lines.macResetToDefault) }
            .disabled(formBusy || !app.confirmed)
        }
      }
      if let notice, notice.code == .stale {
        Stale(now: boardValue) {
          model.drafts.rebase(form.id)
          model.dismiss(source)
          send()
        }
      } else if let notice, notice.refused {
        NoticeLine(notice: notice)
      } else if !picks, !busy, model.drafts.changed(input, in: form) {
        NotSavedMark()
      }
    }
  }

  // MARK: - The control, by the input's kind

  private var values: Binding<[String]> {
    Binding(get: { model.drafts.value(input, in: form) }, set: { model.drafts.set(input, in: form, to: $0) })
  }

  private var text: Binding<String> {
    Binding(get: { values.wrappedValue.first ?? "" }, set: { values.wrappedValue = [$0] })
  }

  /// A pick: kept as typed, then sent at once.
  private var picked: Binding<String> {
    Binding(get: { text.wrappedValue }, set: { text.wrappedValue = $0; send() })
  }

  @ViewBuilder private var control: some View {
    switch input.kind {
    case .switch:
      Toggle(isOn: Binding(get: { !values.wrappedValue.isEmpty }, set: { values.wrappedValue = $0 ? ["on"] : []; send() })) {
        Text(verbatim: input.label)
      }
      .toggleStyle(.switch)
    case .choice:
      // As wide as the row leaves it, so a long choice is cut short rather than drawn past the form's edge.
      Picker(selection: picked) { choices } label: { Text(verbatim: input.label) }
        .pickerStyle(.menu)
    case .segmented:
      Picker(selection: picked) { choices } label: { Text(verbatim: input.label) }
        .pickerStyle(.segmented)
        .fixedSize()
    case .text where !input.suggestions.isEmpty:
      ComboBox(text: text, suggestions: input.suggestions, placeholder: input.placeholder ?? "", onCommit: send)
        .frame(minWidth: 140, maxWidth: 240)
    case .number:
      HStack(spacing: 6) {
        field.multilineTextAlignment(.trailing).frame(width: 70)
        if let unit = input.unit { Text(verbatim: unit).foregroundStyle(.secondary) }
      }
    case .checks:
      VStack(alignment: .trailing, spacing: 2) {
        ForEach(input.choices, id: \.value) { choice in
          // The control's labels are hidden for the row's own, so each box says its choice beside it.
          HStack(spacing: 6) {
            Text(verbatim: choice.shown)
            Toggle(isOn: Binding(get: { values.wrappedValue.contains(choice.value) }, set: { on in
              let kept = values.wrappedValue.filter { $0 != choice.value }
              values.wrappedValue = on ? input.choices.map(\.value).filter { kept.contains($0) || $0 == choice.value } : kept
              send()
            })) { Text(verbatim: choice.shown) }
            .toggleStyle(.checkbox)
          }
        }
      }
    case .secret:
      SecureField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
        .onSubmit(send)
    case .text, .textarea:
      field
    case .unsupported:
      Button { app.openInBrowser(model.path) } label: { Label(Lines.macOpenInBrowser, systemImage: "arrow.up.forward.square") }
    }
  }

  private var choices: some View {
    ForEach(input.choices, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
  }

  private var field: some View {
    TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
      .onSubmit(send)
  }

  /// The value the Board holds now, as its choices word it.
  private var boardValue: String {
    let shown = input.value.map { v in input.choices.first { $0.value == v }?.shown ?? v }.joined(separator: ", ")
    return [shown, input.unit].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
  }

  // MARK: - Applying

  /// Sends the whole form with this change. A choice the Board marks with a question asks it first, and a no puts
  /// the saved value back.
  private func send() {
    guard applies, var action = model.drafts.submit(form, only: input) else { return }
    let choice = input.choices.first { $0.value == model.drafts.value(input, in: form).first }
    if model.drafts.changed(input, in: form), let ask = choice?.confirm { action.confirm = ask }
    let after = { @MainActor in settle() }
    if action.confirm != nil {
      model.asking = Asking(action: action, source: source, form: formKey, input: input.name, then: after, cancel: { @MainActor in
        model.drafts.discard(input, in: form)
      })
    } else {
      Task {
        await model.press(action, source: source, form: formKey, input: input.name)
        after()
      }
    }
  }

  /// Reset to Default: the default as this input sends it, applied as any change is.
  private func reset() {
    model.drafts.set(input, in: form, to: input.defaultSent)
    send()
  }

  /// After the Board's answer: a done line to the press bar, a refused pick back to the saved value.
  private func settle() {
    guard let notice = model.said[source] else { return }
    if !notice.refused {
      app.bar.show(notice)
      model.dismiss(source)
    } else if picks, notice.code == .invalid {
      model.drafts.discard(input, in: form)
    }
  }
}

/// A setting someone else changed first: what was typed stays, the Board's value beside it, and Save Again.
private struct Stale: View {
  let now: String
  let again: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Label {
        Text(verbatim: Lines.macNotSavedElsewhere)
      } icon: {
        Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
      }
      .font(.callout)
      HStack {
        Text(verbatim: Lines.macNowValue(value: now)).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
        Spacer()
        Button(action: again) { Text(verbatim: Lines.macSaveAgain) }
          .controlSize(.small)
      }
    }
  }
}
