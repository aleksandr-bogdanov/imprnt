import HubKit
import SwiftUI

// The mark of a value typed and not saved (MA12), for a setting applied as it changes (ApplyRow).

/// What was typed and not saved: the words beside the dot the Mac marks an unsaved document with.
struct NotSavedMark: View {
  var body: some View {
    Label { Text(verbatim: Lines.macNotSaved) } icon: { Image(systemName: "circle.fill").imageScale(.small) }
      .font(.caption)
      .foregroundStyle(.orange)
  }
}
