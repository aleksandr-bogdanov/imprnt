import HubKit
import SwiftUI

// A setting applied as it is changed, with no Save button (P3 MA12 MA28), for a Board form the API marks `apply`:
//
//   Section { ForEach(form.inputs) { ApplyRow(model: model, form: form, input: $0) } }
//
// - A choice (switch, picker, segments) applies when picked; a typed value applies on Return or when the field is
//   left, as a Mac field commits its edit. A number is typed in the system's number format, its unit after it, with
//   the Mac's stepper; how long or how much is picked from its usual values instead (AmountControls). What a stepper
//   or the time field changes applies once it rests, since each click or digit is not the value meant.
// - Each apply sends the whole form, this one change and every other input as the Board has it, with the version it
//   was read with (Drafts.submit(_:only:)), so the Board reads no absent switch as off and a value typed elsewhere in
//   the form and not applied stays unsent. Once taken, only this input's draft goes.
// - While it runs, a small spinner stands beside the name, and the row can still be changed: the page's applies go one
//   after another, and a value back at what the Board holds sends nothing (PageModel.apply).
// - A field typed in is never disabled and never taken away by an answer of the Board: a text view that leaves its
//   window while the mouse is down in it tracks that press forever (AppKit), and the app hangs.
// - A refusal shows under the control in the Board's words; a choice goes back to the saved value, a typed value
//   stays. A stale refusal offers Save Again, with the value the Board has now beside it. Nothing is re-sent by itself.
// - A done line goes to the press bar: the control itself already shows the new value.
// - A Hub setting that differs from its default has Reset to Default in its menu.
// - A chat's setting with a household default (BD75): while it follows, its closed pop-up shows the value it comes to
//   in secondary text, a value of the chat's own in the usual text; its menu ends with Use Household Default, and a
//   value of its own has Reset to Default. An amount that follows is empty, the household's value its placeholder.
// - In a form saved as one with its own Save (a preset's card, P3's exception), `applies` is false: a change is only
//   kept as typed, and the form's Save sends it.

