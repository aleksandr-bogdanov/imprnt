import AppKit
import SwiftUI
import XCTest

/// A Board answer from the API's fixtures.
func fixture(_ name: String) throws -> Data {
  let folder = ProcessInfo.processInfo.environment["IMPRNT_API_FIXTURES"].map { URL(fileURLWithPath: $0) }
    ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
  return try Data(contentsOf: folder.appendingPathComponent(name + ".json"))
}

final class KeyWindow: NSWindow {
  // The window never takes the keyboard from the person at this Mac; a text view tracks a press fully only in a key window.
  override var isKeyWindow: Bool { true }
}

/// XCTest, for its tests run on the main thread itself: a press followed inside one still serves the main queue, as in the
/// app.
@MainActor class PressTests: XCTestCase {
  private(set) var window: NSWindow!

  /// Runs the app's own loop until the work is done.
  func waiting<T>(_ work: @escaping @MainActor () async throws -> T) throws -> T {
    var result: Result<T, Error>?
    Task { do { result = .success(try await work()) } catch { result = .failure(error) } }
    while result == nil { pause(0.01) }
    return try result!.get()
  }

  func pause(_ seconds: Double) { RunLoop.main.run(until: Date() + seconds) }

  /// The view in a window off every screen.
  func show(_ view: some View) {
    window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: view)
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    addTeardownBlock { @MainActor in self.window.close() }
    pause(0.5)
  }

  func find<V: NSView>(_ type: V.Type, in view: NSView, where fits: (V) -> Bool = { _ in true }) -> V? {
    if let v = view as? V, fits(v) { return v }
    for v in view.subviews { if let found = find(type, in: v, where: fits) { return found } }
    return nil
  }

  /// AppKit follows a press in a text view until the mouse comes up, and asks the view's window for each event, so a
  /// view taken from its window before that leaves it asking nothing, forever.
  ///
  /// The mouse goes down on the selected text of the window's field, `during` runs, the mouse moves and, once all that
  /// follows has been drawn, comes up.
  func press(during: @escaping @MainActor () -> Void) throws {
    let field = try XCTUnwrap(find(NSTextField.self, in: window.contentView!) { $0.isEditable })
    window.makeFirstResponder(field)
    let editor = try XCTUnwrap(field.currentEditor() as? NSTextView)
    let text = editor.firstRect(forCharacterRange: editor.selectedRange(), actualRange: nil)
    let spot = window.convertPoint(fromScreen: NSPoint(x: text.midX, y: text.midY))
    let number = window.windowNumber
    func mouse(_ type: NSEvent.EventType, _ x: CGFloat) -> NSEvent {
      NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: spot.y), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                         windowNumber: number, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
    }
    let ended = DispatchSemaphore(value: 0)
    Thread.detachNewThread {
      if ended.wait(timeout: .now() + 10) == .timedOut { fatalError("the press in the field never ended") }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { during() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { NSApp.postEvent(mouse(.leftMouseDragged, spot.x - 8), atStart: false) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { NSApp.postEvent(mouse(.leftMouseUp, spot.x - 8), atStart: false) }
    editor.mouseDown(with: mouse(.leftMouseDown, spot.x))
    ended.signal()
    XCTAssertTrue(editor.window === window)
  }
}
