import AppKit
import HubKit
import SwiftUI

// The menu bar item (MA08): the Hub's state as an icon, and the Mac's own menu, which the system draws with its own
// highlighting and shortcuts: the state with Check again, each thing waiting by its name with its presses, this Mac's
// Hub programs, and Open Hub Control, Open in Browser, Settings and Quit.

struct MenuIcon: View {
  let app: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Group {
      switch app.mood {
      case .fine:
        Image(systemName: "circle.hexagongrid")
      case .needs(let n):
        HStack {
          Image(systemName: "circle.hexagongrid.fill")
          Text(verbatim: String(n))
        }
      case .checking:
        Image(systemName: "circle.hexagongrid").symbolEffect(.pulse, options: .repeating)
      case .unreachable:
        Image(systemName: "circle.dashed")
      case .problem:
        Image(systemName: "exclamationmark.circle")
      }
    }
    .onAppear { if app.openMain == nil { app.openMain = { openWindow(id: "main") } } }
  }
}

struct HubMenu: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    // A menu's lines of text are the system's disabled items.
    Text(markdown: stateLine)
    if let failed = app.summary?.failed { Text(markdown: failed) }
    if let check = app.checkAgain {
      // The same press as Status's toolbar: its line goes to the window's press bar (P4).
      Button { Task { await app.page("/").pressToBar(check, source: "status/" + check.id) } } label: { Text(verbatim: check.label) }
        .keyboardShortcut("r", modifiers: [.command, .shift])
        .disabled(check.disabled || !app.confirmed || app.pressing(check))
    }

    Divider()
    let waiting = app.waiting
    if waiting.isEmpty {
      if app.mood.fine { Text(verbatim: Lines.macFine) }
    } else {
      Section {
        ForEach(waiting) { WaitingMenu(thing: $0) }
      } header: {
        Text(verbatim: waiting.count == 1 ? Lines.macNeedsYouOne : Lines.macNeedsYou(n: String(waiting.count)))
      }
    }

    // This Mac's programs: one line while all run, else one line for each stopped.
    if let s = app.services, s.hub {
      Divider()
      if s.parts.allSatisfy(\.running) {
        Text(verbatim: SidebarDesign.current == .today ? Lines.macHubRunning : Lines.macHubProgramsRunning)
      } else {
        ForEach(s.parts.filter { !$0.running }) { Text(verbatim: $0.line) }
      }
    }

    Divider()
    Button {
      app.openMain = { openWindow(id: "main") }
      app.showWindow()
    } label: {
      Text(verbatim: Lines.macOpenHubControl)
    }
    .keyboardShortcut("0")
    Button { app.openInBrowser("/") } label: { Text(verbatim: Lines.macOpenInBrowser) }
      .keyboardShortcut("o")
      .disabled(app.address == nil)
    Button {
      app.openMain = { openWindow(id: "main") }
      app.openSettings()
    } label: {
      Text(verbatim: Lines.macSettings)
    }
    .keyboardShortcut(",")
    Divider()
    Button { NSApp.terminate(nil) } label: { Text(verbatim: Lines.macQuit) }
      .keyboardShortcut("q")
  }

  /// When the Hub was last checked, or checking, or why the Board does not answer (MA07 MA08). The time is the app's
  /// own wording of the check's exact time, in the household's zone.
  private var stateLine: String {
    switch app.mood {
    case .unreachable: return app.address.flatMap { a in app.outage.map { $0.line(a) } } ?? Lines.macCannotReach
    case .problem(let line): return line
    case .fine, .needs, .checking:
      guard let summary = app.summary, !summary.running, let at = summary.checked?.at else { return Lines.macChecking }
      return Lines.macCheckedAt(time: app.formats.time(at))
    }
  }
}

/// One thing waiting, under its own name: every press it offers, as on the Board, and Show in Hub Control.
struct WaitingMenu: View {
  @Environment(AppModel.self) private var app
  let thing: Waiting

  var body: some View {
    Menu {
      ForEach(thing.controls) { control in
        switch control {
        case .press(let action):
          Button(role: action.style == .danger ? .destructive : nil) { app.pressFromMenu(action, on: thing) } label: { Text(verbatim: action.label) }
            .disabled(action.disabled || !app.confirmed || app.pressing(action))
        case .link(let link):
          Button { app.open(link.path, browser: link.browser) } label: { Text(verbatim: link.label) }
        case .unsupported(_, let label, let path):
          Button { app.openInBrowser(path) } label: { Text(verbatim: label) }
        }
      }
      if !thing.controls.isEmpty { Divider() }
      Button { app.show(thing) } label: { Text(verbatim: Lines.macShowInHubControl) }
    } label: {
      Text(markdown: thing.line)
    }
  }
}
