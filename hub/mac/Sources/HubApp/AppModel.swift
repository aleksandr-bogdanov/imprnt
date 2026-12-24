import AppKit
import HubKit
import Observation

// The app's state: the Board it reaches, what the Board says about itself, the summary the menu bar and the
// notifications are drawn from, the window's place, and this Mac's Hub programs.

/// A thing waiting for a person, as the menu names it: its Status row's id, its name and its state in a few words, its
/// controls, and the page it is shown on.
struct Waiting: Identifiable {
  let id: String
  let title: String
  var value: String?
  let controls: [Control]
  let path: String

  /// "Name: state", as the menu lists it (MA08).
  var line: String { [title, value].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ": ") }
}

@MainActor @Observable final class AppModel {
  static let shared = AppModel()

  let remembered = Remembered()
  private(set) var address: BoardAddress?
  private(set) var client: BoardClient?
  private(set) var meta: Meta?
  /// Why the Board gives no usable answer now; nil while it answers (MA07).
  private(set) var outage: Outage?
  private(set) var summary: Summary? { didSet { badgeDock() } }
  private(set) var summaryAt: Date?
  private(set) var looking = false
  /// A look asked for while one was under way: it runs again once that one ends.
  private var lookAgain = false

  // Finding the Board (MA05).
  private(set) var searching = false
  private(set) var found: [Found] = []
  private(set) var foundNone = false

  // The window.
  var place: Place? = .status
  /// The line of the last press sent from outside a row or a form (P4).
  let bar = PressBarModel()
  /// The chat selected on Chats, by its number: its conversation shows beside the list (MA24).
  var chat: Int?
  /// The machine selected on Machines, by its name, as a machine's name on Status picks it.
  var machine: String?
  /// The row selected on Activity, by its id: a worker opened from a notification or a link is selected there.
  var work: String?
  /// What a link selects on Accounts: a provider by Status's id ("provider:<id>"), or a person's tool logins
  /// ("tools:<person>").
  var account: String?
  /// The person selected on People, by their number.
  var person: Int?
  /// The Hub setting picked in Open Quickly, by its key: Household settings shows it, scrolled into view.
  var setting: String?
  /// The Chats filter's words, and whether it looks through the chats or every chat's messages (MA24).
  var chatsQuery = ""
  var chatsScope = ChatsScope.chats
  /// Whether Open Quickly is shown over the window.
  var quickly = false
  @ObservationIgnored private var pages: [String: PageModel] = [:]
  /// Opens the main window; set by the first view that can (SwiftUI's openWindow lives in views).
  @ObservationIgnored var openMain: (() -> Void)?
  /// Started by the login item: the app starts in the menu bar, with no window, until a person opens one (MA25).
  @ObservationIgnored var startHidden = false
  /// How many of the app's windows are open: while any is, the app shows in the Dock and the app switcher (MA04).
  @ObservationIgnored private var windowsOpen = 0
  /// Quitting: the windows closing now stay kept, to open again at the next launch.
  @ObservationIgnored var quitting = false
  @ObservationIgnored private var restored = false
  /// The conversation's attachments, fetched and kept once each (MA30).
  @ObservationIgnored private(set) var attachments: AttachmentStore!
  /// The thing waiting that Show in Hub Control asked Status to bring into view.
  var focus: String?
  /// Whether the menu bar item's menu is open: This Mac's programs are read while it or This Mac shows them.
  private var menuOpen = false
  /// The presses under way, by Board, route and fields, wherever they were sent from: the window, the panel or a
  /// notification. The same press is never sent twice at once.
  private(set) var inFlight: Set<String> = []
  /// Whether the Mac lets this app notify: nil until it answers (MA16).
  private(set) var notificationsAllowed: Bool?

  // This Mac (MA20).
  let hub = HubServices()
  private(set) var services: ServicesAnswer?
  private(set) var changing: String?
  private(set) var servicesSaid: String?
  /// The log shown under Logs, by its part.
  var logShown: String?

  let alerts = Alerts()
  private var seen = Seen()
  private var reach = Reachability()
  private var started = false
  private var staged = false

  var notifyWarnings: Bool { didSet { remembered.notifyWarnings = notifyWarnings } }
  var notifyQuestions: Bool { didSet { remembered.notifyQuestions = notifyQuestions } }
  var notifyReach: Bool { didSet { remembered.notifyReach = notifyReach } }

