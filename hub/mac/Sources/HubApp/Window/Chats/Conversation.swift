import AppKit
import HubKit
import SwiftUI

// A chat's conversation as one read-only AppKit text (MA26 MA27): a drag selects across messages, Command-A selects
// everything loaded and Command-C copies it, Command-F finds in it. SwiftUI's selection stops at the edge of each Text,
// so the whole conversation is one NSTextView. A read again replaces only the messages that changed, so the selection
// and the scroll position stay where the reader left them, and each chat keeps its own place while the app runs.

/// The text view of the chat shown, for the toolbar, the menus and the keys that act on it.
@MainActor @Observable final class ConversationHandle {
  @ObservationIgnored weak var text: NSTextView?
  /// Whether the reader is at the oldest or the newest end, for Show older messages and the jump to the end.
  var atTop = false
  var atEnd = true

  /// Return on the list: the keyboard goes to the conversation.
  func focus() {
    guard let text else { return }
    text.window?.makeFirstResponder(text)
  }

  /// Command-F: the conversation's own find bar.
  func find() -> Bool {
    guard let text, text.window != nil else { return false }
    focus()
    let item = NSMenuItem()
    item.tag = NSTextFinder.Action.showFindInterface.rawValue
    text.performTextFinderAction(item)
    return true
  }

  /// Everything loaded, as the text reads.
  var whole: String? { text?.string }

  func scrollToEnd() {
    text?.scrollToEndOfDocument(nil)
  }
}

/// Where a reader was in a conversation: what they selected, the character at the top of what they saw and how far
/// below the top it stood, or the end.
struct ConversationPlace {
  var selection: [NSRange]
  var top: Int
  var offset: CGFloat
  var end: Bool
}

struct Conversation: NSViewRepresentable {
  let model: PageModel
  let messages: [Message]
  /// A message to bring into view, read here so a new one draws the view again.
  let reveal: String?
  let handle: ConversationHandle

  func makeNSView(context: Context) -> NSScrollView {
    // TextKit 1: the answer's and the code's blocks are NSTextBlocks, which TextKit 2 does not draw.
    let storage = NSTextStorage()
    let layout = NSLayoutManager()
    storage.addLayoutManager(layout)
    let container = NSTextContainer(containerSize: NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
    container.widthTracksTextView = true
    layout.addTextContainer(container)
    let text = ConversationText(frame: .zero, textContainer: container)
    text.isEditable = false
    text.isSelectable = true
    text.usesFindBar = true
    text.isIncrementalSearchingEnabled = true
    text.isVerticallyResizable = true
    text.isHorizontallyResizable = false
    text.autoresizingMask = [.width]
    text.minSize = .zero
    text.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
    text.textContainerInset = NSSize(width: 18, height: 14)
    text.backgroundColor = .textBackgroundColor
    text.message = { [weak coordinator = context.coordinator] id in coordinator?.byID[id] }

    let scroll = NSScrollView()
    scroll.documentView = text
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.drawsBackground = true
    scroll.backgroundColor = .textBackgroundColor
    scroll.contentView.postsBoundsChangedNotifications = true
    context.coordinator.attach(text, scroll: scroll, handle: handle)
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    context.coordinator.show(model, messages: messages, reveal: reveal)
  }

  static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
    coordinator.keepPlace()
  }

  func makeCoordinator() -> Coordinator { Coordinator() }

  @MainActor final class Coordinator: NSObject {
    private weak var text: NSTextView?
    private weak var scroll: NSScrollView?
    private var handle: ConversationHandle?
    private weak var model: PageModel?
    private var segments: [Transcript.Segment] = []
    /// Each segment's length in the text, in order, to find where a message lies.
    private var lengths: [Int] = []
    private(set) var byID: [String: Message] = [:]
    /// Whether the reader was at the end before the text last grew or narrowed: then they stay at the end.
    private var followsEnd = true
    private var seen = NSRect.zero

