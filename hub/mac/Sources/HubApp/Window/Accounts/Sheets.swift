import AppKit
import HubKit
import SwiftUI

// The sheets Accounts and People open (MA15 MA24): a Board form filled in and sent whole, a value shown once, a value
// changed, and a plan's login followed from its first press to signed in. What a person types for a secret, a key or a
// login's code lives in the sheet alone and goes with its one press: no draft, page or line keeps it.

/// A Board form's inputs as the Mac draws them, each kept as a draft of its page until the form is sent.
struct DraftFields: View {
  let model: PageModel
  let form: BoardForm

  var body: some View {
    ForEach(form.inputs) { DraftField(model: model, form: form, input: $0) }
  }
}

struct DraftField: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input

  private var values: Binding<[String]> {
    Binding(get: { model.drafts.value(input, in: form) }, set: { model.drafts.set(input, in: form, to: $0) })
  }
  private var text: Binding<String> {
    Binding(get: { values.wrappedValue.first ?? "" }, set: { values.wrappedValue = [$0] })
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      control
      SaidLine(model: model, source: "form:\(form.id)/\(input.name)")
    }
    .help(input.tip ?? input.help ?? "")
  }

  @ViewBuilder private var control: some View {
    switch input.kind {
    case .choice:
      Picker(selection: text) { choices } label: { Text(verbatim: input.label) }
    case .segmented:
      Picker(selection: text) { choices } label: { Text(verbatim: input.label) }.pickerStyle(.segmented)
    case .switch:
      Toggle(isOn: Binding(get: { !values.wrappedValue.isEmpty }, set: { values.wrappedValue = $0 ? ["on"] : [] })) { Text(verbatim: input.label) }
    case .checks:
      LabeledContent {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(input.choices, id: \.value) { c in
            Toggle(isOn: Binding(get: { values.wrappedValue.contains(c.value) }, set: { on in
              values.wrappedValue = input.choices.map(\.value).filter { $0 == c.value ? on : values.wrappedValue.contains($0) }
            })) { Text(verbatim: c.shown) }
            .toggleStyle(.checkbox)
          }
        }
      } label: {
        Text(verbatim: input.label)
      }
    case .textarea:
      LabeledContent {
        TextEditor(text: text).font(.body.monospaced()).frame(minHeight: 90)
      } label: {
        Text(verbatim: input.label)
      }
    case .number:
      LabeledContent {
        HStack(spacing: 6) {
          TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
            .labelsHidden().multilineTextAlignment(.trailing).frame(width: 70)
          if let unit = input.unit { Text(verbatim: unit).foregroundStyle(.secondary) }
        }
      } label: {
        Text(verbatim: input.label)
      }
    case .text:
      TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
    case .secret:
      SecureField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
    case .unsupported:
      Button { app.openInBrowser(model.path) } label: { Label(Lines.macOpenInBrowser, systemImage: "arrow.up.forward.square") }
    }
  }

  private var choices: some View {
    ForEach(input.choices, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
  }
}

/// A Board form in a sheet: its inputs, its line once sent, and its press. The sheet closes once the Board takes it.
struct FormSheet<Extra: View>: View {
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let form: BoardForm
  var title: String? = nil
  @ViewBuilder var extra: () -> Extra

  private var source: String { "form:" + form.id }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Form {
        Section {
          DraftFields(model: model, form: form)
        } header: {
          Text(verbatim: title ?? form.title)
        } footer: {
          if let about = form.about { QuietLine(text: about) }
        }
        ForEach(form.lines, id: \.self) { QuietLine(text: $0) }
        extra()
        SaidLine(model: model, source: source)
      }
      .formStyle(.grouped)
      HStack {
        Spacer()
        Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }
          .keyboardShortcut(.cancelAction)
        if let submit = model.drafts.submit(form) {
          PressButton(action: submit, model: model, source: source, form: source)
            .keyboardShortcut(.defaultAction)
        }
      }
      .padding()
    }
    .frame(width: 480)
    .onChange(of: model.said[source]) { _, notice in
      if notice?.code == .done { dismiss() }
    }
  }
}

extension FormSheet where Extra == EmptyView {
  init(model: PageModel, form: BoardForm, title: String? = nil) {
    self.init(model: model, form: form, title: title) { EmptyView() }
  }
}

/// Buttons along a sheet's foot.
private struct SheetFoot<Content: View>: View {
  @ViewBuilder var content: () -> Content
  var body: some View {
    HStack { Spacer(); content() }.padding()
  }
}

