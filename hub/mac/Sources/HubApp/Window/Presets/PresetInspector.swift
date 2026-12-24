import HubKit
import SwiftUI

// The selected preset (MA24 EN04 EN07 EN08 EN27 IH16): its model, effort and the rest of its card under More, saved as
// one with Save, enabled only when something changed (P3's exception: effort follows model, and either gives the
// preset a new ID). Then each machine its engine is missing on with Install, who uses it, the household's default with
// what it asks, and Remove, which names what moves.

struct PresetInspector: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let row: PresetRow
  let machine: BoardForm?
  @State private var more = false
  @State private var askingDefault = false

  var body: some View {
    Form {
      if let form = row.form {
        Section {
          ForEach(form.inputs.filter { !row.more.contains($0.name) }) { input in
            if input.name != "model-other" || model.drafts.value(field("model", in: form) ?? input, in: form).first == "" {
              ApplyRow(model: model, form: form, input: EffortFollowsModel.shaped(input, in: form, model: model, efforts: row.efforts), applies: false)
              if input.name == "effort" { ModelPrice(model: model, form: form, efforts: row.efforts) }
            }
          }
          Fold(isExpanded: $more) {
            ForEach(form.inputs.filter { row.more.contains($0.name) }) { ApplyRow(model: model, form: form, input: $0, applies: false) }
          } label: {
            Text(verbatim: Lines.macMore)
          }
          HStack {
            Spacer()
            if let save = model.drafts.submit(form) {
              PressButton(action: Action(id: save.id, label: Lines.macSave, path: save.path, fields: save.fields, style: .primary), model: model, source: "form:" + form.id, form: "form:" + form.id)
                .disabled(!changed(form))
                .keyboardShortcut("s")
            }
          }
          SaidLine(model: model, source: "form:" + form.id)
        } header: {
          Text(verbatim: row.name)
        } footer: {
          Text(verbatim: [row.engineLine, row.paysLine].joined(separator: " · ")).foregroundStyle(.secondary)
        }
      }
      if !row.offers.isEmpty || !row.links.isEmpty {
        Section {
          ForEach(row.offers) { offer in
            VStack(alignment: .leading, spacing: 6) {
              Group {
                if offer.state == "missing" { StateMark(state: .bad, line: offer.line) } else { Text(verbatim: offer.line).foregroundStyle(.secondary) }
              }
              .textSelection(.enabled)
              if let ask = offer.ask { Text(verbatim: ask).textSelection(.enabled) }
              ControlsRow(controls: offer.controls.map(Control.press), owner: row.id + "/" + offer.id, model: model)
            }
          }
          ForEach(row.links, id: \.id) { link in ControlButton(control: .link(link), model: model, source: row.id + "/" + link.id) }
        }
      }
      if let usedBy = row.usedBy {
        FactsSection(title: Lines.macUsedBy, facts: usedBy.lines.map { LabeledFact(label: $0.label, value: $0.value) })
      }
      if let household = row.household { householdSection(household) }
      if let machine, let input = machine.inputs.first {
        Section { ApplyRow(model: model, form: machine, input: input) }
      }
      if let remove = row.remove {
        Section {
          if let control = remove.control {
            PressButton(action: control, model: model, source: row.id + "/remove")
            SaidLine(model: model, source: row.id + "/remove")
          } else {
            QuietLine(text: remove.line)
          }
        }
      }
    }
    .formStyle(.grouped)
    .modifier(EffortFollowsModel(model: model, form: row.form, efforts: row.efforts))
  }

  /// The household's default: the default says so and moves every other chat to it on request; any other becomes it,
  /// asking whether new chats only or every chat moves too (EN08).
  @ViewBuilder private func householdSection(_ household: PresetRow.Household) -> some View {
    Section {
      if household.is {
        LabeledContent { Image(systemName: "checkmark") } label: { Text(verbatim: household.line) }
        ForEach(household.controls, id: \.id) { control in
          PressButton(action: Action(id: control.id, label: control.label, path: control.path, fields: control.fields, style: control.style, confirm: household.ask), model: model, source: row.id + "/household")
        }
      } else {
        Button { askingDefault = true } label: { Text(verbatim: household.line) }
          .disabled(!app.confirmed || model.pressing.contains(row.id + "/household"))
          .confirmationDialog(household.line, isPresented: $askingDefault, titleVisibility: .visible) {
            ForEach(household.controls, id: \.id) { control in
              Button { Task { await model.press(control, source: row.id + "/household") } } label: { Text(verbatim: control.label) }
            }
            Button(role: .cancel) { } label: { Text(verbatim: Lines.macCancel) }
          } message: {
            if let ask = household.ask { Text(verbatim: ask) }
          }
      }
      SaidLine(model: model, source: row.id + "/household")
    }
  }

  private func field(_ name: String, in form: BoardForm) -> Input? { form.inputs.first { $0.name == name } }

  private func changed(_ form: BoardForm) -> Bool { form.inputs.contains { model.drafts.changed($0, in: form) } }
}

