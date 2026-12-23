import HubKit
import SwiftUI

// Designs under trial, compared in the running app from a temporary Design Options menu that a build for people never
// has: it is compiled into debug builds, and into a bundle made with `bundle.ts --design-options`.
//
// An area adds its own by naming its designs in an enum and giving DesignOptions a line:
//
//   enum ListDesign: String, DesignChoice {
//     case table, cards
//     static let recommended = table
//     static let area = Lines.navChats
//     static let key = "design.list"
//     var title: String { ... }
//   }
//
// The page reads the pick with `@AppStorage(ListDesign.key) var design = ListDesign.recommended` and passes it down as
// a value, so no view below the page knows of the menu.

protocol DesignChoice: RawRepresentable, CaseIterable, Hashable, Identifiable where RawValue == String, AllCases: RandomAccessCollection {
  /// The submenu's name, and where the pick is kept.
  static var area: String { get }
  static var key: String { get }
  /// The design shown until another is picked.
  static var recommended: Self { get }
  var title: String { get }
}

extension DesignChoice {
  var id: String { rawValue }
}

#if DEBUG || DESIGN_OPTIONS
struct DesignOptions: Commands {
  var body: some Commands {
    CommandMenu(Lines.macDesignOptions) {
      DesignPicker<ProgressDesign>()
    }
  }
}

/// One area's submenu, its pick remembered.
struct DesignPicker<Choice: DesignChoice>: View {
  @AppStorage(Choice.key) private var picked = Choice.recommended

  var body: some View {
    Picker(selection: $picked) {
      ForEach(Choice.allCases) { Text(verbatim: $0.title).tag($0) }
    } label: {
      Text(verbatim: Choice.area)
    }
  }
}
#endif
