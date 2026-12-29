import HubKit
import SwiftUI

// Plugins: the Hub's optional extensions as one table, with whether each is on and what it does, and the selected one's
// switch and settings in the inspector. All of it comes from the Board's data: the app knows no plugin by name.

struct PluginsScreen: View {
  @Environment(AppModel.self) private var app
  @State private var selection: Set<String> = []
  private var kept = KeptTable<PluginRow>("plugins", sorts: [("name", KeyPathComparator(\PluginRow.name))])

  var body: some View {
    let model = app.page(Place.plugins.path!)
    let view: PluginsView? = if case .plugins(let v)? = model.view { v } else { nil }
    let plugins = (view?.plugins ?? []).sorted(using: kept.order)
    let selected = plugins.first { selection.count == 1 && selection.contains($0.id) }
    Group {
      if let view { table(view: view, plugins: plugins) } else { PageContent(model: model) }
    }
    .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
    .modifier(AskFirst(model: model))
    .readsAgain(model)
    .hubInspector("plugins") { _ in
      // Each plugin's inspector is its own, so nothing half done in one shows in the next.
      if let view, let selected { PluginInspector(model: model, plugin: selected, noSettings: view.noSettings).id(selected.id) } else { NoSelection() }
    }
    .navigationTitle(Place.plugins.title)
    .onChange(of: app.plugin, initial: true) { follow(plugins) }
    .onChange(of: plugins.map(\.id)) { follow(plugins) }
  }

  private func table(view: PluginsView, plugins: [PluginRow]) -> some View {
    Table(of: PluginRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macName, value: \.name) { p in Text(verbatim: p.name) }
        .width(min: 80, ideal: 120)
        .customizationID("name")
      TableColumn(Lines.macState) { p in StateMark(state: p.state, line: word(p)).help(p.line ?? "") }
        .width(min: 60, ideal: 90, max: 160)
        .customizationID("state")
      TableColumn(Lines.macColWhat) { p in Text(verbatim: p.now ?? p.about).foregroundStyle(.secondary).help(p.now ?? p.about) }
        .width(min: 120, ideal: 320)
        .customizationID("about")
    } rows: {
      ForEach(plugins) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { ids in plugins.filter { ids.contains($0.id) }.map { [$0.name, word($0), $0.now ?? $0.about] } },
                     empty: plugins.isEmpty ? .none(view.unread ?? view.empty ?? Place.plugins.title, symbol: Place.plugins.symbol) : nil) { _ in }
    .onChange(of: selection) {
      if selection.count == 1, let id = selection.first { app.plugin = id }
    }
  }

  private func word(_ p: PluginRow) -> String {
    p.state == .bad ? Lines.pluginBrokenValue : p.on ? Lines.switchOn : Lines.switchOff
  }

  /// Selects the plugin a link named or the one selected last, else the first.
  private func follow(_ plugins: [PluginRow]) {
    if let p = plugins.first(where: { $0.id == app.plugin }) { selection = [p.id] }
    else if selection.isEmpty, let first = plugins.first { selection = [first.id] }
  }
}
