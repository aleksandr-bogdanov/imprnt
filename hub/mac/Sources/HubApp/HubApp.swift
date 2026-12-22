import AppKit
import HubKit
import SwiftUI

// The Mac app (page 223): a menu bar item with the Mac's own menu, and one window, Hub Control, drawn with SwiftUI
// and AppKit only (MA01 MA04).

@main struct HubApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @State private var app = AppModel.shared

  init() {
    #if DESIGN_OPTIONS
    DesignOptions.startRecommended()
    #endif
  }

  var body: some Scene {
    Window(Lines.macHubControl, id: "main") {
      MainWindow()
        .environment(app)
    }
    .defaultSize(width: 1180, height: 760)
    .commands {
      HubCommands(app: app)
      #if DEBUG || DESIGN_OPTIONS
      DesignOptions()
      #endif
    }

    // A chat in a window of its own, by the chat's id, so two can sit side by side; the Mac opens them again at launch.
    WindowGroup(id: ChatWindow.id, for: Int.self) { $chat in
      if let chat { ChatWindow(chat: chat).environment(app) }
    }
    .defaultSize(width: 820, height: 760)

    WindowGroup(id: BackupHistoryWindow.id, for: Int.self) { copy in
      BackupHistoryWindow(copy: copy.wrappedValue)
        .environment(app)
    }
    .defaultSize(width: 640, height: 560)

    MenuBarExtra {
      HubMenu()
        .environment(app)
    } label: {
      MenuIcon(app: app)
    }
    .menuBarExtraStyle(.menu)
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
    // Pictures are drawn off screen while a person works: no Dock icon, and the app never takes the focus.
    if pictures { NSApp.setActivationPolicy(.accessory) }
    MainActor.assumeIsolated { AppModel.shared.startHidden = atLogin || pictures || UserDefaults.standard.bool(forKey: "atLogin") }
  }

  func applicationDidFinishLaunching(_ notification: Foundation.Notification) {
    MainActor.assumeIsolated {
      if let folder = UserDefaults.standard.string(forKey: "snapshots") { Snapshots.run(to: folder) } else { AppModel.shared.start() }
    }
  }

  /// The chat windows open as the app quits open again at the next launch (MA24).
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    MainActor.assumeIsolated { AppModel.shared.quitting = true }
    return .terminateNow
  }

  /// Closing the window keeps the app in the menu bar (MA04).
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// A click on the Dock icon brings the window forward where it was left.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    MainActor.assumeIsolated { AppModel.shared.showWindow() }
    return false
  }

  /// The Dock's menu: Settings, as in the app's menu (decision 6).
  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    let menu = NSMenu()
    menu.addItem(NSMenuItem(title: Lines.macSettings, action: #selector(openSettings), keyEquivalent: ""))
    menu.items.forEach { $0.target = self }
    return menu
  }

  @objc private func openSettings() {
    MainActor.assumeIsolated { AppModel.shared.openSettings() }
  }
}

/// The app's menus (P8 MA14): Settings in the app menu; the View menu's Refresh, sidebar and inspector; Go, every page
/// with its shortcut; and Hub, Status's own presses and the Board in the browser. Every command a page offers is also
/// here, with the Mac's usual shortcut where one exists.
struct HubCommands: Commands {
  let app: AppModel
  @FocusedValue(\.hubInspector) private var inspector
  @FocusedValue(\.hubChat) private var chat
  @FocusedValue(\.hubChatsSort) private var chatsSort
  @FocusedValue(\.hubFilter) private var filter
  @Environment(\.openWindow) private var openWindow
  @AppStorage(SidebarDesign.key) private var design = SidebarDesign.today

  var body: some Commands {
    CommandGroup(replacing: .appSettings) {
      Button(Lines.macSettings) { app.openSettings() }
        .keyboardShortcut(",")
    }

    // Edit > Find, as every Mac app has it: Command-F acts on what has the keyboard, as the conversation's find bar.
    // Filter, Option-Command-F, puts the keyboard in Chats' filter, as Mail's Mailbox Search.
    TextEditingCommands()
    CommandGroup(after: .textEditing) {
      Button(Lines.macFilter) { filter?() }
        .keyboardShortcut("f", modifiers: [.option, .command])
        .disabled(filter == nil)
    }
    SidebarCommands()
    CommandGroup(before: .sidebar) {
      Button(Lines.macRefresh) { app.refreshShown() }
        .keyboardShortcut("r")
      Button(inspector?.shown.wrappedValue == true ? Lines.macHideInspector : Lines.macShowInspector) {
        inspector?.shown.wrappedValue.toggle()
      }
      .keyboardShortcut("i", modifiers: [.option, .command])
      .disabled(inspector == nil)
      if let inspector, inspector.tabs.count > 1 {
        ForEach(Array(inspector.tabs.prefix(3).enumerated()), id: \.element.id) { i, tab in
          Button(tab.title) { inspector.select(tab.id); inspector.shown.wrappedValue = true }
            .keyboardShortcut(KeyEquivalent(Character(String(i + 1))), modifiers: [.option, .command])
        }
      }
      Divider()
      // The Chats list's sort, where Mail and Notes keep theirs.
      if let chatsSort {
        Picker(selection: chatsSort) {
          ForEach(ChatsSort.allCases) { Text(verbatim: $0.title).tag($0) }
        } label: {
          Text(verbatim: Lines.macSortBy)
        }
        Divider()
      }
    }

    CommandMenu(Lines.macGoMenu) {
      ForEach(design.places) { place in
        Button(design.title(place)) { app.go(place); app.showWindow() }
          .keyboardShortcut(design.digit(place).map { KeyboardShortcut(KeyEquivalent($0)) })
      }
      Divider()
      Button(Lines.macOpenQuickly) { app.quickly = true; app.showWindow() }
        .keyboardShortcut("o", modifiers: [.command, .shift])
      // Dashboards are Grafana's web pages: the Board names them when they are set up, and they open in the browser.
      if let dashboards = app.meta?.nav.first(where: { $0.path == "/dashboards" }) {
        Divider()
        Button(dashboards.label) { app.openInBrowser(dashboards.path) }
      }
    }

    CommandMenu(Lines.macChatMenu) { ChatMenu(chat: chat) { app.openInNewWindow($0) { openWindow(id: ChatWindow.id, value: $0) } } }

    CommandMenu(Lines.macGroupHub) {
      ForEach(app.statusPresses, id: \.id) { action in
        Button(action.label) { Task { await app.page("/").pressToBar(action, source: "status/" + action.id) } }
          .keyboardShortcut(action.path == "/check" ? KeyboardShortcut("r", modifiers: [.command, .shift]) : nil)
          .disabled(action.disabled || !app.confirmed || app.pressing(action))
      }
      Divider()
      Button(Lines.macOpenInBrowser) { app.openInBrowser(app.currentPath ?? "/") }
        .keyboardShortcut("o")
        .disabled(app.address == nil)
    }
  }
}
