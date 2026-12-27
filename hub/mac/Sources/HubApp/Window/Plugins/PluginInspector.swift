import HubKit
import SwiftUI

// The selected plugin: what it does, its switch, applied as it changes, and its settings for each person as the plugin
// declares them: its things with their presses, forms saved with their button, and in sheets its lists and the forms for
// something new.

struct PluginInspector: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let plugin: PluginRow
  let noSettings: String
  @State private var editing: BoardForm?
  /// The list whose sheet is open.
  @State private var listing: Listing?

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
        settings(person.settings, name: plugin.people.count > 1 ? person.person : nil, of: person.id)
      }
    }
    .formStyle(.grouped)
    .sheet(item: $editing, onDismiss: opened) { FormSheet(model: model, form: $0).environment(app) }
    .sheet(item: $listing) { ListSheet(model: model, plugin: plugin.id, person: $0.person, shown: $0.list).environment(app) }
  }

  /// One person's settings, under their name when there are several people.
  @ViewBuilder private func settings(_ s: PluginSettings, name: String?, of person: Int) -> some View {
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
      ItemSection(item: entry.item, model: model) {
        ForEach(entry.forms) { opens($0) }
        ForEach(s.tables.flatMap(\.lists).filter { $0.item == entry.id }) { list in
          Button { listing = Listing(person: person, list: list.id) } label: { Text(verbatim: list.button ?? list.tab) }
        }
      }
    }
    ForEach(s.forms) { form in
      SaveSection(model: model, form: form)
      ForEach(s.tables.filter { $0.form == form.id }, id: \.self) { table in
        if let first = table.lists.first {
          Section {
            Button { listing = Listing(person: person, list: first.id) } label: { Text(verbatim: table.button ?? table.title) }
          } footer: {
            QuietLine(text: table.about)
          }
        }
      }
    }
  }

  private func opens(_ form: BoardForm) -> some View {
    Button { editing = form } label: { Text(verbatim: form.title) }
  }

  /// A list the Board opened with its answer to the form just sent, such as a new mailbox's.
  private func opened() {
    for person in plugin.people { if let list = person.settings.tables.flatMap(\.lists).first(where: \.open) { listing = Listing(person: person.id, list: list.id) } }
  }

  private struct Listing: Identifiable {
    let person: Int
    let list: String
    var id: String { list }
  }
}