  private init() {
    notifyWarnings = remembered.notifyWarnings
    notifyQuestions = remembered.notifyQuestions
    notifyReach = remembered.notifyReach
    attachments = AttachmentStore(app: self)
  }

  func start() {
    guard !started else { return }
    started = true
    alerts.start(app: self)
    watchMenu()
    // With no Board yet, the window opens where its address is found or typed.
    if remembered.address == nil { place = .appSettings }
    if let opening = UserDefaults.standard.string(forKey: "openPage") { openAtLaunch(opening) }
    Task {
      if let kept = remembered.address { await use(kept) } else { await find() }
    }
    // The summary, read every 30 seconds: the menu bar and the notifications. A read only (BD65).
    Task {
      while true {
        try? await Task.sleep(for: .seconds(30))
        await look()
      }
    }
    // This Mac's programs, read once for the menu, then every 15 seconds while something shows them: each read runs
    // the Hub's program.
    Task {
      await readServices()
      while true {
        try? await Task.sleep(for: .seconds(15))
        if menuOpen || place == .programs { await readServices() }
      }
    }
  }

  // MARK: - The Board

  /// Uses an address: its meta first, then its summary. What the app remembers is per Board (MA17).
  func use(_ address: BoardAddress) async {
    if address != self.address {
      self.address = address
      client = BoardClient(address: address)
      meta = nil; summary = nil; summaryAt = nil; pages = [:]; outage = nil; inFlight = []
      seen = Seen()
      reach = Reachability()
    }
    remembered.address = address
    await probe()
    await look()
  }

  /// Whether a client is still the one in use: an answer from a Board left since is dropped.
  func current(_ asked: BoardClient) -> Bool { asked === client }

  private func probe() async {
    guard let client else { return }
    let r = await client.meta()
    guard current(client) else { return }
    switch r {
    case .ok(let m):
      meta = m
      outage = nil
      seen = remembered.seen(machine: m.machine, address: client.address)
    case .failed(let o):
      outage = o
    case .cancelled:
      break
    }
  }

  /// One look at the summary: the menu bar's state, notifications posted and taken out, the Board gone or back.
  func look() async {
    guard let client else { return }
    if looking { lookAgain = true; return }
    looking = true
    defer {
      looking = false
      if lookAgain { lookAgain = false; Task { await look() } }
    }
    // The Mac's answer about notifications comes first: what this look notifies is marked notified.
    await alerts.ready()
    if meta == nil { await probe() }
    var reach = self.reach
    let r = await Watch.look(client, seen: seen, reach: &reach, wanted: Wanted(warnings: notifyWarnings, questions: notifyQuestions), now: .now)
    guard current(client) else { return }
    self.reach = reach
    if let summary = r.summary {
      self.summary = summary
      summaryAt = .now
      if outage != nil { outage = nil }
      if let m = meta {
        seen = r.seen
        remembered.keep(seen, machine: m.machine, address: client.address)
        alerts.post(r.post, board: client.address)
        alerts.remove(r.remove, board: client.address)
      }
      // The menu offers Status's own Check again, so Status is read once the Board answers, with no window open.
      if pages["/"]?.view == nil { Task { await page("/").read(again: true) } }
    } else if let o = r.outage {
      // A Board that answers, but not with the API, is classed by its meta (MA07).
      if case .unreachable = o { outage = o } else { await probe() }
    }
    if notifyReach, let said = r.reach {
      alerts.say(said == .gone ? Lines.macGoneTenMinutes : Lines.macBoardBack)
    }
  }

  /// A page's read failed: the views stay as of their time, and the menu bar says so.
  func lost(_ o: Outage) {
    if case .unreachable = o { outage = o } else { Task { await probe() } }
  }

  /// A page answered: the Board is reachable again.
  func answered() {
    if outage != nil {
      outage = nil
      Task { await probe() }
    }
  }

  /// Looks for the Board on this Mac, then on Tailscale (MA05). One answer is used; several are offered.
  func find() async {
    searching = true
    foundNone = false
    let tailscale = await Discovery.tailscaleStatus()
    let all = await Discovery.find(Discovery.candidates(tailscale: tailscale), probe: Discovery.probe)
    searching = false
    found = all
    foundNone = all.isEmpty
    if all.count == 1 { await use(all[0].address) }
  }

  var confirmed: Bool { meta != nil && outage == nil }

  // MARK: - Pages

  // MARK: - Presses

  private func key(_ action: Action, on board: BoardAddress) -> String {
    let fields = action.fields.keys.sorted().map { "\($0)=\(action.fields[$0]!.joined(separator: ","))" }.joined(separator: "&")
    return board.shown + action.path + "?" + fields
  }

