import HubKit
import SwiftUI

// A setting's name as its page asks for it: in grey or with a symbol where the page marks it as tuning, and with a line
// under it that says what it is for (Design Options). A page that asks for nothing gets the name alone.

struct RowLook {
  var quiet = false
  var symbol = false
  var line: String?
}

extension EnvironmentValues {
  @Entry var rowLook = RowLook()
}

struct RowName: View {
  @Environment(\.rowLook) private var look
  let name: String

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Text(verbatim: name).foregroundStyle(look.quiet ? .secondary : .primary)
        if look.symbol {
          Image(systemName: "gearshape").imageScale(.small).foregroundStyle(.tertiary).help(Lines.macAdvanced).accessibilityLabel(Text(verbatim: Lines.macAdvanced))
        }
      }
      if let line = look.line { Text(verbatim: line).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    }
  }
}
