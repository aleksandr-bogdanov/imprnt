import HubKit
import SwiftUI

// The selected plugin: what it does, its switch, applied as it changes, and its settings for each person as the plugin
// declares them: its things with their presses, forms saved with their button, and forms for something new in a sheet.

struct PluginInspector: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let plugin: PluginRow
  let noSettings: String
  @State private var editing: BoardForm?

  var body: some View {
    Form {
      Section {
        if let form = plugin.switch { ForEach(form.inputs) { ApplyRow(model: model, form: form, input: $0) } }
        QuietLine(text: plugin.line)
        QuietLine(text: plugin.source)
        if plugin.on, plugin.people.isEmpty { QuietLine(text: noSettings) }
      } header: {
        Text(verbatim: plugin.name)
      } footer: {
        QuietLine(text: plugin.about)
      }
      ForEach(plugin.people) { person in
        settings(person.settings, name: plugin.people.count > 1 ? person.person : nil)
      }
    }
    .formStyle(.grouped)
    .sheet(item: $editing) { FormSheet(model: model, form: $0).environment(app) }
  }

  /// One person's settings, under their name when there are several people.
  @ViewBuilder private func settings(_ s: PluginSettings, name: String?) -> some View {
    if name != nil || s.about != nil || s.empty != nil || !s.add.isEmpty {
      Section {
        QuietLine(text: s.empty)
        ForEach(s.add) { opens($0) }
      } header: {
        if let name { Text(verbatim: name) }
      } footer: {
        QuietLine(text: s.about)
      }
    }
    ForEach(s.items) { entry in
      ItemSection(item: entry.item, model: model) { ForEach(entry.forms) { opens($0) } }
    }
    ForEach(s.forms) { SaveSection(model: model, form: $0) }
  }

  private func opens(_ form: BoardForm) -> some View {
    Button { editing = form } label: { Text(verbatim: form.title) }
  }
}
