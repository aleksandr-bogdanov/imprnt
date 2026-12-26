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
        // Typed as text, so a press of the sheet's button sends what is in the field even before it is left.
        TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
          .labelsHidden()
      } label: {
        Text(verbatim: input.label)
        if let unit = input.unit(beside: text.wrappedValue) { Text(verbatim: unit) }
      }
    case .text:
      TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) {
        Text(verbatim: input.label)
        if input.explained, let help = input.help { Text(verbatim: help) }
      }
    case .secret:
      SecureField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
    case .time:
      TimeField(label: input.label, text: text)
    case .modes, .unsupported:
      Button { app.openInBrowser(model.path) } label: { Label(Lines.macOpenInBrowser, systemImage: "arrow.up.forward.square") }
    }
  }

  private var choices: some View { GroupedChoices(choices: input.choices) }
}

/// A menu's choices, those of a group under its name.
struct GroupedChoices: View {
  let choices: [Choice]

  var body: some View {
    ForEach(choices.filter { $0.group == nil }, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
    ForEach(choices.compactMap(\.group).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }, id: \.self) { group in
      Section {
        ForEach(choices.filter { $0.group == group }, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
      } header: {
        Text(verbatim: group)
      }
    }
  }
}

/// A Board form in a sheet: its inputs, its line once sent, and its press. The sheet closes once the Board takes it. An
/// input that does nothing under another's value is left out, and a secret is held in the sheet alone.
struct FormSheet<Extra: View>: View {
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let form: BoardForm
  var title: String? = nil
  @ViewBuilder var extra: () -> Extra
  @State private var secrets: [String: String] = [:]

  private var source: String { "form:" + form.id }
  private var asked: [Input] { form.inputs.filter { i in form.asks(i) { model.drafts.value($0, in: form) } } }
  /// The form's press with the secrets typed, which no draft has.
  private var submit: Action? {
    model.drafts.submit(form).map { a in secrets.reduce(a) { $0.with($1.key, $1.value) } }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Form {
        Section {
          ForEach(asked) { input in
            if let link = input.link {
              Link(destination: link.url) { Label(link.label, systemImage: "arrow.up.forward.square") }.help(Lines.macOpensInBrowser)
            }
            if input.kind == .secret { secret(input) } else { DraftField(model: model, form: form, input: input) }
          }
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
        if let submit {
          PressButton(action: submit, model: model, source: source, form: source)
            .keyboardShortcut(.defaultAction)
            .disabled(asked.contains { $0.kind == .secret && (secrets[$0.name] ?? "").isEmpty })
        }
      }
      .padding()
    }
    .frame(width: 480)
    .onChange(of: model.said[source]) { _, notice in
      if notice?.code == .done { dismiss() }
    }
    .onDisappear { secrets = [:] }
  }

  private func secret(_ input: Input) -> some View {
    SecureField(text: Binding(get: { secrets[input.name] ?? "" }, set: { secrets[input.name] = $0 }), prompt: input.placeholder.map { Text(verbatim: $0) }) {
      Text(verbatim: input.label)
      if let help = input.help { Text(verbatim: help) }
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
  func with(_ name: String, _ value: String) -> Action { with(name, [value]) }
  func with(_ name: String, _ values: [String]) -> Action {
    var a = self
    a.fields[name] = values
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
  /// The form that asked for the code last. Its field stays for as long as the sheet is open, whatever the Board says
  /// meanwhile: the Mac never sees the end of a mouse press in a field taken away under it, and the app hangs.
  @State private var asked: BoardForm?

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
      let form = row?.pending?.codeForm
      if let shown = form ?? asked, let submit = shown.submit {
        HStack {
          TextField(text: $code) { Text(verbatim: shown.title) }
          PressButton(action: submit.with("code", code), model: model, source: login + "/code")
            .disabled(code.isEmpty || form == nil)
        }
        .onChange(of: form, initial: true) { _, now in
          if let now { asked = now } else { code = "" }
        }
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
    } else if !p.checking {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text(verbatim: Lines.macSignInWaits).foregroundStyle(.secondary)
      }
    }
  }
}
