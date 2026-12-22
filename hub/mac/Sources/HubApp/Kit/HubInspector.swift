import HubKit
import SwiftUI

// The detail of the selected row, on the window's trailing edge (P2): the Mac's own inspector, with up to three tabs
// as a segmented control, shown or hidden with Option-Command-I and kept so per page. A page adds it with
//
//   .hubInspector("chats", tabs: [InspectorTab(id: "overview", title: Lines.macOverview), ...]) { tab in ... }
//
// and draws each tab as a grouped Form, its facts with `FactsSection` so a section copies as a whole.

struct InspectorTab: Hashable, Identifiable {
  let id: String
  let title: String
}

/// The focused page's inspector, for the View menu's Show Inspector and its tabs' Option-Command-1 to 3.
struct InspectorControl {
  var shown: Binding<Bool>
  var tabs: [InspectorTab]
  var select: (String) -> Void
}

extension FocusedValues {
  @Entry var hubInspector: InspectorControl?
}

/// Shown or hidden, and its tab, kept per page for the whole app.
private struct HubInspector<Inner: View>: ViewModifier {
  @AppStorage private var shown: Bool
  @AppStorage private var tab: String
  let tabs: [InspectorTab]
  let inner: (String) -> Inner

  init(page: String, tabs: [InspectorTab], inner: @escaping (String) -> Inner) {
    _shown = AppStorage(wrappedValue: true, "inspector." + page)
    _tab = AppStorage(wrappedValue: tabs.first?.id ?? "", "inspector." + page + ".tab")
    self.tabs = tabs
    self.inner = inner
  }

  func body(content: Content) -> some View {
    content.modifier(InspectorBody(shown: $shown, tab: $tab, tabs: tabs, inner: inner))
  }
}

private struct InspectorBody<Inner: View>: ViewModifier {
  @Binding var shown: Bool
  @Binding var tab: String
  let tabs: [InspectorTab]
  let inner: (String) -> Inner

  /// The tab kept, while the page still has it.
  private var current: String { tabs.contains { $0.id == tab } ? tab : tabs.first?.id ?? "" }

  func body(content: Content) -> some View {
    content
      .inspector(isPresented: $shown) {
        VStack(spacing: 0) {
          if tabs.count > 1 {
            Picker(selection: Binding(get: { current }, set: { tab = $0 })) {
              ForEach(tabs) { Text(verbatim: $0.title).tag($0.id) }
            } label: {
              Text(verbatim: Lines.macInspector)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
          }
          inner(current)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        // Room for a setting's name and its value side by side, as a value cut short hides which choice is made.
        .inspectorColumnWidth(min: 280, ideal: 340, max: 440)
      }
      .toolbar {
        ToolbarItem {
          Button { shown.toggle() } label: { Label(Lines.macInspector, systemImage: "sidebar.trailing") }
            .help(Lines.macInspectorHelp)
        }
      }
      .focusedSceneValue(\.hubInspector, InspectorControl(shown: $shown, tabs: tabs, select: { tab = $0 }))
  }
}

extension View {
  /// The inspector for a page; `content` draws the tab picked (its id, or "" for a page with no tabs).
  func hubInspector<Inner: View>(_ page: String, tabs: [InspectorTab] = [], @ViewBuilder content: @escaping (String) -> Inner) -> some View {
    modifier(HubInspector(page: page, tabs: tabs, inner: content))
  }

  /// The inspector kept by its own window, as a chat's own window keeps it: two windows side by side each show or hide
  /// theirs.
  func hubInspector<Inner: View>(shown: Binding<Bool>, tab: Binding<String>, tabs: [InspectorTab], @ViewBuilder content: @escaping (String) -> Inner) -> some View {
    modifier(InspectorBody(shown: shown, tab: tab, tabs: tabs, inner: content))
  }
}

/// The inspector with nothing selected, as the Mac's own inspectors say it.
struct NoSelection: View {
  var body: some View {
    ContentUnavailableView { Text(verbatim: Lines.macNoSelection) }
  }
}

/// A fact as a label and its value, with a short tooltip where the label alone is unclear.
struct LabeledFact: Identifiable {
  var label: String
  var value: String
  var help: String? = nil
  /// The value as a link to a page outside the app, with its tooltip.
  var link: (url: URL, help: String)? = nil
  var id: String { label }
}

/// A section of facts: each a label and a selectable value, the whole section copied as "Label: value" lines from any
/// of its rows' context menu (P2 MA27).
struct FactsSection: View {
  var title: String? = nil
  let facts: [LabeledFact]

  var body: some View {
    Section {
      ForEach(facts) { fact in
        LabeledContent {
          if let link = fact.link {
            Link(destination: link.url) { Text(verbatim: fact.value) }.help(link.help)
          } else {
            Text(verbatim: fact.value).textSelection(.enabled)
          }
        } label: {
          Text(verbatim: fact.label)
        }
        .help(fact.help ?? "")
        .contextMenu { CopyButton(text: CopyText.facts(facts.map { ($0.label, $0.value) })) }
      }
    } header: {
      if let title { Text(verbatim: title) }
    }
  }
}