/// Add a preset (MA24): one of the four engine and payment combinations, then only that combination's fields, then Add.
struct AddPresetSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  let add: AgentsView.Add
  let added: (String?) -> Void
  @State private var combo: String

  init(model: PageModel, add: AgentsView.Add, added: @escaping (String?) -> Void) {
    self.model = model
    self.add = add
    self.added = added
    _combo = State(initialValue: add.combos.first?.id ?? "")
  }

  var body: some View {
    let picked = add.combos.first { $0.id == combo }
    VStack(spacing: 0) {
      Form {
        Section {
          Picker(selection: $combo) {
            ForEach(add.combos) { Text(verbatim: $0.label).tag($0.id) }
          } label: {
            Text(verbatim: add.title)
          }
          .pickerStyle(.radioGroup)
          if let line = picked?.line { Text(verbatim: line).font(.caption).foregroundStyle(.secondary) }
        } footer: {
          Text(verbatim: add.lead).foregroundStyle(.secondary)
        }
        if let form = picked?.form {
          Section {
            ForEach(form.inputs.filter { shows($0, in: form) }) { input in
              ApplyRow(model: model, form: form, input: EffortFollowsModel.shaped(input, in: form, model: model, efforts: picked?.efforts ?? []), applies: false)
              if input.name == "effort" { ModelPrice(model: model, form: form, efforts: picked?.efforts ?? []) }
            }
          }
          SaidLine(model: model, source: "form:" + form.id)
        }
      }
      .formStyle(.grouped)
      .modifier(EffortFollowsModel(model: model, form: picked?.form, efforts: picked?.efforts ?? []))
      Divider()
      HStack {
        Spacer()
        Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }
          .keyboardShortcut(.cancelAction)
        if let form = picked?.form, let submit = model.drafts.submit(form) {
          Button { send(submit, form: form) } label: { Text(verbatim: submit.label) }
            .keyboardShortcut(.defaultAction)
            .disabled(!app.confirmed || model.pressing.contains("form:" + form.id))
        }
      }
      .padding()
    }
    .frame(width: 480, height: 620)
  }

  /// A typed model shows when Other model is picked or there is no list; a pasted key when Paste a new key is.
  private func shows(_ input: Input, in form: BoardForm) -> Bool {
    let value = { (name: String) in form.inputs.first { $0.name == name }.map { model.drafts.value($0, in: form).first ?? "" } }
    if input.name == "model-other" { return value("model") == "" }
    if input.name == "key-value" { return value("key") == "" }
    return true
  }

  private func send(_ submit: Action, form: BoardForm) {
    Task {
      await model.press(submit, source: "form:" + form.id, form: "form:" + form.id)
      guard model.said["form:" + form.id]?.refused != true else { return }
      if let notice = model.said["form:" + form.id] { app.bar.show(notice); model.dismiss("form:" + form.id) }
      if case .agents(let v)? = model.view { added(v.landed) }
      dismiss()
    }
  }
}

/// What the model picked costs, under its effort, where it is paid by key and the price is known (EN26).
struct ModelPrice: View {
  let model: PageModel
  let form: BoardForm
  let efforts: [PresetRow.Efforts]

  var body: some View {
    let picked = EffortFollowsModel.picked(form, model)
    if let price = efforts.first(where: { $0.model == picked })?.price {
      LabeledContent { Text(verbatim: price).monospacedDigit().textSelection(.enabled) } label: { Text(verbatim: Lines.macPrice) }
    }
  }
}

/// Effort offers what the model picked takes, and on another model keeps its value when that model takes it, else
/// medium, else the first, as the web page does (EN25).
struct EffortFollowsModel: ViewModifier {
  let model: PageModel
  let form: BoardForm?
  let efforts: [PresetRow.Efforts]

  static func picked(_ form: BoardForm, _ model: PageModel) -> String? {
    form.inputs.first { $0.name == "model" }.map { model.drafts.value($0, in: form).first ?? "" }
  }

  static func shaped(_ input: Input, in form: BoardForm, model: PageModel, efforts: [PresetRow.Efforts]) -> Input {
    if let naming = input.naming {
      var shaped = input
      shaped.placeholder = named(naming, in: form, model: model) ?? input.placeholder
      return shaped
    }
    guard input.name == "effort", let picked = picked(form, model), let choices = efforts.first(where: { $0.model == picked })?.choices else { return input }
    var shaped = input
    shaped.choices = choices
    return shaped
  }

  /// The name the picks so far give, or nil while no model is picked or typed.
  private static func named(_ naming: Input.Naming, in form: BoardForm, model: PageModel) -> String? {
    let pick = { (name: String) -> Choice? in
      guard let input = form.inputs.first(where: { $0.name == name }) else { return nil }
      let value = (model.drafts.value(input, in: form).first ?? "").trimmingCharacters(in: .whitespaces)
      return value.isEmpty ? nil : input.choices.first { $0.value == value } ?? Choice(value: value)
    }
    guard let picked = pick("model") ?? pick("model-other") else { return nil }
    let words = naming.recommended?.value == picked.value ? naming.recommended?.shown ?? picked.shown : picked.shown
    return naming.form.replacingOccurrences(of: "{model}", with: words).replacingOccurrences(of: "{provider}", with: pick("provider")?.shown ?? "")
  }

  func body(content: Content) -> some View {
    content.onChange(of: form.flatMap { Self.picked($0, model) }) {
      guard let form, let picked = Self.picked(form, model), let effort = form.inputs.first(where: { $0.name == "effort" }),
            let takes = efforts.first(where: { $0.model == picked })?.choices.map(\.value), !takes.isEmpty else { return }
      let was = model.drafts.value(effort, in: form).first ?? ""
      if !takes.contains(was) { model.drafts.set(effort, in: form, to: [takes.contains("medium") ? "medium" : takes[0]]) }
    }
  }
}
