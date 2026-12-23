import AppKit
import SwiftUI
import XCTest
@testable import HubApp

/// A disclosure row of a form opens and closes by a click anywhere on it, not only on its arrow.
@MainActor final class FoldTests: XCTestCase {
  private final class Kept: ObservableObject { @Published var open = false }
  private struct Shown: View {
    @ObservedObject var kept: Kept
    var body: some View {
      Form { Section { Fold(isExpanded: $kept.open) { EmptyView() } label: { Text(verbatim: "A") } } }.formStyle(.grouped)
    }
  }

  func testAClickAnywhereOnTheRowOpensAndClosesIt() {
    NSApplication.shared.setActivationPolicy(.accessory)
    let kept = Kept()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 120), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let hosting = NSHostingView(rootView: Shown(kept: kept))
    window.contentView = hosting
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    defer { window.close() }
    func pause(_ seconds: Double) { RunLoop.main.run(until: Date() + seconds) }
    pause(0.5)
    func click(_ x: CGFloat) {
      for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
        window.sendEvent(NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: 82), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                            windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!)
        pause(0.1)
      }
      pause(0.3)
    }
    click(300)
    XCTAssertTrue(kept.open)
    click(70)
    XCTAssertFalse(kept.open)
  }
}