  /// Whether the same press is under way, from anywhere.
  func pressing(_ action: Action) -> Bool {
    guard let address else { return false }
    return inFlight.contains(key(action, on: address))
  }

  /// Marks a press under way; false when the same one already is.
  func begin(_ action: Action, on board: BoardAddress) -> Bool {
    inFlight.insert(key(action, on: board)).inserted
  }

  func end(_ action: Action, on board: BoardAddress) {
    inFlight.remove(key(action, on: board))
  }

  /// Puts a Board's answers and this Mac's programs in place with nothing behind them, for pictures of the views: with
  /// no client nothing reads or presses, and this Mac's Hub program is never run. A test gives a client of its own.
  func stage(address: BoardAddress, meta: Meta, summary: Summary?, services: ServicesAnswer?, client: BoardClient? = nil) {
    self.client = client
    self.address = address; self.meta = meta; self.summary = summary; summaryAt = .now
    self.services = services
    staged = true
  }

  // MARK: - Pages

  func page(_ path: String) -> PageModel {
    if let p = pages[path] { return p }
    let p = PageModel(path: path, app: self)
    pages[path] = p
    return p
  }

  /// The Board page shown in the window now: the chat selected on Chats, or the page picked.
  var currentPath: String? {
    if place == .chats, let chat { return "/chats/\(chat)" }
    return place?.path
  }

  /// Reads the page shown again now (Command-R): on Chats, the list and the chat beside it.
  func refreshShown() {
    if place == .programs { Task { await readServices() }; return }
    guard place?.native == true, let path = place?.path else { return }
    for other in place?.paths ?? [] where other != path { Task { await page(other).read() } }
    Task { await page(path).read() }
    if let current = currentPath, current != path { Task { await page(current).read() } }
  }

  /// Status's own presses, Check again and Sync now, as the Board offers them on the Status shown last.
  var statusPresses: [Action] {
    guard case .status(let s)? = pages["/"]?.view else { return [] }
    return s.controls.compactMap(\.action)
  }

  /// Status's Check again.
  var checkAgain: Action? { statusPresses.first { $0.path == "/check" } }

  /// Whether the app draws a Board path itself: a page it draws, or a chat's page (MA24).
  func native(_ path: String) -> Bool { Place(board: path)?.native == true }

  /// Picks a page in the window; its first read is an opening. Chats keeps the chat selected, as Mail keeps a message.
  func go(_ place: Place) {
    self.place = place
    if place.native { for path in place.paths { page(path).opened = true } }
  }

  /// This app in the window, from the app's menu, the menu bar item's menu and the Dock's (decision 6). The page
  /// is set first, so a window opened from nothing starts there.
  func openSettings() {
    go(.appSettings)
    showWindow()
  }

  /// Opens a Board path: in the window when the app draws it, otherwise in the browser.
  /// A person's opening: the page is read as opened, and the window comes forward, from the panel or a notification too.
  func open(_ path: String, browser: Bool = false) {
    guard !browser, var place = Place(board: path), place.native else { openInBrowser(path); return }
    let bare = PageModel.page(path)
    page(bare).opened = true
    if bare.hasPrefix("/providers/") { account = "provider:" + bare.dropFirst("/providers/".count) }
    if bare.hasPrefix("/settings/people/") {
      let n = Int(bare.dropFirst("/settings/people/".count))
      // A person's tools are their tool logins on Accounts, all of them or the one named.
      if path.hasSuffix("#tools"), let n { place = .accounts; account = "tools:\(n)" }
      else if let n, let tool = path.range(of: "#tool-").map({ String(path[$0.upperBound...]).removingPercentEncoding ?? "" }) {
        place = .accounts; account = AccountEntry.toolSelector(person: n, tool: tool)
      } else {
        person = n
        // Their mailboxes are a tab of the inspector, which keeps its tab under this name.
        if path.hasSuffix("#mail") { UserDefaults.standard.set("mail", forKey: "inspector.people.tab") }
      }
    }
    self.place = place
    if let n = Self.chatNumber(bare) { chat = n }
    if bare.hasPrefix("/workers/") { work = "worker:" + bare.dropFirst("/workers/".count) }
    if let m = path.range(of: "#machine-") { machine = String(path[m.upperBound...]) }
    showWindow()
  }

  func openInBrowser(_ path: String) {
    guard let address else { return }
    NSWorkspace.shared.open(address.page(path))
  }

