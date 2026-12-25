import HubKit
import SwiftUI

// The sections an inspector draws from the Board's items and forms, whatever they are about.

/// A thing with a state: its state with its first line, its other lines, its presses, and what `extra` adds.
struct ItemSection<Extra: View>: View {
  let item: Item
  let model: PageModel
  @ViewBuilder var extra: () -> Extra

  var body: some View {
    Section {
      if item.state != nil { StateMark(state: item.state, line: item.lines.first).textSelection(.enabled) }
      ForEach(item.lines.dropFirst(item.state == nil ? 0 : 1), id: \.self) { QuietLine(text: $0) }
      ControlsRow(controls: item.controls, owner: item.id, model: model)
      extra()
    } header: {
      Text(verbatim: item.title)
    } footer: {
      if let subtitle = item.subtitle { QuietLine(text: subtitle) }
    }
  }
}

/// A group of settings saved together with Save, its lines under it. An input that does nothing under another's value
/// is left out.
struct SaveSection: View {
  let model: PageModel
  let form: BoardForm
  var lines: [String] = []

  var body: some View {
    Section {
      ForEach(form.inputs.filter { i in form.asks(i) { model.drafts.value($0, in: form) } }) { DraftField(model: model, form: form, input: $0) }
      HStack {
        Spacer()
        if let submit = model.drafts.submit(form) {
          PressButton(action: submit, model: model, source: "form:" + form.id, form: "form:" + form.id)
            .disabled(!model.drafts.editing(form))
        }
      }
      SaidLine(model: model, source: "form:" + form.id)
    } header: {
      Text(verbatim: form.title)
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        if let about = form.about { QuietLine(text: about) }
        ForEach(lines, id: \.self) { QuietLine(text: $0) }
      }
    }
  }
}
