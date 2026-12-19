import AppKit
import HubKit
import SwiftUI

// The window: a sidebar of the Board's pages in the Board's order and under its names, and This Mac (MA09 MA24); the
// page picked, drawn natively or opened in the browser.

struct MainWindow: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow
  @Environment(\.dismissWindow) private var dismissWindow

  var body: some View {
    @Bindable var app = app
    NavigationSplitView {
      Sidebar()
        .navigationSplitViewColumnWidth(min: 200, ideal: 230, max: 320)
    } detail: {
      Detail()
    }
    .tint(.board)
    .onAppear {
      app.openMain = { openWindow(id: "main") }
      // Started at login, the app stays in the menu bar: the window the Mac opens at launch is closed at once.
      if app.startHidden { app.startHidden = false; dismissWindow(id: "main"); return }
      // While the window is open the app shows in the Dock and the app switcher (MA04).
      NSApp.setActivationPolicy(.regular)
      NSApp.activate(ignoringOtherApps: true)
    }
    .onDisappear { NSApp.setActivationPolicy(.accessory) }
  }
}

struct Sidebar: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    // Picking a page in the sidebar starts at its top, never inside a chat opened before.
    List(selection: Binding(get: { app.place }, set: { picked in
      app.place = picked; app.stack = []
      if case .page(let path)? = picked { app.page(path).opened = true }
    })) {
      if let meta = app.meta {
        // The Board's Settings page heads its own tabs, so it is named once, as their heading.
        let settings = meta.settings.isEmpty ? nil : meta.nav.first { $0.path == "/settings" }
        Section {
          ForEach(meta.nav.filter { $0.path != settings?.path }) { entry in SidebarEntry(entry: entry) }
        } header: {
          Text(verbatim: Lines.macBoardPages)
        }
        if let settings {
          Section {
            ForEach(meta.settings) { entry in SidebarEntry(entry: entry) }
          } header: {
            Text(verbatim: settings.label)
          }
        }
      }
      Section {
        Label(Lines.macPrograms, systemImage: "desktopcomputer").tag(Place.thisMac)
        Label(Lines.macLogs, systemImage: "text.alignleft").tag(Place.logs)
      } header: {
        Text(verbatim: Lines.macThisMac)
      }
    }
    .safeAreaInset(edge: .bottom) { BoardFoot() }
  }
}

/// A Board page in the sidebar: picked in the window when the app draws it, otherwise opened in the browser, which
/// it says beside its name (MA24).
struct SidebarEntry: View {
  @Environment(AppModel.self) private var app
  let entry: NavEntry

  var body: some View {
    if entry.native {
      Label(entry.label, systemImage: Self.symbol(entry)).tag(Place.page(entry.path))
    } else {
      Button {
        app.openInBrowser(entry.path)
      } label: {
        HStack {
          Label(entry.label, systemImage: Self.symbol(entry))
          Spacer(minLength: 4)
          Image(systemName: "arrow.up.forward.square")
            .foregroundStyle(.tertiary)
            .accessibilityLabel(Lines.macOpensInBrowser)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .help(Lines.macOpensInBrowser)
    }
  }

  /// An SF Symbol for each page the Board names.
  static func symbol(_ entry: NavEntry) -> String {
    let symbols: [String: String] = [
      "status": "gauge.with.dots.needle.33percent", "chats": "bubble.left.and.bubble.right", "settings": "gearshape",
      "machines": "server.rack", "backup": "externaldrive", "workers": "person.2", "providers": "key", "keys": "key",
      "logs": "text.alignleft", "grafana": "chart.xyaxis.line", "people": "person.crop.circle", "agents": "cpu",
      "household": "house", "advanced": "slider.horizontal.3", "presets": "square.stack", "councils": "person.3",
    ]
    if entry.path == "/" { return "gauge.with.dots.needle.33percent" }
    let key = entry.id.split(separator: ":").last.map(String.init) ?? entry.id
    return symbols[key] ?? symbols[entry.path.split(separator: "/").last.map(String.init) ?? ""] ?? "doc.text"
  }
}

/// The sidebar's foot: the Board's zone, and its address with whether it answers (MA07 MA11).
struct BoardFoot: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      if let address = app.address {
        HStack(spacing: 5) {
          Image(systemName: app.outage == nil ? "circle.fill" : "circle.dashed")
            .font(.system(size: 7))
            .foregroundStyle(app.outage == nil ? Color.green : Color.secondary)
          Text(verbatim: address.shown).textSelection(.enabled)
        }
      }
      if let meta = app.meta {
        Text(verbatim: meta.zoneLine.isEmpty ? Lines.macTimesAre(zone: meta.zone) : meta.zoneLine)
      }
    }
    .font(.caption)
    .foregroundStyle(.secondary)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
  }
}

