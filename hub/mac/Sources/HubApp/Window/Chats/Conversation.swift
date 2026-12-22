import AppKit
import UniformTypeIdentifiers
import HubKit
import SwiftUI

// A chat's conversation as one read-only AppKit text (MA26 MA27): a drag selects across messages, Command-A selects
// everything loaded and Command-C copies it, Command-F finds in it. SwiftUI's selection stops at the edge of each Text,
// so the whole conversation is one NSTextView. A read again replaces only the messages that changed, so the selection
// and the scroll position stay where the reader left them, and each chat keeps its own place while the app runs.

/// The text view of the chat shown, for the toolbar, the menus and the keys that act on it.
@MainActor @Observable final class ConversationHandle {
  @ObservationIgnored weak var text: NSTextView?
  /// Whether the reader is at the newest end, for the jump to the end.
  var atEnd = true

  /// Return on the list: the keyboard goes to the conversation.
  func focus() {
    guard let text else { return }
    text.window?.makeFirstResponder(text)
  }

  /// The conversation's find bar, as Edit > Find opens it when the conversation has the keyboard.
  func find() {
    guard let text else { return }
    text.window?.makeFirstResponder(text)
    let show = NSMenuItem()
    show.tag = NSTextFinder.Action.showFindInterface.rawValue
    text.performTextFinderAction(show)
  }

  /// Everything loaded, as the text reads, a picture by its file name.
  var whole: String? { (text as? ConversationText)?.plain(NSRange(location: 0, length: text?.textStorage?.length ?? 0)) }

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
  /// A search's match to bring into view, read here so a new one draws the view again.
  let reveal: Reveal?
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
    text.delegate = context.coordinator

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

  @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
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
      NotificationCenter.default.addObserver(self, selector: #selector(pictureCame(_:)), name: AttachmentStore.loaded, object: nil)
    }

    /// The attachments drawn, by id, for a click on one.
    private var files: [String: Attachment] = [:]

    /// A picture fetched since its message was drawn: that message is drawn again, the reader kept where they were.
    @objc func pictureCame(_ note: Notification) {
      guard let id = note.object as? String, let storage = text?.textStorage else { return }
      for (i, s) in segments.enumerated() where (s.message.files + (s.message.answer?.files ?? [])).contains(where: { $0.id == id }) {
        replace(Splice(start: i, removed: 1, inserted: i..<(i + 1)), with: segments, in: storage)
      }
    }

    /// A file row's link: the file opens in the default app.
    func textView(_ view: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
      guard let url = link as? URL, url.scheme == MessageDrawing.fileScheme, let a = files[url.absoluteString] else { return false }
      AppModel.shared.attachments.open(a)
      return true
    }

    /// A picture clicked: it opens in the default app.
    func textView(_ view: NSTextView, clickedOn cell: any NSTextAttachmentCellProtocol, in rect: NSRect, at index: Int) {
      if let picture = cell as? PictureCell { AppModel.shared.attachments.open(picture.file) }
    }

    func show(_ model: PageModel, messages: [Message], reveal: Reveal?) {
      guard let text, let storage = text.textStorage else { return }
      let next = Transcript.segments(messages)
      byID = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
      for m in messages { for a in m.files + (m.answer?.files ?? []) { files[MessageDrawing.link(a).absoluteString] = a } }
      if model !== self.model {
        // Another chat: the one left keeps its place, this one is drawn whole and put back where it was left.
        keepPlace()
        self.model = model
        segments = next
        let drawn = next.map(MessageDrawing.segment)
        lengths = drawn.map(\.length)
        storage.setAttributedString(drawn.reduce(into: NSMutableAttributedString()) { $0.append($1) })
        restore(model.place)
        fetchIfShort()
      } else if let splice = Splice.between(segments, next) {
        replace(splice, with: next, in: storage)
        fetchIfShort()
      }
      if let reveal { bring(reveal) }
      scrolled()
    }

