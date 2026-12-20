import AppKit
import HubKit
import SwiftUI

// Copy, the same way everywhere (P7 MA27): the text is made by HubKit's CopyText, the pasteboard is written here.

enum Copy {
  static func put(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }
}

/// Copy, for every row's and section's context menu (MA27).
struct CopyButton: View {
  let text: String
  var body: some View {
    Button { Copy.put(text) } label: { Label(Lines.macCopy, systemImage: "doc.on.doc") }
  }
}