    func attach(_ text: NSTextView, scroll: NSScrollView, handle: ConversationHandle) {
      self.text = text
      self.scroll = scroll
      self.handle = handle
      handle.text = text
      NotificationCenter.default.addObserver(self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
      text.postsFrameChangedNotifications = true
      NotificationCenter.default.addObserver(self, selector: #selector(resized), name: NSView.frameDidChangeNotification, object: text)
    }

    func show(_ model: PageModel, messages: [Message], reveal: String?) {
      guard let text, let storage = text.textStorage else { return }
      let next = Transcript.segments(messages)
      byID = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
      if model !== self.model {
        // Another chat: the one left keeps its place, this one is drawn whole and put back where it was left.
        keepPlace()
        self.model = model
        segments = next
        let drawn = next.map(MessageDrawing.segment)
        lengths = drawn.map(\.length)
        storage.setAttributedString(drawn.reduce(into: NSMutableAttributedString()) { $0.append($1) })
        restore(model.place)
      } else if let splice = Splice.between(segments, next) {
        replace(splice, with: next, in: storage)
      }
      if let reveal { bring(reveal) }
      scrolled()
    }

    /// Replaces only the run of messages that changed, keeping the selection on the same words and the reader on the
    /// same line, or at the end when they were there.
    private func replace(_ splice: Splice, with next: [Transcript.Segment], in storage: NSTextStorage) {
      guard let text else { return }
      let start = lengths[..<splice.start].reduce(0, +)
      let old = NSRange(location: start, length: lengths[splice.start..<(splice.start + splice.removed)].reduce(0, +))
      let drawn = next[splice.inserted].map(MessageDrawing.segment)
      let new = drawn.reduce(into: NSMutableAttributedString()) { $0.append($1) }
      let delta = new.length - old.length
      let end = atEnd
      let top = topLine()
      let selection = text.selectedRanges.map(\.rangeValue)

      storage.beginEditing()
      storage.replaceCharacters(in: old, with: new)
      storage.endEditing()
      lengths.replaceSubrange(splice.start..<(splice.start + splice.removed), with: drawn.map(\.length))
      segments = next

      func moved(_ i: Int) -> Int { i >= NSMaxRange(old) ? i + delta : min(i, old.location) }
      text.selectedRanges = selection.map { r in
        let a = moved(r.location), b = moved(NSMaxRange(r))
        return NSValue(range: NSRange(location: a, length: max(0, b - a)))
      }
      if end { text.scrollToEndOfDocument(nil) } else if let top { scroll(toCharacter: moved(top.index), offset: top.offset) }
    }

    /// The character at the top of what the reader sees, and how far below the top its line stands.
    private func topLine() -> (index: Int, offset: CGFloat)? {
      guard let text, let scroll, let layout = text.layoutManager, let container = text.textContainer, text.textStorage?.length ?? 0 > 0 else { return nil }
      let visible = scroll.contentView.bounds
      let origin = text.textContainerOrigin
      let point = NSPoint(x: 1, y: max(0, visible.minY - origin.y + 1))
      let glyph = layout.glyphIndex(for: point, in: container)
      let line = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
      return (layout.characterIndexForGlyph(at: glyph), line.minY + origin.y - visible.minY)
    }

    private func scroll(toCharacter index: Int, offset: CGFloat) {
      guard let text, let scroll, let layout = text.layoutManager, let container = text.textContainer else { return }
      layout.ensureLayout(for: container)
      let length = text.textStorage?.length ?? 0
      guard length > 0 else { return }
      let glyph = layout.glyphIndexForCharacter(at: min(index, length - 1))
      let line = layout.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
      let y = line.minY + text.textContainerOrigin.y - offset
      let most = max(0, text.frame.height - scroll.contentView.bounds.height)
      scroll.contentView.scroll(to: NSPoint(x: 0, y: min(max(0, y), most)))
      scroll.reflectScrolledClipView(scroll.contentView)
    }

    private var atEnd: Bool {
      guard let text, let scroll else { return true }
      return scroll.contentView.bounds.maxY >= text.frame.height - 4
    }

    /// The chat left keeps where its reader was, for when they come back to it.
    func keepPlace() {
      guard let model, let text else { return }
      let top = topLine()
      model.place = ConversationPlace(selection: text.selectedRanges.map(\.rangeValue), top: top?.index ?? 0, offset: top?.offset ?? 0, end: atEnd)
    }

    private func restore(_ place: ConversationPlace?) {
      guard let text else { return }
      let length = text.textStorage?.length ?? 0
      text.layoutManager?.ensureLayout(for: text.textContainer!)
      guard let place, !place.end else {
        text.setSelectedRange(NSRange(location: length, length: 0))
        followsEnd = true
        text.scrollToEndOfDocument(nil)
        return
      }
      text.selectedRanges = place.selection.map { NSValue(range: NSIntersectionRange($0, NSRange(location: 0, length: length))) }
      scroll(toCharacter: place.top, offset: place.offset)
    }

    /// Show in Conversation: the message in view, marked as the Mac marks a found word.
    private func bring(_ id: String) {
      guard let text, let i = segments.firstIndex(where: { $0.message.id == id }) else { return }
      let range = NSRange(location: lengths[..<i].reduce(0, +), length: lengths[i])
      text.scrollRangeToVisible(range)
      text.showFindIndicator(for: NSRange(location: range.location, length: min(range.length, 200)))
      Task { @MainActor [weak model] in model?.reveal = nil }
    }

    /// Laid out again, as when the view first gets its width or the window is resized: a reader at the end stays there.
    @objc func resized() {
      if followsEnd { text?.scrollToEndOfDocument(nil) }
    }

    /// Scrolled by the reader, or the visible part resized: only the reader's own scroll changes whether they follow
    /// the end.
    @objc func scrolled() {
      guard let scroll, let handle else { return }
      let bounds = scroll.contentView.bounds
      if bounds.size != seen.size {
        if followsEnd { text?.scrollToEndOfDocument(nil) }
      } else if bounds.origin != seen.origin {
        followsEnd = atEnd
      }
      seen = scroll.contentView.bounds
      let top = seen.minY <= 2
      let end = atEnd
      // Told after the drawing that moved it, never in the middle of SwiftUI's own update.
      Task { @MainActor in
        if handle.atTop != top { handle.atTop = top }
        if handle.atEnd != end { handle.atEnd = end }
      }
    }
  }
}

/// The conversation's text view: its own menu with Copy Message for the message under the pointer (MA27).
final class ConversationText: NSTextView {
  var message: ((String) -> Message?)?