    /// A conversation shorter than the pane cannot be scrolled to its top, so the messages before it are fetched as
    /// soon as it is drawn. Asked only when the text changes, so a fetch that fails is not repeated on its own.
    private func fetchIfShort() {
      guard let text, let scroll, let model, model.older != nil, !model.fetchingOlder,
            text.frame.height <= scroll.contentView.bounds.height else { return }
      Task { await model.fetchOlder() }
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

    /// A search's match in view, its words marked as the Mac marks a found word. Words the drawing broke up, as by a
    /// link's address left out, mark the start of their message.
    private func bring(_ match: Reveal) {
      guard let text, let storage = text.textStorage, let i = segments.firstIndex(where: { $0.message.id == match.message }) else { return }
      let whole = NSRange(location: lengths[..<i].reduce(0, +), length: lengths[i])
      var found = NSRange(location: whole.location, length: min(whole.length, 200))
      storage.enumerateAttribute(.hubWords, in: whole) { said, range, stop in
        guard said != nil, let at = FoundWords.range(of: match.words, in: (storage.string as NSString).substring(with: range)) else { return }
        found = NSRange(location: range.location + at.location, length: at.length)
        stop.pointee = true
      }
      text.scrollRangeToVisible(found)
      text.showFindIndicator(for: found)
      Task { @MainActor [weak model] in model?.reveal = nil }
    }

    /// Laid out again, as when the view first gets its width or the window is resized: a reader at the end stays there.
    @objc func resized() {
      if followsEnd { text?.scrollToEndOfDocument(nil) }
    }

    /// Scrolled by the reader, or the visible part resized: only the reader's own scroll changes whether they follow
    /// the end, and fetches older messages at the top.
    @objc func scrolled() {
      guard let scroll, let handle else { return }
      let bounds = scroll.contentView.bounds
      if bounds.size != seen.size {
        if followsEnd { text?.scrollToEndOfDocument(nil) }
      } else if bounds.origin != seen.origin {
        followsEnd = atEnd
        // The reader scrolled to the oldest message loaded: the ones before it are fetched, the reader kept on it.
        if bounds.minY <= 2, let model, model.older != nil, !model.fetchingOlder {
          Task { await model.fetchOlder() }
        }
      }
      seen = scroll.contentView.bounds
      let end = atEnd
      // Told after the drawing that moved it, never in the middle of SwiftUI's own update.
      Task { @MainActor in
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

  /// A stretch of the conversation as plain text: a picture by its file name, a file row's icon left out.
  func plain(_ range: NSRange) -> String {
    guard let storage = textStorage else { return "" }
    let out = NSMutableString(string: storage.attributedSubstring(from: range).string)
    storage.enumerateAttribute(.attachment, in: range, options: .reverse) { value, at, _ in
      guard value != nil else { return }
      let name = storage.attribute(.hubFileName, at: at.location, effectiveRange: nil) as? String ?? ""
      out.replaceCharacters(in: NSRange(location: at.location - range.location, length: at.length), with: name)
    }
    return out as String
  }

  /// A copy's plain text names the pictures it spans, as Copy Conversation does (MA27 MA30).
  override func writeSelection(to pboard: NSPasteboard, types: [NSPasteboard.PasteboardType]) -> Bool {
    let written = super.writeSelection(to: pboard, types: types)
    if types.contains(.string) { pboard.setString(selectedRanges.map { plain($0.rangeValue) }.joined(separator: "\n"), forType: .string) }
    return written
  }
}

extension NSAttributedString.Key {
  /// The message a stretch of the conversation belongs to, by its id.
  static let hubMessage = NSAttributedString.Key("hub.message")
  /// What a person or the chat said, apart from the names and times around it: where a search's words are looked for.
  static let hubWords = NSAttributedString.Key("hub.words")
  /// A picture's file name, which a copy holds in its place.
  static let hubFileName = NSAttributedString.Key("hub.fileName")
}

/// How a message is drawn: the day when it changes, a header of who and when, the text with its attachments, and the
/// answer under it set off by a rule at its leading edge, as Mail sets off quoted text. No bubbles. A picture is drawn
/// in the text and copies as its file name; any other file is a row of its icon, its name as a link, and its kind and
/// size (MA30).
@MainActor enum MessageDrawing {
  static let size = NSFont.systemFontSize
  /// The links of file rows, which the conversation opens itself.
  static let fileScheme = "hub-attachment"
  static func link(_ a: Attachment) -> URL { URL(string: "\(fileScheme):\(a.id)")! }

  static func segment(_ s: Transcript.Segment) -> NSAttributedString {
    let m = s.message
    let out = NSMutableAttributedString()
    if s.day {
      out.append(line(m.day, font: .systemFont(ofSize: size - 2, weight: .semibold), color: .secondaryLabelColor, paragraph: paragraph(align: .center, before: 14, after: 2)))
    }
    let head = NSMutableAttributedString(string: m.who, attributes: [.font: NSFont.systemFont(ofSize: size, weight: .semibold), .foregroundColor: NSColor.labelColor])
    head.append(NSAttributedString(string: "  " + m.time, attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: size - 2, weight: .regular), .foregroundColor: NSColor.secondaryLabelColor]))
    if m.cut, let mark = m.cutMark {
      // The warning sign beside the words, never the colour alone (MA13).
      let sign = NSTextAttachment()
      sign.image = NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: mark)?
        .withSymbolConfiguration(.init(pointSize: size - 2, weight: .regular).applying(.init(paletteColors: [.systemOrange])))
      head.append(NSAttributedString(string: "  "))
      head.append(NSAttributedString(attachment: sign))
      head.append(NSAttributedString(string: " " + mark, attributes: [.font: NSFont.systemFont(ofSize: size - 2), .foregroundColor: NSColor.secondaryLabelColor]))
    }
    head.append(NSAttributedString(string: "\n"))
    head.addAttribute(.paragraphStyle, value: paragraph(before: 10, after: 2), range: NSRange(location: 0, length: head.length))
    out.append(head)
    out.append(body(m.text, color: m.hub ? .secondaryLabelColor : .labelColor, blocks: []))
    out.append(attachments(m.files, blocks: []))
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
      out.append(attachments(answer.files, blocks: [block]))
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
    out.addAttribute(.hubWords, value: true, range: NSRange(location: 0, length: out.length))
    return out
  }