struct Detail: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var app = app
    Group {
      switch app.place {
      case .page(let path)?:
        if let address = app.address {
          NavigationStack(path: $app.stack) {
            PageScreen(path: path)
              .navigationDestination(for: String.self) { PageScreen(path: $0, pushed: true) }
          }
          // Another Board is another set of pages: nothing of the one left keeps reading.
          .id(address.shown + " " + path)
        } else {
          FindBoard()
        }
      case .thisMac?: ThisMacView()
      case .logs?: LogView()
      case nil: EmptyView()
      }
    }
  }
}

/// A Board page in the window, read every 10 seconds while it is shown, or sooner when the Board asks (MA12).
struct PageScreen: View {
  @Environment(AppModel.self) private var app
  let path: String
  /// Opened by a person, from a list or a link: its first read is an opening.
  var pushed = false

  var body: some View {
    let model = app.page(path)
    PageContent(model: model)
      .modifier(AskFirst(model: model))
      .navigationTitle(model.view?.base.title ?? "")
      .navigationSubtitle(app.meta?.machine ?? "")
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
      .toolbar {
        ToolbarItemGroup(placement: .primaryAction) {
          Button { Task { await model.read() } } label: {
            Label(Lines.macRefresh, systemImage: "arrow.clockwise")
          }
          .help(Lines.macRefresh)
          Button { app.openInBrowser(model.path) } label: {
            Label(Lines.macOpenInBrowser, systemImage: "safari")
          }
          .help(Lines.macOpenInBrowser)
        }
      }
      .task(id: ObjectIdentifier(model)) {
        if pushed { model.opened = true }
        while !Task.isCancelled {
          await model.read()
          try? await Task.sleep(for: .seconds(model.view?.every ?? 10))
        }
      }
  }
}

struct PageContent: View {
  @Environment(AppModel.self) private var app
  let model: PageModel

  var body: some View {
    switch model.view {
    case .status(let v)?: StatusPage(model: model, view: v)
    case .chats(let v)?: ChatsPage(model: model, view: v)
    case .chat(let v)?: ChatPage(model: model, view: v)
    case .unsupported(let base)?:
      ContentUnavailableView {
        Label(base.title, systemImage: "safari")
      } actions: {
        Button { app.openInBrowser(base.path) } label: { Text(verbatim: Lines.macOpenInBrowser) }
      }
    case nil:
      if let refused = model.refused {
        ContentUnavailableView { Label(refused, systemImage: "questionmark.folder") }
      } else if let outage = model.outage, let address = app.address {
        ContentUnavailableView { Label { Text(markdown: outage.line(address)) } icon: { Image(systemName: "network.slash") } }
      } else {
        ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
  }
}

/// Why the page is not current: the Board does not answer, or could not read its store. The page stays, as of the
/// time it was read (MA07 X19).
struct OutageBanner: View {
  @Environment(AppModel.self) private var app
  let model: PageModel

  var body: some View {
    if model.view != nil, let address = app.address, let outage = model.outage ?? app.outage {
      Banner(symbol: "network.slash", lines: [outage.line(address)] + (model.readAt.map { [Lines.macAsOf(time: app.time($0))] } ?? []))
    } else if model.view != nil, let refused = model.refused {
      Banner(symbol: "exclamationmark.triangle", lines: [refused] + (model.readAt.map { [Lines.macAsOf(time: app.time($0))] } ?? []))
    } else if let base = model.view?.base, !base.complete {
      Banner(symbol: "exclamationmark.triangle", lines: [base.notice?.said].compactMap { $0 } + (model.readAt.map { [Lines.macAsOf(time: app.time($0))] } ?? []))
    } else if let notice = model.view?.base.notice, notice.stays {
      Banner(symbol: "info.circle", lines: [notice.said])
    }
  }
}

struct Banner: View {
  let symbol: String
  let lines: [String]

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: symbol).foregroundStyle(.orange)
      VStack(alignment: .leading, spacing: 2) {
        ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
          Text(markdown: line)
            .foregroundStyle(i == 0 ? .primary : .secondary)
            .textSelection(.enabled)
        }
      }
      Spacer(minLength: 0)
    }
    .font(.callout)
    .padding(.horizontal, 16)
    .padding(.vertical, 9)
    .background(.bar)
    .overlay(alignment: .bottom) { Divider() }
  }
}