  override func menu(for event: NSEvent) -> NSMenu? {
    let menu = super.menu(for: event) ?? NSMenu()
    let index = characterIndexForInsertion(at: convert(event.locationInWindow, from: nil))
    guard let storage = textStorage, index < storage.length,
          let id = storage.attribute(.hubMessage, at: index, effectiveRange: nil) as? String,
          let m = message?(id) else { return menu }
    let item = NSMenuItem(title: Lines.macCopyMessage, action: #selector(copyMessage(_:)), keyEquivalent: "")
    item.target = self
    item.representedObject = CopyText.message(m)
    menu.insertItem(.separator(), at: 0)
    menu.insertItem(item, at: 0)
    return menu
  }

  @objc private func copyMessage(_ item: NSMenuItem) {
    if let text = item.representedObject as? String { Copy.put(text) }
  }
}

extension NSAttributedString.Key {
  /// The message a stretch of the conversation belongs to, by its id.
  static let hubMessage = NSAttributedString.Key("hub.message")
}

/// How a message is drawn: the day when it changes, a header of who and when, the text, and the answer under it set off
/// by a rule at its leading edge, as Mail sets off quoted text. No bubbles and no pictures: they would copy as junk.
@MainActor enum MessageDrawing {
  static let size = NSFont.systemFontSize

