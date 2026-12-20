import AppKit
import HubKit
import SwiftUI

// The Mac app (page 223): a menu bar item with the Mac's own menu, and one window, Hub Control, drawn with SwiftUI
// and AppKit only (MA01 MA04).

@main struct HubApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var app = AppModel.shared

  var body: some Scene {
    Window(Lines.macHubControl, id: "main") {
      MainWindow()
        .environment(app)
    }
    .defaultSize(width: 1180, height: 760)
    .commands { HubCommands(app: app) }

    MenuBarExtra {
      HubMenu()
        .environment(app)
    } label: {
      MenuIcon(app: app)
    }
    .menuBarExtraStyle(.menu)

    Settings {
      AppSettings()
        .environment(app)
    }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationWillFinishLaunching(_ notification: Foundation.Notification) {
    // The login item starts the app with the Mac's "launched as login item" mark, or with `-atLogin`.
    let event = NSAppleEventManager.shared().currentAppleEvent
    let atLogin = event?.eventID == AEEventID(kAEOpenApplication)
      && event?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
    // Pictures of the views open no window of their own and reach no Board.
    let pictures = UserDefaults.standard.string(forKey: "snapshots") != nil
    MainActor.assumeIsolated { AppModel.shared.startHidden = atLogin || pictures || UserDefaults.standard.bool(forKey: "atLogin") }
  }

  func applicationDidFinishLaunching(_ notification: Foundation.Notification) {
    MainActor.assumeIsolated {
      if let folder = UserDefaults.standard.string(forKey: "snapshots") { Snapshots.run(to: folder) } else { AppModel.shared.start() }
    }
  }

  /// Closing the window keeps the app in the menu bar (MA04).
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

/// The window's keyboard shortcuts, where the Mac has a usual one (MA14).
struct HubCommands: Commands {
  let app: AppModel

  var body: some Commands {
    CommandGroup(before: .sidebar) {
      Button(app.label(for: "/")) { app.open("/") }
        .keyboardShortcut("1")
      Button(app.label(for: "/chats")) { app.open("/chats") }
        .keyboardShortcut("2")
      Button(Lines.macThisMac) { app.place = .thisMac; app.stack = [] }
        .keyboardShortcut("7")
      Divider()
      Button(Lines.macRefresh) { app.refreshShown() }
        .keyboardShortcut("r")
      if let check = app.checkAgain {
        Button(check.label) { Task { await app.page("/").press(check, source: "status/" + check.id) } }
          .keyboardShortcut("r", modifiers: [.command, .shift])
          .disabled(check.disabled || !app.confirmed || app.pressing(check))
      }
      Button(Lines.macOpenInBrowser) { app.openInBrowser(app.currentPath ?? "/") }
        .keyboardShortcut("o")
        .disabled(app.address == nil)
      Button(Lines.macGoBack) { _ = app.stack.popLast() }
        .keyboardShortcut("[")
        .disabled(app.stack.isEmpty)
      Divider()
    }
  }
}
