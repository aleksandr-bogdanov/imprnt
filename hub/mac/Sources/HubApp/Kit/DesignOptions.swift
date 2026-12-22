import HubKit
import SwiftUI

// Designs under trial, compared in the running app from a temporary Design Options menu that a build for people never
// has: it is compiled into debug builds, and into a bundle made with `bundle.ts --design-options`.
//
// An area adds its own by naming its designs in an enum and giving DesignOptions a line:
//
//   enum SidebarDesign: String, DesignChoice {
//     case today, grouped
//     static let area = Lines.navStatus
//     static let key = "design.sidebar"
//     var title: String { ... }
//   }
//
// The page reads the pick with `@AppStorage(SidebarDesign.key) var design = SidebarDesign.today` and passes it down as
// a value, so no view below the page knows of the menu.

protocol DesignChoice: RawRepresentable, CaseIterable, Hashable, Identifiable where RawValue == String, AllCases: RandomAccessCollection {
  /// The submenu's name, and where the pick is kept.
  static var area: String { get }
  static var key: String { get }
  static var today: Self { get }
  /// What the Recommended preset picks.
  static var recommended: Self { get }
  var title: String { get }
}

extension DesignChoice {
  var id: String { rawValue }
  static var recommendedValue: String { recommended.rawValue }
}

#if DEBUG || DESIGN_OPTIONS
struct DesignOptions: Commands {
  /// A bundle made to try the designs opens on the recommended ones, until something else is picked.
  static func startRecommended() {
    let areas: [any DesignChoice.Type] = [SidebarDesign.self, MarkingDesign.self, ExplainingDesign.self, ListDesign.self, ProgressDesign.self, ChatProgressDesign.self]
    UserDefaults.standard.register(defaults: Dictionary(uniqueKeysWithValues: areas.map { ($0.key, $0.recommendedValue) }))
  }

  var body: some Commands {
    CommandMenu(Lines.macDesignOptions) {
      DesignPresets()
      Divider()
      DesignPicker<SidebarDesign>()
      DesignPicker<MarkingDesign>()
      DesignPicker<ExplainingDesign>()
      DesignPicker<ListDesign>()
      DesignPicker<ProgressDesign>()
      DesignPicker<ChatProgressDesign>()
    }
  }
}

/// One area's submenu, its pick remembered.
struct DesignPicker<Choice: DesignChoice>: View {
  @AppStorage(Choice.key) private var picked = Choice.today

  var body: some View {
    Picker(selection: $picked) {
      ForEach(Choice.allCases) { Text(verbatim: $0.title).tag($0) }
    } label: {
      Text(verbatim: Choice.area)
    }
  }
}

/// Every area set at once, ticked while each is as the preset has it.
private struct DesignPresets: View {
  @AppStorage(SidebarDesign.key) private var sidebar = SidebarDesign.today
  @AppStorage(MarkingDesign.key) private var marking = MarkingDesign.today
  @AppStorage(ExplainingDesign.key) private var explaining = ExplainingDesign.today
  @AppStorage(ListDesign.key) private var list = ListDesign.today
  @AppStorage(ProgressDesign.key) private var progress = ProgressDesign.today
  @AppStorage(ChatProgressDesign.key) private var chatProgress = ChatProgressDesign.today

  var body: some View {
    preset(Lines.macDesignPresetRecommended, .recommended, .recommended, .recommended, .recommended, .recommended, .recommended)
    preset(Lines.macDesignPresetToday, .today, .today, .today, .today, .today, .today)
  }

  private func preset(_ name: String, _ s: SidebarDesign, _ m: MarkingDesign, _ e: ExplainingDesign, _ l: ListDesign, _ p: ProgressDesign, _ c: ChatProgressDesign) -> some View {
    Toggle(isOn: Binding(get: { sidebar == s && marking == m && explaining == e && list == l && progress == p && chatProgress == c }, set: { _ in
      marking = m; explaining = e; list = l; progress = p; chatProgress = c; sidebar = s
    })) { Text(verbatim: name) }
  }
}
#endif
