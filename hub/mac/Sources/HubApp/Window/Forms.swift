import AppKit
import HubKit
import SwiftUI

// The pieces a setting applied as it changes is drawn with (ApplyRow): the mark of a value typed and not saved (MA12),
// and the Mac's own combo box for a value picked from a list or typed over.

/// What was typed and not saved: the words beside the dot the Mac marks an unsaved document with.
struct NotSavedMark: View {
  var body: some View {
    Label { Text(verbatim: Lines.macNotSaved) } icon: { Image(systemName: "circle.fill").imageScale(.small) }
      .font(.caption)
      .foregroundStyle(.orange)
  }
}

/// A text field that offers values, any of which may be typed over: the Mac's own combo box.
struct ComboBox: NSViewRepresentable {
  @Binding var text: String
  let suggestions: [Choice]
  let placeholder: String
  /// Return, or a pick from the list: the value is meant, not only typed.
  var onCommit: (() -> Void)? = nil

  func makeNSView(context: Context) -> NSComboBox {
    let box = NSComboBox()
    box.target = context.coordinator
    box.action = #selector(Coordinator.commit(_:))
    // Leaving the field keeps what was typed, unsent (P3).
    box.cell?.sendsActionOnEndEditing = false
    box.usesDataSource = false
    box.completes = true
    box.isButtonBordered = true
    box.delegate = context.coordinator
    box.placeholderString = placeholder
    return box
  }

  func updateNSView(_ box: NSComboBox, context: Context) {
    context.coordinator.parent = self
    let shown = suggestions.map(\.value)
    if box.objectValues as? [String] != shown {
      box.removeAllItems()
      box.addItems(withObjectValues: shown)
    }
    // Never write over what the person is typing.
    if box.currentEditor() == nil, box.stringValue != text { box.stringValue = text }
    box.toolTip = suggestions.compactMap { s in s.label.map { "\(s.value): \($0)" } }.joined(separator: "\n")
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  final class Coordinator: NSObject, NSComboBoxDelegate {
    var parent: ComboBox
    init(_ parent: ComboBox) { self.parent = parent }

    func controlTextDidChange(_ note: Foundation.Notification) {
      guard let box = note.object as? NSComboBox else { return }
      parent.text = box.stringValue
    }

    @MainActor @objc func commit(_ box: NSComboBox) {
      parent.text = box.stringValue
      parent.onCommit?()
    }

    func comboBoxSelectionDidChange(_ note: Foundation.Notification) {
      guard let box = note.object as? NSComboBox, box.indexOfSelectedItem >= 0,
            let value = box.itemObjectValue(at: box.indexOfSelectedItem) as? String else { return }
      parent.text = value
    }
  }
}
