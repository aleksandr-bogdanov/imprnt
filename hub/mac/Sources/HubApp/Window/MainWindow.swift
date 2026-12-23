import AppKit
import HubKit
import SwiftUI

// The window: a sidebar of the app's pages by task (MA09), the page picked, and under every page the press bar (P4).
// Chats adds a column between them, its list, as Mail lists mail.

struct MainWindow: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow
  @Environment(\.dismissWindow) private var dismissWindow
  @AppStorage(SidebarDesign.key) private var design = SidebarDesign.today

  var body: some View {
    let sidebar = Sidebar(design: design).navigationSplitViewColumnWidth(min: 180, ideal: 210, max: 300)
    // Chats splits the window in three, as Mail does; every other page in two. A ZStack, not a Group, so what follows
    // happens once for the window, not again at each change between the two.
    ZStack {
      // Another structure names and places every page anew, so what shows is made anew with it, on a page it has.
      Group {
        if app.place == .chats, let address = app.address {
          // Another Board is another set of pages: nothing of the one left keeps reading.
          ChatsScreen(sidebar: sidebar).id(address.shown)
        } else {
          NavigationSplitView {
            sidebar
          } detail: {
            Detail()
              .safeAreaInset(edge: .bottom, spacing: 0) { PressBar() }
          }
        }
      }
      .id(design)
    }
    .onChange(of: design, initial: true) { if let place = app.place, design.shown(place) != place { app.go(place) } }
    .sheet(isPresented: Bindable(app).quickly) { OpenQuickly() }
    .onAppear {
      app.openMain = { openWindow(id: "main") }
      // Started at login, the app stays in the menu bar: the window the Mac opens at launch is closed at once.
      if app.startHidden { dismissWindow(id: "main"); return }
      app.windowOpened()
      app.restoreChatWindows { openWindow(id: ChatWindow.id, value: $0) }
    }
    .onDisappear { if !app.startHidden { app.windowClosed() } }
  }
}

extension Place {
  var symbol: String {
    switch self {
    case .status: "gauge.with.dots.needle.33percent"
    case .chats: "bubble.left.and.bubble.right"
    case .activity: "waveform.path.ecg"
    case .machines: "server.rack"
    case .accounts: "key"
    case .backup: "externaldrive"
    case .presets: "cpu"
    case .people: "person.2"
    case .hubSettings, .householdRules: "house"
    case .chatDefaults: "slider.horizontal.3"
    case .charts: "chart.xyaxis.line"
    case .programs: "desktopcomputer"
    case .appSettings: "gearshape"
    }
  }
}

/// Navigation only: every row selects a page, none acts as a button. The daily pages head it with no group name; the
/// groups below fold, and stay as they were left.
struct Sidebar: View {
  @Environment(AppModel.self) private var app
  let design: SidebarDesign

  var body: some View {
    List(selection: Binding(get: { app.place }, set: { if let picked = $0 { app.go(picked) } })) {
      ForEach(design.groups) { group in
        if let title = group.title {
          Fold(id: group.id, title: title) { rows(group.places) }
        } else {
          Section { rows(group.places) }
        }
      }
    }
    .listStyle(.sidebar)
    .safeAreaInset(edge: .bottom, spacing: 0) { BoardFoot() }
  }

  private func rows(_ places: [Place]) -> some View {
    ForEach(places) { place in
      Label(design.title(place), systemImage: place.symbol)
        .badge(place == .status ? app.summary?.waiting ?? 0 : 0)
        .tag(place)
        .contextMenu {
          // Only a page the app does not draw opens in the browser: every other is whole in the window.
          if let path = place.path, !place.native {
            Button { app.openInBrowser(path) } label: { Text(verbatim: Lines.macOpenInBrowser) }
              .disabled(app.address == nil)
          }
        }
    }
  }

  /// A group that folds, kept for the window under the group's own name.
  private struct Fold<Rows: View>: View {
    let title: String
    @ViewBuilder let rows: () -> Rows
    @SceneStorage private var open: Bool

    init(id: String, title: String, @ViewBuilder rows: @escaping () -> Rows) {
      self.title = title
      self.rows = rows
      _open = SceneStorage(wrappedValue: true, "sidebar." + id)
    }

