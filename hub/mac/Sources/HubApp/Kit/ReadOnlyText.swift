import AppKit
import SwiftUI

// Long text a person reads, selects and copies but never edits: a worker's report, a log. The Mac's own text view, so
// selection runs across lines, Command-F finds, and Command-A and Command-C work as in any document.

struct ReadOnlyText: NSViewRepresentable {
  let text: String
  var monospaced = false
  /// Kept at its last line as the text grows, unless the person scrolled up to read.
  var follows = false

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSTextView.scrollableTextView()
    let view = scroll.documentView as! NSTextView
    view.isEditable = false
    view.isSelectable = true
    view.usesFindBar = true
    view.isIncrementalSearchingEnabled = true
    view.drawsBackground = false
    view.textContainerInset = NSSize(width: 12, height: 10)
    scroll.drawsBackground = false
    scroll.hasHorizontalScroller = false
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    let view = scroll.documentView as! NSTextView
    let shown = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: NSColor.labelColor])
    let atEnd = scroll.contentView.bounds.maxY >= view.bounds.maxY - 4
    if view.string != text { view.textStorage?.setAttributedString(shown) }
    if follows, atEnd { view.scrollToEndOfDocument(nil) }
  }

  private var font: NSFont {
    monospaced ? .monospacedSystemFont(ofSize: NSFont.smallSystemFontSize + 1, weight: .regular) : .systemFont(ofSize: NSFont.systemFontSize)
  }
}