/// A value the Board shows once (MA15 SE13): asked for with its own press when the sheet opens, held only in the sheet,
/// gone when it closes. The answer goes to no page, draft or line.
struct ShowOnceSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let action: Action
  let what: String
  @State private var value: String?
  @State private var failed: String?

  init(action: Action, what: String, value: String? = nil) {
    self.action = action
    self.what = what
    // A value given here is a picture's: no press is sent.
    _value = State(initialValue: value)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(verbatim: Lines.macValueOf(what: what)).font(.headline)
      if let value {
        Text(verbatim: value)
          .font(.body.monospaced())
          .textSelection(.enabled)
          .padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(.background.secondary, in: .rect(cornerRadius: 6))
      } else if let failed {
        NoticeLine(notice: Notice(code: .invalid, said: failed, stays: true))
      } else {
        ProgressView().controlSize(.small)
      }
      HStack {
        Spacer()
        Button { if let value { Copy.put(value) } } label: { Text(verbatim: Lines.macCopy) }
          .disabled(value == nil)
        Button { dismiss() } label: { Text(verbatim: Lines.macDone) }
          .keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: 440)
    .task { await ask() }
    .onDisappear { value = nil }
  }

  private func ask() async {
    guard value == nil, let client = app.client, app.begin(action, on: client.address) else { return }
    let pressed = await client.press(action)
    app.end(action, on: client.address)
    switch pressed {
    case .answer(.page(.keys(let v))):
      if let shown = v.shown { value = shown.value } else { failed = v.base.notice?.said ?? Lines.macPressNoAnswer }
    case .answer(.error(_, let words)): failed = words
    case .answer(.said(let notice)): failed = notice.said
    default: failed = Lines.macPressNoAnswer
    }
  }
}

/// A value changed or set: typed hidden, sent with the form's own fields, held in the sheet alone.
struct SecretSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let form: BoardForm
  /// The input that carries the value.
  var input = "value"
  @State private var value = ""

  private var source: String { "secret:" + form.id }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Form {
        Section {
          SecureField(text: $value) { Text(verbatim: form.inputs.first { $0.name == input }?.label ?? input) }
        } header: {
          Text(verbatim: form.title)
        }
        SaidLine(model: model, source: source)
      }
      .formStyle(.grouped)
      SheetFoot {
        Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }
          .keyboardShortcut(.cancelAction)
        if let submit = form.submit {
          PressButton(action: submit.with(input, value), model: model, source: source)
            .keyboardShortcut(.defaultAction)
            .disabled(value.isEmpty)
        }
      }
    }
    .frame(width: 440)
    .onChange(of: model.said[source]) { _, notice in
      // The done line outlives the sheet in the press bar.
      guard let notice, notice.code == .done else { return }
      model.dismiss(source)
      app.bar.show(notice)
      dismiss()
    }
    .onDisappear { value = "" }
  }
}

extension Action {
  /// The press with one field set to what was typed in a sheet.
  func with(_ name: String, _ value: String) -> Action {
    var a = self
    a.fields[name] = [value]
    return a
  }
}

/// A plan's login on one machine, followed from Log in to signed in (LG03 LG06 LG09): the sign-in page to open once the
/// machine has it, Claude's code to paste or Codex's code to type there, and Cancel. The provider's page is read again
/// every 3 seconds while a sign-in is on its way.
struct LoginSheet: View {
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let login: String
  @State private var code = ""

  var body: some View {
    let view: ProviderView? = if case .provider(let v)? = model.view { v } else { nil }
    let row = view?.logins.first { $0.id == login }
    VStack(alignment: .leading, spacing: 12) {
      Text(verbatim: [view?.name, row?.machine].compactMap { $0 }.joined(separator: " · ")).font(.headline)
      if let row {
        StateMark(state: row.pending == nil ? row.state : .on, line: row.line)
        if let failed = row.failed { QuietLine(text: failed) }
        if let p = row.pending { pending(p) }
      }
      SaidLine(model: model, source: login + "/code")
      SaidLine(model: model, source: login + "/cancel")
      HStack {
        Spacer()
        if let cancel = row?.pending?.cancel {
          PressButton(action: cancel, model: model, source: login + "/cancel")
        }
        Button { dismiss() } label: { Text(verbatim: row?.pending == nil ? Lines.macDone : Lines.macClose) }
          .keyboardShortcut(row?.pending == nil ? .defaultAction : .cancelAction)
      }
    }
    .padding(20)
    .frame(width: 460)
    .readsAgain(model)
    .onDisappear { code = "" }
  }

  @ViewBuilder private func pending(_ p: ProviderLogin.Pending) -> some View {
    if let link = p.link, let url = URL(string: link) {
      Button { NSWorkspace.shared.open(url) } label: { Label(Lines.macOpenSignIn, systemImage: "arrow.up.forward.square") }
        .buttonStyle(.borderedProminent)
      if let line = p.codeLine { Text(markdown: line).textSelection(.enabled) }
      if let form = p.codeForm, let submit = form.submit {
        HStack {
          TextField(text: $code) { Text(verbatim: form.title) }
          PressButton(action: submit.with("code", code), model: model, source: login + "/code")
            .disabled(code.isEmpty)
        }
      }
    } else if !p.checking {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(verbatim: Lines.macSignInWaits).foregroundStyle(.secondary)
      }
    }
  }
}