  static func segment(_ s: Transcript.Segment) -> NSAttributedString {
    let m = s.message
    let out = NSMutableAttributedString()
    if s.day {
      out.append(line(m.day, font: .systemFont(ofSize: size - 2, weight: .semibold), color: .secondaryLabelColor, paragraph: paragraph(align: .center, before: 14, after: 2)))
    }
    let head = NSMutableAttributedString(string: m.who, attributes: [.font: NSFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: NSColor.labelColor])
    head.append(NSAttributedString(string: "  " + m.time, attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: size - 2, weight: .regular), .foregroundColor: NSColor.secondaryLabelColor]))
    if m.cut, let mark = m.cutMark {
      head.append(NSAttributedString(string: "  " + mark, attributes: [.font: NSFont.systemFont(ofSize: size - 2), .foregroundColor: NSColor.systemOrange]))
    }
    head.append(NSAttributedString(string: "\n"))
    head.addAttribute(.paragraphStyle, value: paragraph(before: 10, after: 2), range: NSRange(location: 0, length: head.length))
    out.append(head)
    out.append(body(m.text, color: m.hub ? .secondaryLabelColor : .labelColor, blocks: []))
    if let answer = m.answer {
      let block = wide()
      block.setWidth(2, type: .absoluteValueType, for: .border, edge: .minX)
      block.setBorderColor(.separatorColor, for: .minX)
      block.setWidth(10, type: .absoluteValueType, for: .padding, edge: .minX)
      block.setWidth(14, type: .absoluteValueType, for: .margin, edge: .minX)
      block.setWidth(4, type: .absoluteValueType, for: .margin, edge: .minY)
      let name = paragraph(blocks: [block])
      out.append(line(answer.who, font: .systemFont(ofSize: size - 1, weight: .semibold), color: .secondaryLabelColor, paragraph: name))
      out.append(body(answer.text, color: .labelColor, blocks: [block]))
    }
    out.addAttribute(.hubMessage, value: m.id, range: NSRange(location: 0, length: out.length))
    return out
  }

  /// A message's markdown-lite: its paragraphs with bold, italics, code, strike and links, its fenced blocks in a
  /// fixed font on a quiet ground.
  private static func body(_ text: String, color: NSColor, blocks: [NSTextBlock]) -> NSAttributedString {
    let out = NSMutableAttributedString()
    for part in MarkdownLite.blocks(text) {
      if part.code {
        let code = wide()
        code.backgroundColor = .quaternarySystemFill
        code.setWidth(6, type: .absoluteValueType, for: .padding)
        code.setWidth(4, type: .absoluteValueType, for: .margin, edge: .minY)
        code.setWidth(4, type: .absoluteValueType, for: .margin, edge: .maxY)
        out.append(line(part.text, font: .monospacedSystemFont(ofSize: size - 1, weight: .regular), color: color, paragraph: paragraph(blocks: blocks + [code])))
      } else {
        out.append(inline(part.text, color: color, paragraph: paragraph(after: 4, blocks: blocks)))
      }
    }
    return out
  }

  /// A block as wide as the text: a block given no width is as narrow as its widest word.
  private static func wide() -> NSTextBlock {
    let block = NSTextBlock()
    block.setValue(100, type: .percentageValueType, for: .width)
    return block
  }

  private static func inline(_ text: String, color: NSColor, paragraph: NSParagraphStyle) -> NSAttributedString {
    let base = NSFont.systemFont(ofSize: size)
    let parsed = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    let out = NSMutableAttributedString()
    for run in parsed.runs {
      let intent = run.inlinePresentationIntent ?? []
      var font = intent.contains(.code) ? NSFont.monospacedSystemFont(ofSize: size - 1, weight: .regular) : base
      var traits: NSFontDescriptor.SymbolicTraits = []
      if intent.contains(.stronglyEmphasized) { traits.insert(.bold) }
      if intent.contains(.emphasized) { traits.insert(.italic) }
      if !traits.isEmpty { font = NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(traits), size: font.pointSize) ?? font }
      var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color, .paragraphStyle: paragraph]
      if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
      if let link = run.link { attributes[.link] = link }
      out.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
    }
    out.append(NSAttributedString(string: "\n", attributes: [.font: base, .paragraphStyle: paragraph]))
    return out
  }

  private static func line(_ text: String, font: NSFont, color: NSColor, paragraph: NSParagraphStyle) -> NSAttributedString {
    NSAttributedString(string: text + "\n", attributes: [.font: font, .foregroundColor: color, .paragraphStyle: paragraph])
  }

  private static func paragraph(align: NSTextAlignment = .natural, before: CGFloat = 0, after: CGFloat = 0, blocks: [NSTextBlock] = []) -> NSParagraphStyle {
    let p = NSMutableParagraphStyle()
    p.alignment = align
    p.paragraphSpacingBefore = before
    p.paragraphSpacing = after
    p.textBlocks = blocks
    return p
  }
}