    var body: some View {
      Section(isExpanded: $open) { rows() } header: { Text(verbatim: title) }
    }
  }
}

/// The sidebar's foot: the Board's machine and whether it answers, its address and version in the tooltip, and the
/// household's zone only when it is not this Mac's (MA07 MA11). Not a button: App settings is the row above it.
struct BoardFoot: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    if let address = app.address {
      VStack(alignment: .leading, spacing: 3) {
        Label {
          Text(verbatim: app.meta?.machine ?? address.shown)
        } icon: {
          Image(systemName: app.outage == nil && app.meta != nil ? "circle.fill" : "circle.dashed")
            .imageScale(.small)
            .foregroundStyle(app.outage == nil && app.meta != nil ? Color.green : Color.secondary)
        }
        if let meta = app.meta, meta.zone != TimeZone.current.identifier {
          Text(verbatim: Lines.macTimesAre(zone: meta.zone))
        }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .help([address.shown, app.meta?.hub].compactMap { $0 }.joined(separator: "\n"))
    }
  }
}

struct Detail: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    switch app.place {
    case .programs?: HubProgramsPage()
    case .appSettings?: AppSettingsPage()
    case let place? where app.address == nil: NoBoardPage(place: place)
    case let place? where place.native:
      if let path = place.path, let address = app.address {
        // Another Board is another set of pages: nothing of the one left keeps reading.
        Group {
          switch place {
          case .activity: ActivityScreen()
          case .machines: MachinesScreen()
          case .accounts: AccountsScreen()
          case .people: PeopleScreen()
          case .presets: PresetsScreen()
          case .hubSettings, .chatDefaults, .householdRules, .charts: HubSettingsScreen(place: place).id(place)
          case .backup: BackupScreen()
          default: PageScreen(path: path)
          }
        }
        .id(address.shown + " " + path)
      }
    case let place?: NotNativePage(place: place)
    case nil: EmptyView()
    }
  }
}

/// A page the app does not draw yet: its name, and the Board's page one press away (MA24 P10). It reads nothing: the
/// API has no view of it yet.
struct NotNativePage: View {
  @Environment(AppModel.self) private var app
  let place: Place

  var body: some View {
    ContentUnavailableView {
      Label(place.title, systemImage: place.symbol)
    } actions: {
      Button { if let path = place.path { app.openInBrowser(path) } } label: { Text(verbatim: Lines.macOpenInBrowser) }
        .keyboardShortcut(.defaultAction)
    }
    .navigationTitle(place.title)
  }
}

/// A Board page with no Board address yet: find it, or type it in App settings, the address's one home (MA05).
struct NoBoardPage: View {
  @Environment(AppModel.self) private var app
  let place: Place

  var body: some View {
    ContentUnavailableView {
      Label(Lines.macNoBoardTitle, systemImage: "network.slash")
    } actions: {
      Button { Task { await app.find() } } label: { Text(verbatim: Lines.macFindBoard) }
        .keyboardShortcut(.defaultAction)
        .disabled(app.searching)
      Button { app.go(.appSettings) } label: { Text(verbatim: Place.appSettings.title) }
    }
    .navigationTitle(place.title)
  }
}

/// A Board page in the window, read again while it is shown. Its subtitle is the page's own to set (Status: when it
/// was checked).
struct PageScreen: View {
  @Environment(AppModel.self) private var app
  let path: String

  var body: some View {
    let model = app.page(path)
    PageContent(model: model)
      .modifier(AskFirst(model: model))
      .navigationTitle(model.view?.base.title ?? "")
      .safeAreaInset(edge: .top, spacing: 0) { OutageBanner(model: model) }
      .readsAgain(model)
  }
}

extension View {
  /// A Board page read every 10 seconds while it is shown, or sooner when the Board asks (MA12).
  func readsAgain(_ model: PageModel) -> some View {
    task(id: ObjectIdentifier(model)) {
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
    // Drawn by their own screens, which show this only until the first read.
    case .chats?, .chat?, .workers?, .worker?, .machines?, .settings?, .agents?, .keys?, .provider?, .people?, .person?, .personAdd?, .backup?, .logs?, .search?: EmptyView()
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
    .padding()
    .background(.bar)
    .overlay(alignment: .bottom) { Divider() }
  }
}