  /// `-openPage <page>|chat:<n>` at launch opens the window there: a page by its name (status, chats, programs,
  /// appSettings, ...), with thismac, logs and settings kept as names of the pages that hold them now.
  private func openAtLaunch(_ name: String) {
    let kept: [String: Place] = ["thismac": .programs, "logs": .programs, "settings": .appSettings]
    if let place = kept[name] ?? Place(rawValue: name) { go(place) }
    else if name.hasPrefix("chat:") { place = .chats; chat = Int(name.dropFirst(5)) }
  }

  /// The chat a Board path shows: "/chats/5" is chat 5.
  static func chatNumber(_ path: String) -> Int? {
    path.hasPrefix("/chats/") ? Int(path.dropFirst("/chats/".count)) : nil
  }

  /// A press from a notification: the same press, sent only to the Board the notification came from, its line
  /// notified under the thing's name when it is refused or not sent (MA18). After a cold start it waits for the Board's
  /// first answer.
  func pressFromNotification(_ action: Action, board: String, about thing: String) async {
    for _ in 0..<40 where client == nil || (meta == nil && outage == nil) {
      try? await Task.sleep(for: .milliseconds(500))
    }
    guard let client, let address else { alerts.say(Lines.macCannotReach, about: thing); return }
    guard address.shown == board else { alerts.say(Lines.macOtherBoard(address: board), about: thing); return }
    guard begin(action, on: address) else { return }
    let pressed = await client.press(action)
    end(action, on: address)
    switch pressed {
    case .answer(.said(let notice)) where notice.refused: alerts.say(notice.said, about: thing)
    case .answer(.page(let v)) where v.base.notice?.refused == true: alerts.say(v.base.notice!.said, about: thing)
    case .answer(.error(_, let words)): alerts.say(words, about: thing)
    case .answer: break
    case .noAnswer: alerts.say(Lines.macPressNoAnswer, about: thing)
    case .notSent: alerts.say(outage?.line(address) ?? Lines.macCannotReach, about: thing)
    }
    await look()
  }

  // MARK: - The menu bar item's menu

  /// The things waiting, as Status counts them: warnings that offer a press or a step, questions, cut-off turns (MA08).
  var waiting: [Waiting] {
    guard let s = summary else { return [] }
    let warnings = s.warnings.filter(\.waits).map { Waiting(id: $0.id, title: $0.title, value: $0.value, controls: $0.controls, path: "/") }
    let asks = s.asks.map { Waiting(id: $0.id, title: $0.name ?? $0.title, value: $0.value, controls: $0.controls, path: "/") }
    // A cut-off turn is shown on its chat's page, where it is answered.
    let cutOff = s.cutOff.map { c in
      let link = c.controls.compactMap { if case .link(let l) = $0, !l.browser { l } else { nil } }.first
      return Waiting(id: c.id, title: c.name ?? c.title, value: c.value, controls: c.controls, path: link?.path ?? "/")
    }
    return warnings + asks + cutOff
  }

  /// A press from the menu: Status's same press, under the same control, so its line stands beside that control in the
  /// window; the menu has closed, so a line other than done is also notified under the thing's name (MA08 MA28).
  func pressFromMenu(_ action: Action, on thing: Waiting) {
    if let ask = action.confirm, !confirmed(ask, action) { return }
    let source = thing.id + "/" + action.id
    let status = page("/")
    Task {
      await status.press(action, source: source)
      if let notice = status.said[source], notice.code != .done { alerts.say(notice.said, about: thing.title) }
    }
  }