struct ApplyRow: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input
  var applies = true
  /// An item after a choice's values, such as New Preset: picking it runs its action and leaves the choice as it was.
  var extra: (label: String, action: () -> Void)?
  /// A value to pick for the person, as the preset New Preset just added; empty again once it is sent.
  var landed: Binding<String?> = .constant(nil)
  /// Custom picked from a value's menu: the field to type it in is open.
  @State private var custom = false
  /// The field being typed in, so leaving it applies what was typed.
  @FocusState private var focused: Bool
  /// The value last sent, so leaving a field after Return or a refusal sends nothing again.
  @State private var sent: [String]?
  /// The apply that waits for a stepper or the time field to rest.
  @State private var resting: Task<Void, Never>?

  private var formKey: String { "form:" + form.id }
  private var source: String { formKey + "/" + input.name }
  private var picks: Bool { [.choice, .segmented, .switch, .checks, .modes].contains(input.kind) || (input.kind == .number && !input.suggestions.isEmpty) || (input.kind == .text && !input.suggestions.isEmpty && !custom) }

  var body: some View {
    let busy = model.pressing.contains(source)
    let notice = model.said[source]
    VStack(alignment: .leading, spacing: 4) {
      row(busy: busy)
        .help(input.tip ?? input.help ?? "")
      .contextMenu {
        if input.differs || input.follows == false, applies {
          Button { reset() } label: { Text(verbatim: Lines.macResetToDefault) }
            .disabled(!app.confirmed)
        }
      }
      if custom {
        // A value of its own, typed under the menu and applied on Return.
        TextField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
          .labelsHidden()
          .onSubmit(typed)
          .focused($focused)
      }
      if let note = input.note { InputNote(model: model, note: note) }
      if let notice, notice.code == .stale {
        Stale(now: boardValue) {
          model.drafts.rebase(form.id)
          model.dismiss(source)
          send()
        }
      } else if let notice, notice.refused {
        NoticeLine(notice: notice)
      }
    }
    .onChange(of: focused) { was, now in
      if was, !now, model.drafts.changed(input, in: form), model.drafts.value(input, in: form) != sent { typed() }
    }
    .onChange(of: landed.wrappedValue) { _, value in
      guard let value else { return }
      landed.wrappedValue = nil
      text.wrappedValue = value
      send()
    }
    // A change still resting when the row goes is applied, not lost.
    .onDisappear { if resting != nil { send() } }
  }

  // MARK: - The control, by the input's kind

  /// The setting's name, over what it is for where the name alone is misread, with a small spinner beside it while it
  /// applies.
  private func label(busy: Bool) -> some View {
    HStack(spacing: 6) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: input.label)
        if input.explained, let help = input.help { Text(verbatim: help).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
      }
      if busy { ProgressView().controlSize(.small) }
    }
  }

  /// The setting's row: its label, and beside it the control, the stock menu picker for any choice. A switch takes
  /// its label itself; a menu picker's own label is hidden for the row's, which lets a long value wrap under the label
  /// whole rather than be cut.
  @ViewBuilder private func row(busy: Bool) -> some View {
    switch input.kind {
    case .switch:
      Toggle(isOn: Binding(get: { !values.wrappedValue.isEmpty }, set: { values.wrappedValue = $0 ? ["on"] : []; send() })) { label(busy: busy) }
        .toggleStyle(.switch)
        .disabled(!app.confirmed)
    case .choice where input.followValue != nil:
      LabeledContent {
        // The picker keeps the follow value selected while it follows, so picking the value it comes to makes it the
        // chat's own; only the closed pop-up shows that value, in secondary text.
        Picker(selection: picked) {
          ForEach(input.choices.filter { $0.value != input.followValue }, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
          if let extra {
            Divider()
            Text(verbatim: extra.label).tag(Self.extraTag)
          }
          Divider()
          Text(verbatim: Lines.macUseHouseholdDefault).tag(input.followValue ?? "")
        } label: {
          Text(verbatim: input.label)
        } currentValueLabel: {
          let follows = text.wrappedValue == input.followValue
          let shown = follows ? input.resolved ?? "" : text.wrappedValue
          let name = input.choices.first { $0.value == shown }?.shown ?? shown
          if follows { Text(verbatim: name).foregroundStyle(.secondary) } else { Text(verbatim: name) }
        }
        .labelsHidden()
        .disabled(!app.confirmed)
      } label: {
        label(busy: busy)
      }
    case .choice where input.choices.contains { $0.group != nil }:
      LabeledContent {
        GroupedChoiceMenu(choices: input.choices, selection: picked).disabled(!app.confirmed)
      } label: {
        label(busy: busy)
      }
    case .choice:
      LabeledContent {
        Picker(selection: picked) {
          choices
          if let extra {
            Divider()
            Text(verbatim: extra.label).tag(Self.extraTag)
          }
        } label: {
          Text(verbatim: input.label)
        }
        .labelsHidden()
        .disabled(!app.confirmed)
      } label: {
        label(busy: busy)
      }
    case .text where !input.suggestions.isEmpty:
      LabeledContent {
        Picker(selection: suggested) {
          ForEach(offered, id: \.value) { Text(verbatim: $0.label ?? $0.value).tag($0.value) }
          Divider()
          Text(verbatim: Lines.macCustom).tag(Self.customTag)
        } label: {
          Text(verbatim: input.label)
        }
        .labelsHidden()
        .disabled(!app.confirmed)
      } label: {
        label(busy: busy)
      }
    case .number where !input.suggestions.isEmpty:
      AmountRow(title: input.label, offers: input.suggestions, worded: input.worded, unit: input.unit(beside:), follow: input.follows == nil ? nil : input.placeholder, value: applied) { label(busy: busy) }
    case .modes:
      ModesRow(input: input, value: applied) { label(busy: busy) }
    case .checks:
      // Each box says its choice beside it, so its label stays shown.
      LabeledContent { control } label: { label(busy: busy) }
    default:
      LabeledContent { control.labelsHidden() } label: { label(busy: busy) }
    }
  }

  /// What a value that may be picked or typed offers: the Board's suggestions, the value it holds when it is none of
  /// them, and, where an empty value follows a default the field shows, that default.
  private var offered: [Choice] {
    var list = input.suggestions
    let now = text.wrappedValue
    if let shown = input.placeholder, !list.contains(where: { $0.value.isEmpty }) {
      list.insert(Choice(value: "", label: Lines.macDefaultChoice(value: input.resolved ?? shown)), at: 0)
    }
    if !list.contains(where: { $0.value == now }) { list.append(Choice(value: now, label: nil)) }
    return list
  }

  /// The tag of Custom, which no value the Board sends can equal.
  private static let customTag = "\u{0}custom"

  /// A suggestion sent at once; Custom opens the field under the menu instead.
  private var suggested: Binding<String> {
    Binding(get: { custom ? Self.customTag : text.wrappedValue }, set: { picked in
      if picked == Self.customTag { custom = true; return }
      custom = false
      text.wrappedValue = picked
      send()
    })
  }

  private var values: Binding<[String]> {
    Binding(get: { model.drafts.value(input, in: form) }, set: { model.drafts.set(input, in: form, to: $0) })
  }

  private var text: Binding<String> {
    Binding(get: { values.wrappedValue.first ?? "" }, set: { values.wrappedValue = [$0] })
  }

  /// A value kept as typed and sent at once.
  private var applied: Binding<String> {
    Binding(get: { text.wrappedValue }, set: { text.wrappedValue = $0; send() })
  }

  /// A number as the stepper moves it, from the value it follows while it has none of its own. Kept as typed, and sent
  /// once the stepper rests.
  private var number: Binding<Double> {
    Binding(get: { Double(text.wrappedValue) ?? input.placeholder.flatMap { Double($0) } ?? input.min ?? 0 }, set: { text.wrappedValue = String(Int64($0)); sendOnceResting() })
  }

  /// A pick: kept as typed, then sent at once.
  private var picked: Binding<String> {
    Binding(get: { text.wrappedValue }, set: { value in
      if value == Self.extraTag {
        extra?.action()
        return
      }
      text.wrappedValue = value
      send()
    })
  }

  /// The tag of the extra item, which no value the Board sends can equal.
  private static let extraTag = "\u{0}extra"

  /// The control beside the label, for every kind `row` does not draw as a row of its own.
  @ViewBuilder private var control: some View {
    switch input.kind {
    case .segmented:
      Picker(selection: picked) { choices } label: { Text(verbatim: input.label) }
        .pickerStyle(.segmented)
        .fixedSize()
        .disabled(!app.confirmed)
    case .number:
      // The unit and the stepper stand where a pop-up has its value's end and its arrows, so the rows line up. A number
      // with no unit, as a port, is a name: its digits are never grouped and nothing steps it.
      HStack(spacing: 4) {
        NumberField(label: input.label, prompt: input.placeholder, text: text, grouped: input.unit != nil, commit: send)
        if let unit = input.unit(beside: text.wrappedValue.isEmpty ? input.placeholder ?? "" : text.wrappedValue) {
          Text(verbatim: unit).foregroundStyle(.secondary)
          Stepper(value: number, in: (input.min ?? 0)...(input.max ?? .greatestFiniteMagnitude)) { Text(verbatim: input.label) }
            .padding(.leading, 12)
        }
      }
    case .time:
      TimeField(label: input.label, text: Binding(get: { text.wrappedValue }, set: { text.wrappedValue = $0; sendOnceResting() }))
    case .checks:
      VStack(alignment: .leading, spacing: 2) {
        ForEach(input.choices, id: \.value) { choice in
          Toggle(isOn: Binding(get: { values.wrappedValue.contains(choice.value) }, set: { on in
            let kept = values.wrappedValue.filter { $0 != choice.value }
            values.wrappedValue = on ? input.choices.map(\.value).filter { kept.contains($0) || $0 == choice.value } : kept
            send()
          })) { Text(verbatim: choice.shown) }
          .toggleStyle(.checkbox)
          .disabled(!app.confirmed)
        }
      }
    case .secret:
      SecureField(text: text, prompt: input.placeholder.map { Text(verbatim: $0) }) { Text(verbatim: input.label) }
        .onSubmit(send)
        .focused($focused)
    case .text, .textarea, .switch, .choice, .modes:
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
      .focused($focused)
  }

  /// The value the Board holds now, as its choices word it.
  private var boardValue: String {
    input.value.map(input.worded).joined(separator: ", ")
  }

  // MARK: - Applying

  /// Sends the whole form with this change. A choice the Board marks with a question asks it first, and a no puts
  /// the saved value back.
  private func send() {
    resting?.cancel()
    resting = nil
    guard applies else { return }
    sent = model.drafts.value(input, in: form)
    let choice = input.choices.first { $0.value == sent?.first }
    if model.drafts.changed(input, in: form), let ask = choice?.confirm, var action = model.drafts.submit(form, only: input) {
      action.confirm = ask
      model.asking = Asking(action: action, source: source, form: formKey, input: input.name, then: { @MainActor in settle() }, cancel: { @MainActor in
        model.drafts.discard(input, in: form)
      })
    } else {
      model.apply([input], in: form, source: source, key: formKey) { settle() }
    }
  }

  /// A value typed under Custom: its field closes as it is sent, not when the Board answers, and the menu holds it.
  private func typed() {
    custom = false
    send()
  }

  private func sendOnceResting() {
    resting?.cancel()
    resting = Task {
      try? await Task.sleep(for: .seconds(1.2))
      if !Task.isCancelled { send() }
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

/// A number in the system's number format, its digits grouped where it is an amount, empty while nothing is typed. Like any Mac field it takes
/// what was typed on Return or when it is left; `commit` follows a change.
struct NumberField: View {
  let label: String
  let prompt: String?
  @Binding var text: String
  let grouped: Bool
  let commit: () -> Void

  var body: some View {
    TextField(value: Binding<Double?>(get: { Double(text) }, set: { typed in
      // The Board reads plain digits: a whole number without a decimal mark.
      let next = typed.map { $0 == $0.rounded() && abs($0) < 1e15 ? String(Int64($0)) : String($0) } ?? ""
      guard next != text else { return }
      text = next
      commit()
    }), format: .number.grouping(grouped ? .automatic : .never), prompt: prompt.map { Text(verbatim: $0) }) {
      Text(verbatim: label)
    }
  }
}

/// A setting someone else changed first: what was typed stays, the Board's value beside it, and Save Again.
struct Stale: View {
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
        Text(verbatim: Lines.macNowValue(value: now)).font(.caption).foregroundStyle(.secondary).lineLimit(3).help(now).textSelection(.enabled)
        Spacer()
        Button(action: again) { Text(verbatim: Lines.macSaveAgain) }
          .controlSize(.small)
      }
    }
  }
}

/// A long list as a menu with a submenu for each of its groups, in the order the Board gives them, as the models of
/// OpenRouter by their maker: those in no group stand on the menu itself, and an empty one, which opens a field, last.
struct GroupedChoiceMenu: View {
  let choices: [Choice]
  let selection: Binding<String>

  var body: some View {
    let now = choices.first { $0.value == selection.wrappedValue }
    Menu {
      items(choices.filter { $0.group == nil && !$0.value.isEmpty })
      Divider()
      ForEach(groups, id: \.name) { group in
        Menu { items(group.choices) } label: {
          if group.name == now?.group { Label { Text(verbatim: group.name) } icon: { Image(systemName: "checkmark") } } else { Text(verbatim: group.name) }
        }
      }
      if choices.contains(where: { $0.value.isEmpty }) {
        Divider()
        items(choices.filter { $0.value.isEmpty })
      }
    } label: {
      Text(verbatim: now?.shown ?? selection.wrappedValue)
    }
    .fixedSize()
  }

  private var groups: [(name: String, choices: [Choice])] {
    var names: [String] = []
    for case let name? in choices.map(\.group) where !names.contains(name) { names.append(name) }
    let by = Dictionary(grouping: choices) { $0.group }
    return names.map { ($0, by[$0] ?? []) }
  }

  private func items(_ some: [Choice]) -> some View {
    Picker(selection: selection) {
      ForEach(some, id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
    } label: { EmptyView() }
      .pickerStyle(.inline)
      .labelsHidden()
  }
}
