import AppKit
import HubKit
import Observation

// The app's state: the Board it reaches, what the Board says about itself, the summary the menu bar and the
// notifications are drawn from, the window's place, and this Mac's Hub programs.

enum Place: Hashable {
  case page(String)
  case thisMac
  case logs
}

@MainActor @Observable final class AppModel {
  static let shared = AppModel()

  let remembered = Remembered()
  private(set) var address: BoardAddress?
  private(set) var client: BoardClient?
  private(set) var meta: Meta?
  /// Why the Board gives no usable answer now; nil while it answers (MA07).
  private(set) var outage: Outage?
  private(set) var summary: Summary?
  private(set) var summaryAt: Date?
  private(set) var looking = false

  // Finding the Board (MA05).
  private(set) var searching = false
  private(set) var found: [Found] = []
  private(set) var foundNone = false

  // The window.
  var place: Place? = .page("/")
  var stack: [String] = []
  @ObservationIgnored private var pages: [String: PageModel] = [:]
  /// Opens the main window; set by the first view that can (SwiftUI's openWindow lives in views).
  @ObservationIgnored var openMain: (() -> Void)?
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

  var notifyWarnings: Bool { didSet { remembered.notifyWarnings = notifyWarnings } }
  var notifyQuestions: Bool { didSet { remembered.notifyQuestions = notifyQuestions } }
  var notifyReach: Bool { didSet { remembered.notifyReach = notifyReach } }

  private init() {
    notifyWarnings = remembered.notifyWarnings
    notifyQuestions = remembered.notifyQuestions
    notifyReach = remembered.notifyReach
  }

  func start() {
    guard !started else { return }
    started = true
    alerts.start(app: self)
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
    Task {
      while true {
        await readServices()
        try? await Task.sleep(for: .seconds(15))
      }
    }
  }

  // MARK: - The Board

  /// Uses an address: its meta first, then its summary. What the app remembers is per Board (MA17).
  func use(_ address: BoardAddress) async {
    if address != self.address {
      self.address = address
      client = BoardClient(address: address)
      meta = nil; summary = nil; pages = [:]; outage = nil
      reach = Reachability()
    }
    remembered.address = address
    await probe()
    await look()
  }

  private func probe() async {
    guard let client else { return }
    switch await client.meta() {
    case .ok(let m):
      meta = m
      outage = nil
      seen = remembered.seen(machine: m.machine, address: client.address)
    case .failed(let o):
      outage = o
    }
  }

  /// One look at the summary: the menu bar's state, notifications posted and taken out, the Board gone or back.
  func look() async {
    guard let client, !looking else { return }
    looking = true
    defer { looking = false }
    if meta == nil { await probe() }
    var reach = self.reach
    let r = await Watch.look(client, seen: seen, reach: &reach, wanted: Wanted(warnings: notifyWarnings, questions: notifyQuestions), now: .now)
    self.reach = reach
    if let summary = r.summary {
      self.summary = summary
      summaryAt = .now
      if outage != nil { outage = nil }
      if meta != nil {
        seen = r.seen
        if let m = meta { remembered.keep(seen, machine: m.machine, address: client.address) }
        alerts.post(r.post)
        alerts.remove(r.remove)
      }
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

  func page(_ path: String) -> PageModel {
    if let p = pages[path] { return p }
    let p = PageModel(path: path, app: self)
    pages[path] = p
    return p
  }

  /// The page shown in the window now.
  var currentPath: String? {
    if let last = stack.last { return last }
    if case .page(let p) = place { return p }
    return nil
  }

  /// A Board page's name as the Board's menu says it.
  func label(for path: String) -> String {
    meta?.nav.first { $0.path == path }?.label ?? ""
  }

  /// Reads the page shown again now (⌘R).
  func refreshShown() {
    switch place {
    case .thisMac?: Task { await readServices() }
    default: if let path = currentPath { Task { await page(path).read() } }
    }
  }

  /// Status's Check again, as the Board offers it on the Status shown last.
  var checkAgain: Action? {
    guard case .status(let s)? = pages["/"]?.view else { return nil }
    return s.controls.first?.action
  }

  /// Whether the app draws a Board path itself: a page the API has, or a chat's page (MA24).
  func native(_ path: String) -> Bool {
    let bare = PageModel.page(path).components(separatedBy: "#")[0]
    if bare == "/" || bare == "/chats" || bare.hasPrefix("/chats/") { return true }
    return meta?.nav.contains { $0.native && $0.path == bare } ?? false
  }

  /// Opens a Board path: in the window when the app draws it, otherwise in the browser.
  func open(_ path: String, browser: Bool = false) {
    if browser || !native(path) { openInBrowser(path); return }
    let bare = PageModel.page(path)
    if bare == "/" || bare == "/chats" || meta?.nav.contains(where: { $0.path == bare }) == true {
      place = .page(bare); stack = []
    } else {
      if case .page("/chats") = place {} else { place = .page("/chats") }
      stack = [bare]
    }
  }

  func openInBrowser(_ path: String) {
    guard let address else { return }
    NSWorkspace.shared.open(address.page(path))
  }

  /// `-openPage status|chats|chat:<n>|thismac|logs` at launch opens the window there.
  private func openAtLaunch(_ name: String) {
    switch name {
    case "chats": place = .page("/chats")
    case "thismac": place = .thisMac
    case "logs": place = .logs
    default:
      if name.hasPrefix("chat:") { place = .page("/chats"); stack = ["/chats/" + name.dropFirst(5)] }
    }
  }

  /// A press from a notification: the same press, its line notified when it is refused (MA18).
  func pressFromNotification(_ action: Action) async {
    guard let client else { return }
    switch await client.press(action) {
    case .answer(.said(let notice)) where notice.refused: alerts.say(notice.said)
    case .answer(.page(let v)) where v.base.notice?.refused == true: alerts.say(v.base.notice!.said)
    case .answer(.error(_, let words)): alerts.say(words)
    case .noAnswer: alerts.say(Lines.macPressNoAnswer)
    default: break
    }
    await look()
  }

  /// The menu bar's Check again and the like: the press, then the summary read again.
  func pressFromMenu(_ action: Action) async {
    let status = page("/")
    await status.press(action, source: "menu:" + action.id)
    await look()
  }

  func notificationsChanged() { notificationsAllowed = alerts.allowed }

  func showWindow() {
    openMain?()
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: - This Mac

  func readServices() async {
    guard changing == nil else { return }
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
  enum Mood { case fine, needs(Int), checking, unreachable, problem(String) }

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

  /// A time worded in the household's zone, for the app's own lines (MA11).
  func time(_ date: Date) -> String {
    let f = DateFormatter()
    f.timeZone = meta.flatMap { TimeZone(identifier: $0.zone) } ?? .current
    f.dateStyle = Calendar.current.isDateInToday(date) ? .none : .short
    f.timeStyle = .short
    return f.string(from: date)
  }
}