  /// The Board's yes for a press from the menu, asked in the Mac's own alert, worded as the Board's (MA14).
  private func confirmed(_ ask: String, _ action: Action) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let alert = NSAlert()
    alert.messageText = ask
    alert.addButton(withTitle: action.label).hasDestructiveAction = action.style == .danger
    alert.addButton(withTitle: Lines.macCancel)
    return alert.runModal() == .alertFirstButtonReturn
  }

  /// Show in Hub Control: the window at the thing waiting, Status scrolled to it or the chat's page.
  func show(_ thing: Waiting) {
    if thing.path == "/" { focus = thing.id }
    open(thing.path)
  }

  /// The menu reads what it shows as it opens: Status for its Check again, the summary, and This Mac's programs, each
  /// read again, which starts nothing (BD65). Menus are the system's, so their opening is the system's notification.
  private func watchMenu() {
    let center = NotificationCenter.default
    center.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main) { note in
      // A menu's tracking starts at its root; any of the app's menus opening reads again, which costs only a read.
      guard (note.object as? NSMenu)?.supermenu == nil else { return }
      MainActor.assumeIsolated {
        self.menuOpen = true
        Task {
          await self.page("/").read(again: true)
          await self.look()
          await self.readServices()
        }
      }
    }
    center.addObserver(forName: NSMenu.didEndTrackingNotification, object: nil, queue: .main) { note in
      guard (note.object as? NSMenu)?.supermenu == nil else { return }
      MainActor.assumeIsolated { self.menuOpen = false }
    }
  }

  func notificationsChanged() { notificationsAllowed = alerts.allowed }

  /// A chat in a window of its own, opened by a person (MA24): its first read is an opening.
  func openInNewWindow(_ chat: Int, with open: (Int) -> Void) {
    startHidden = false
    page("/chats/\(chat)").opened = true
    open(chat)
    NSApp.activate(ignoringOtherApps: true)
  }

  /// The chats open in windows of their own, kept by the app itself: the Mac brings windows back at launch only when
  /// the person turned off closing them on quit (MA24).
  private var chatWindows: [Int] {
    get { UserDefaults.standard.array(forKey: "chatWindows") as? [Int] ?? [] }
    set { UserDefaults.standard.set(newValue, forKey: "chatWindows") }
  }

  func chatWindowOpened(_ chat: Int) {
    windowOpened()
    if !chatWindows.contains(chat) { chatWindows.append(chat) }
  }

  func chatWindowClosed(_ chat: Int) {
    windowClosed()
    if !quitting { chatWindows.removeAll { $0 == chat } }
  }

  /// The chat windows left open at the last quit, once a launch, when the main window first shows.
  func restoreChatWindows(with open: (Int) -> Void) {
    guard !restored else { return }
    restored = true
    chatWindows.forEach(open)
  }

  func windowOpened() {
    windowsOpen += 1
    // A window the app brings back at a launch in the background stays behind what the person works in. Whoever opens one
    // by hand made the app active already; it is asked again since a change of policy can lose that.
    let active = NSApp.isActive
    NSApp.setActivationPolicy(.regular)
    if active { NSApp.activate(ignoringOtherApps: true) }
    badgeDock()
  }

  func windowClosed() {
    windowsOpen -= 1
    if windowsOpen == 0 { NSApp.setActivationPolicy(.accessory) }
  }

  func showWindow() {
    startHidden = false
    openMain?()
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: - This Mac

  func readServices() async {
    guard changing == nil, !staged else { return }
    services = await hub.read()
  }

  func change(_ change: HubServices.Change, part: String? = nil) async {
    guard changing == nil else { return }
    changing = change.rawValue + (part ?? "")
    servicesSaid = nil
    let answer = await hub.change(change, part: part)
    changing = nil
    services = answer
    if answer.ok == false || !answer.hub { servicesSaid = answer.said }
  }

  // MARK: - The menu bar

  /// The menu bar's state (MA08). Only a whole summary says nothing needs you; a Board that answers, but not with the
  /// API, says why, and only a Board that does not answer at all is "cannot reach".
  enum Mood {
    case fine, needs(Int), checking, unreachable, problem(String)
    var fine: Bool { if case .fine = self { true } else { false } }
  }

  var mood: Mood {
    if case .unreachable = outage { return .unreachable }
    guard let address else { return searching ? .checking : .unreachable }
    if let outage { return .problem(outage.line(address)) }
    guard let summary else { return .checking }
    if summary.waiting > 0 { return .needs(summary.waiting) }
    if summary.running { return .checking }
    if !summary.complete { return .problem(summary.checkedLine) }
    return .fine
  }

  /// The moment "today" is measured from; set only by pictures drawn from fixtures, whose clock is the demo Board's.
  var now: Date?

  /// Times and amounts worded in the household's zone (MA11 P5).
  var formats: Formats { Formats(zone: meta.flatMap { TimeZone(identifier: $0.zone) } ?? .current, now: now ?? .now) }

  /// A time worded in the household's zone, for the app's own lines (MA11).
  func time(_ date: Date) -> String { formats.time(date) }

  /// The Dock's badge: the number of things waiting, the menu bar's and Status's same number, while the app is in the
  /// Dock.
  func badgeDock() {
    let n = summary?.waiting ?? 0
    NSApp?.dockTile.badgeLabel = n > 0 ? String(n) : nil
  }
}