  /// Each attachment on a paragraph of its own: a picture in place, anything else a row that opens it.
  private static func attachments(_ files: [Attachment], blocks: [NSTextBlock]) -> NSAttributedString {
    let out = NSMutableAttributedString()
    let style = paragraph(before: 2, after: 4, blocks: blocks)
    for a in files {
      let holder = NSTextAttachment()
      if a.kind == .image {
        holder.attachmentCell = PictureCell(a, image: AppModel.shared.attachments.picture(a))
        let picture = NSMutableAttributedString(attachment: holder)
        picture.addAttributes([.paragraphStyle: style, .hubFileName: a.fileName, .toolTip: a.fileName], range: NSRange(location: 0, length: picture.length))
        out.append(picture)
      } else {
        let icon = NSWorkspace.shared.icon(for: UTType(filenameExtension: (a.fileName as NSString).pathExtension) ?? .data)
        icon.size = NSSize(width: 32, height: 32)
        holder.image = icon
        holder.bounds = NSRect(x: 0, y: -10, width: 32, height: 32)
        let row = NSMutableAttributedString(attachment: holder)
        row.append(NSAttributedString(string: " ", attributes: [.font: NSFont.systemFont(ofSize: size)]))
        row.append(NSAttributedString(string: a.fileName, attributes: [.font: NSFont.systemFont(ofSize: size), .link: link(a)]))
        if let line = a.line {
          row.append(NSAttributedString(string: "  " + line, attributes: [.font: NSFont.systemFont(ofSize: size - 2), .foregroundColor: NSColor.secondaryLabelColor]))
        }
        row.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: row.length))
        out.append(row)
      }
      out.append(NSAttributedString(string: "\n", attributes: [.font: NSFont.systemFont(ofSize: size), .paragraphStyle: style]))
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
