import AppKit
import HubKit
import SwiftUI

// Pictures of the window's views drawn from the Board API's fixtures, light and dark, with no Board behind them, so a
// view can be looked at without a running Hub. Run from hub/mac:
//
//   swift run HubApp -snapshots /path/to/folder [-fixtures /path/to/fixtures] [-only chats,chat-]
//
// It writes one PNG per view and appearance (status-light.png, chats-dark.png, ...), or only those whose names start
// with one of `-only`'s, and quits. The fixtures default to
// hub/src/board/api/fixtures; `bun hub/src/board/api/fixtures-dump.ts` from the repo root makes them again.

@MainActor enum Snapshots {
  static let size = NSSize(width: 1180, height: 760)

  /// A picture: its file name, and what to show in the window or, for a view outside it, the view itself.
  struct Shot {
    let name: String
    var place: Place?
    /// The chat selected on Chats, the row on Activity or the machine on Machines, and the page's inspector tab.
    var chat: Int?
    var work: String? = nil
    var machine: String? = nil
    /// What a link selected on Accounts, and the person selected on People.
    var account: String? = nil
    var person: Int? = nil
    var tab: String?
    var view: AnyView?
    /// A page taller than the window, drawn whole.
    var height: CGFloat? = nil
    /// The answers the pages show in this picture, when not the fixtures' own.
    var page: Page? = nil
    var more: [Page] = []
    /// The summary the sidebar and the menu count from in this picture.
    var summary: Summary? = nil
    /// The window wider than the usual, and Chats' inspector hidden.
    var width: CGFloat? = nil
    var inspector = true
    /// The words in Chats' filter, its Messages scope picked.
    var search: String? = nil
    /// The page's own kept choices, such as Household settings' Common or All.
    var defaults: [String: Any] = [:]
    /// The setting Household settings scrolls to, the choices of Progress in chat shown there, and the seconds after which a
    /// playing picture is taken, one file each.
    var setting: String? = nil
    var progress: ProgressScene.Choices? = nil
    var times: [Double] = []
    /// Whether the picture is drawn dark as well as light.
    var dark = true
    /// A sheet: drawn at its own size, not the window's.
    var sheet = false
  }

  static func run(to folder: String) {
    let out = URL(fileURLWithPath: (folder as NSString).expandingTildeInPath, isDirectory: true)
    try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let fixtures = UserDefaults.standard.string(forKey: "fixtures").map { URL(fileURLWithPath: $0) }
      ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
    let app = AppModel.shared
    // The pictures in the conversation come from the fixtures, kept beside the snapshots, never in the app's own caches.
    app.attachments.caches = out.appendingPathComponent("attachments", isDirectory: true)
    try? FileManager.default.removeItem(at: app.attachments.caches)
    app.attachments.source = { a in try? Data(contentsOf: fixtures.appendingPathComponent("files").appendingPathComponent(a.id)) }
    // The demo Board's clock, so the fixtures' times read as they do on it: today's as times of day.
    app.now = Formats.date("2026-12-12T18:40:00Z")
    do {
      let data = { (name: String) in try Data(contentsOf: fixtures.appendingPathComponent(name + ".json")) }
      let page = { (name: String) throws -> Page in
        guard case .page(let p) = try JSONDecoder().decode(Answer.self, from: data(name)) else { throw CocoaError(.coderReadCorrupt) }
        return p
      }
      // This Mac as a main machine with one program stopped, its Board log a few lines long.
      let log = out.appendingPathComponent("board.log")
      try (1...12).map { "2026-12-12T19:\(String(format: "%02d", $0 + 20)):00 board \($0)" }.joined(separator: "\n").write(to: log, atomically: true, encoding: .utf8)
      let parts: [[String: Any]] = [("database", Lines.macPartDatabase, true), ("board", Lines.macPartBoard, true), ("chats", Lines.macPartChats, true),
                                    ("repair", Lines.macPartRepair, false)].map { part, label, running in
        ["part": part, "label": label, "running": running,
         "line": running ? Lines.macProgramRunning(program: label) : Lines.macProgramStopped(program: label)]
      }
      let services = ServicesAnswer.parse(try JSONSerialization.data(withJSONObject: [
        "hub": true, "kind": "main", "machine": "pi", "parts": parts,
        "logs": [["part": "board", "path": log.path], ["part": "chats", "path": log.path]],
      ] as [String: Any]))
      app.stage(address: BoardAddress("demo.invalid:1337")!, meta: try JSONDecoder().decode(Meta.self, from: data("meta")),
                summary: try JSONDecoder().decode(Summary.self, from: data("summary")), services: services)
      var shots: [Shot] = []
      for name in ["status", "chats", "chat-open", "chat-gone", "chat-archived", "chat-cut-off", "chat-paused", "chat-own", "workers", "worker-working", "worker-done", "machines",
                   "settings-chats", "settings-household", "press-agents-done",
                   "keys", "provider-claude-code", "provider-codex", "provider-key-openrouter", "people", "person-1", "person-2", "person-add", "backup", "logs", "chats-search"] {
        let p = try page(name)
        app.page(p.base.path).show(p)
      }
      shots.append(Shot(name: "status", place: .status))
      shots.append(Shot(name: "chats", place: .chats))
      // A chat beside the list, on each inspector tab; then an archived one and one whose channel was deleted.
      for tab in ChatInspector.tabs.map(\.id) { shots.append(Shot(name: "chat-" + tab, place: .chats, chat: 5, tab: tab)) }
      shots.append(Shot(name: "chat-archived", place: .chats, chat: 9, tab: "overview"))
      shots.append(Shot(name: "chat-gone", place: .chats, chat: 10, tab: "settings"))
      shots.append(Shot(name: "chat-cut-off", place: .chats, chat: 6, tab: "overview"))
      // A chat with two settings of its own, the rest followed from the household in grey (BD75).
      if case .chat(let own) = try page("chat-own") { shots.append(Shot(name: "chat-settings-own", place: .chats, chat: own.chat, tab: "settings")) }
      // The list at the usual width and a wider one, the inspector shown and hidden.
      for width in [1180, 1440] as [CGFloat] {
        for inspector in [true, false] {
          shots.append(Shot(name: "chats-\(Int(width))" + (inspector ? "" : "-bare"), place: .chats, chat: 5, tab: "overview", width: width, inspector: inspector))
        }
      }
      // Messages found across the chats, one picked and shown in its chat.
      shots.append(Shot(name: "chats-messages", place: .chats, chat: 5, tab: "overview", search: "store-cupboard"))
      // A chat's permission rules as their popover shows them: twelve, and twenty with a tool's own rules, every row in view.
      if case .chat(let open) = try page("chat-open"), let rules = open.overview?.permissions {
        let more = rules.prefix(8).map { ChatView.Overview.Permission(tool: $0.rule, rule: $0.rule) }
        shots.append(Shot(name: "chat-rules", view: AnyView(PermissionRules(list: rules)), sheet: true))
        shots.append(Shot(name: "chat-rules-20", view: AnyView(PermissionRules(list: rules + more)), sheet: true))
      }
      // A chat in a window of its own, at its usual size.
      shots.append(Shot(name: "chat-window", view: AnyView(ChatWindow(chat: 5).environment(app)), width: 820))
      shots.append(Shot(name: "app-settings", place: .appSettings))
      // Activity busy, a running worker selected; a finished one on each tab; and calm, nothing running.
      shots.append(Shot(name: "activity", place: .activity, work: "worker:1", tab: "overview"))
      shots.append(Shot(name: "activity-commands", place: .activity, work: "worker:3", tab: "commands"))
      shots.append(Shot(name: "activity-report", place: .activity, work: "worker:3", tab: "report"))
      if case .workers(var workers) = try page("workers"), case .chats(var chats) = try page("chats") {
        workers.running = []
        chats.rows = chats.rows.map { r in var r = r; if r.status?.kind == .answering { r.status = nil }; return r }
        shots.append(Shot(name: "activity-calm", place: .activity, page: .workers(workers), more: [.chats(chats)]))
      }
      shots.append(Shot(name: "machines", place: .machines, machine: "mac", tab: "overview"))
      shots.append(Shot(name: "machines-slots", place: .machines, machine: "pi", tab: "slots"))
      shots.append(Shot(name: "machines-log", place: .machines, machine: "pi", tab: "log"))
      // Backup, and its sheets.
      shots.append(Shot(name: "backup", place: .backup, height: 1130))
      if case .backup(let backup) = try page("backup"), case .backup(let recovery) = try page("press-backup-recovery"),
         case .backup(let copy) = try page("backup-copy") {
        let model = app.page(backup.base.path)
        if let show = backup.destination?.recovery {
          shots.append(Shot(name: "sheet-recovery", view: AnyView(ShowOnceSheet(action: show, shown: ShownOnce.of(.backup(recovery))).environment(app)), sheet: true))
        }
        shots.append(Shot(name: "sheet-destination", view: AnyView(DestinationSheet(model: model).environment(app)), sheet: true))
        shots.append(Shot(name: "sheet-restore-machine", view: AnyView(RestoreMachineSheet(recovery: backup.destination?.recovery).environment(app)), sheet: true))
        // The newest copy picked, with files as opening it lists them: the demo's copies have no archive to list.
        if let first = copy.restore?.copies.first, var answer = try JSONSerialization.jsonObject(with: data("backup-copy")) as? [String: Any],
           var page = answer["page"] as? [String: Any], var restore = page["restore"] as? [String: Any] {
          let files = ["notes/Recipes.md", "notes/Garden.md", "notes/Lisbon.md", "settings/settings.json"].map { file in
            ["file": file, "shown": file, "control": ["type": "press", "id": "restore", "label": Lines.macRestoreFile, "path": "/backup/restore",
                                                    "fields": ["copy": [String(first.id)], "file": [file]], "style": "default"]] as [String: Any]
          }
          restore["picked"] = ["copy": first.id, "machine": first.machine, "archive": first.archive, "files": files]
          page["restore"] = restore; page["path"] = "/backup?copy=\(first.id)"; answer["page"] = page
          if case .page(let picked) = try JSONDecoder().decode(Answer.self, from: JSONSerialization.data(withJSONObject: answer)) {
            app.page("/backup?copy=\(first.id)").show(picked)
            shots.append(Shot(name: "sheet-restore-file", view: AnyView(RestoreFileSheet(backup: model).environment(app)), sheet: true))
          }
        }
      }
      // Accounts: a plan on each tab, a key, a person's tool logins; and its sheets.
      for tab in AccountInspector.tabs.map(\.id) { shots.append(Shot(name: "accounts-" + tab, place: .accounts, account: "provider:claude-code", tab: tab)) }
      shots.append(Shot(name: "accounts-key", place: .accounts, account: "provider:key-openrouter", tab: "overview"))
      shots.append(Shot(name: "accounts-tools", place: .accounts, account: "tools:2", tab: "overview"))
      if case .keys(let keys) = try page("keys"), case .keys(let shown) = try page("press-keys-shown"),
         let openrouter = keys.secrets.first(where: { $0.secret == "keys/openrouter" }) {
        let model = app.page(keys.base.path)
        if let show = openrouter.controls.compactMap(\.action).first(where: { $0.id == "show" }) {
          shots.append(Shot(name: "sheet-show", view: AnyView(ShowOnceSheet(action: show, title: openrouter.title, shown: shown.shown.map { ShownOnce(value: $0.value) }).environment(app)), sheet: true))
        }
        if let form = openrouter.set { shots.append(Shot(name: "sheet-change", view: AnyView(SecretSheet(model: model, form: form).environment(app)), sheet: true)) }
        if let add = keys.planLogins?.add { shots.append(Shot(name: "sheet-plan-login", view: AnyView(FormSheet(model: model, form: add, title: Lines.macAddPlanLogin).environment(app)), sheet: true)) }
      }
      if case .provider(let pending) = try page("press-provider-pending") {
        let model = app.page("/providers/sheet")
        model.show(.provider(pending))
        shots.append(Shot(name: "sheet-login", view: AnyView(LoginSheet(model: model, login: "login:mac:household").environment(app)), sheet: true))
      }
      // People: a person on each tab, and Add a person after a refused Add.
      for tab in PersonInspector.tabs.map(\.id) { shots.append(Shot(name: "people-" + tab, place: .people, person: 2, tab: tab)) }
      if case .personAdd(let refused) = try page("press-person-add-invalid") {
        let model = app.page("/settings/people/new")
        shots.append(Shot(name: "sheet-add-person", view: AnyView(AddPersonSheet(model: model).environment(app)), page: .personAdd(refused), sheet: true))
      }
      shots.append(Shot(name: "open-quickly", view: AnyView(OpenQuickly(query: "re").environment(app))))
      shots.append(Shot(name: "open-quickly-setting", view: AnyView(OpenQuickly(query: "harvest").environment(app))))
      // Agent presets, the preset a save landed on selected; the add sheet; Household settings, Common and All.
      shots.append(Shot(name: "presets", place: .presets))
      if case .agents(let agents) = try page("agents"), let add = agents.add {
        shots.append(Shot(name: "presets-add", view: AnyView(AddPresetSheet(model: app.page("/settings/agents"), add: add) { _ in }.environment(app))))
        // A preset a chat asked for as a copy: who made it and when, beside the chats that use it (EN34).
        if let made = agents.presets.first(where: { $0.usedBy?.lines.contains { $0.id == "made-by" } == true }) {
          shots.append(Shot(name: "presets-made", view: AnyView(PresetInspector(model: app.page("/settings/agents"), row: made, machine: nil).frame(width: 340).environment(app))))
        }
      }
      shots.append(Shot(name: "hub-settings", place: .hubSettings, defaults: ["hubSettings.fine": false]))
      // Tall enough to show every section with its fold open, then the fine-tuning too, and Deepgram picked with no key.
      let unfolded = AnyView(MainWindow().environment(app).environment(\.foldsOpen, true))
      shots.append(Shot(name: "hub-settings-advanced", place: .hubSettings, view: unfolded, height: 4000, defaults: ["hubSettings.fine": false]))
      shots.append(Shot(name: "hub-settings-fine", place: .hubSettings, view: unfolded, height: 5200, defaults: ["hubSettings.fine": true]))
      // A setting far down the page, one of the fine-tuning, picked in Open Quickly.
      shots.append(Shot(name: "hub-settings-picked", place: .hubSettings, defaults: ["hubSettings.fine": false], setting: "goneAfter"))
      shots.append(Shot(name: "hub-settings-voice", place: .hubSettings, height: 1130, page: try page("press-settings-voice"), defaults: ["hubSettings.fine": false]))
      shots += structureShots()
      shots += try progressShots(settings: page("settings-chats"), chat: page("chat-own"))
      shots.append(Shot(name: "programs", place: .programs))
      if case .chats(let chats) = try page("chats"), case .chat(let chat) = try page("chat-open") {
        let model = app.page(chat.base.path)
        for tab in ["overview", "settings"] {
          shots.append(Shot(name: "kit-" + tab, view: AnyView(KitSample(rows: chats.rows, model: model, form: chat.change, tab: tab).environment(app))))
        }
      }
      // Status taller, busy as the fixture is, and calm: nothing waiting, nothing to read about, the menu's count too.
      if case .status(let busy) = try page("status"), var quiet = app.summary {
        shots.append(Shot(name: "status-tall", place: .status, height: 1130, page: .status(busy)))
        var calm = busy
        calm.warnings?.act = []; calm.warnings?.info = []; calm.asks = []; calm.cutOff?.items = []
        quiet.warnings = []; quiet.asks = []; quiet.cutOff = []; quiet.waiting = 0
        shots.append(Shot(name: "status-calm", place: .status, height: 1130, page: .status(calm), summary: quiet))
      }
      Task {
        let split = await checkSplit()
        // A developer check, so it reports in key=value form rather than in the catalog's words.
        print(split.map { "split=failed " + $0 } ?? "split=ok")
        let structure = await checkStructures()
        print(structure.map { "structure=failed " + $0 } ?? "structure=ok")
        let search = if case .search(let found) = try page("chats-search") { await checkSearch(found) } else { String?.some("fixture") }
        print(search.map { "search=failed " + $0 } ?? "search=ok")
        let only = UserDefaults.standard.string(forKey: "only")?.split(separator: ",").map(String.init)
        for shot in shots where only?.contains(where: shot.name.hasPrefix) ?? true {
          for (look, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] where shot.dark || look == "light" {
            await draw(shot, appearance: appearance, to: out.appendingPathComponent("\(shot.name)-\(look).png"))
          }
        }
        print(out.path)
        if split != nil || structure != nil || search != nil { exit(1) }
        NSApp.terminate(nil)
      }
    } catch {
      print(error)
      NSApp.terminate(nil)
    }
  }

  /// Draws one picture: the window with its title bar and toolbar, laid out and given a moment to settle.
  static func draw(_ shot: Shot, appearance: NSAppearance.Name, to file: URL) async {
    let app = AppModel.shared
    if let place = shot.place { app.place = place; app.chat = shot.chat; app.work = shot.work; app.machine = shot.machine; app.account = shot.account; app.person = shot.person }
    if let tab = shot.tab, let place = shot.place { UserDefaults.standard.set(tab, forKey: "inspector.\(place == .chats ? "chats" : place.rawValue).tab") }
    UserDefaults.standard.set(shot.inspector, forKey: "inspector.chats")
    app.chatsQuery = shot.search ?? ""
    app.chatsScope = shot.search == nil ? .chats : .messages
    for (key, value) in shot.defaults { UserDefaults.standard.set(value, forKey: key) }
    // A design under trial is this picture's alone, never the next one's or the app's own.
    defer { for key in [SidebarDesign.key, ProgressDesign.key, ChatProgressDesign.key, "progress.platform"] { UserDefaults.standard.removeObject(forKey: key) } }
    if let choices = shot.progress { show(choices, chat: shot.chat) }
    defer { if shot.progress != nil { show(nil, chat: shot.chat) } }
    // A page given its own answer starts clean, with no press line left by the shared pieces' picture.
    for page in [shot.page].compactMap({ $0 }) + shot.more { app.page(page.base.path).show(page); app.bar.close() }
    if let summary = shot.summary, let address = app.address, let meta = app.meta {
      app.stage(address: address, meta: meta, summary: summary, services: app.services)
    }
    let root = shot.view ?? AnyView(MainWindow().environment(app))
    let hosting = NSHostingView(rootView: root)
    hosting.sceneBridgingOptions = [.toolbars, .title]
    // A sheet is drawn as the sheet it is, at the size it takes; a page in the window's.
    let size = shot.sheet ? hosting.fittingSize : NSSize(width: shot.width ?? size.width, height: shot.height ?? size.height)
    let window = TallWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: shot.sheet ? [.borderless] : [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: appearance)
    window.contentView = hosting
    window.setContentSize(size)
    // Off every screen: drawn and laid out, never seen.
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    // A window is never taller than the screen: the section asked for is scrolled to, as Open Quickly does.
    if let setting = shot.setting {
      try? await Task.sleep(for: .seconds(0.4))
      app.setting = setting
    }
    func take(_ file: URL) {
      guard let image = windowImage(CGRect.null, 1 << 3, CGWindowID(window.windowNumber), 1 << 0 | 1 << 3)?.takeRetainedValue() else { return }
      try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: file)
    }
    if shot.times.isEmpty {
      try? await Task.sleep(for: .seconds(1.5))
      take(file)
    } else {
      let started = ContinuousClock.now
      for (i, t) in shot.times.enumerated() {
        try? await Task.sleep(until: started + .seconds(t))
        take(file.deletingLastPathComponent().appendingPathComponent(file.deletingPathExtension().lastPathComponent + "-\(i + 1).png"))
      }
    }
    window.close()
  }

  /// Choices of Progress in chat shown as if picked, on Hub settings or a chat's page, and nothing sent; nil puts the
  /// Board's back.
  private static func show(_ choices: ProgressScene.Choices?, chat: Int?) {
    let model = AppModel.shared.page(chat.map { "/chats/\($0)" } ?? Place.settingsTabs[0])
    let form: BoardForm? = switch model.view {
    case .settings(let v)?: v.groups.first { $0.id == "settings:chats:card" }
    case .chat(let v)?: v.progress
    default: nil
    }
    guard let form else { return }
    for s in ProgressScene.Setting.allCases {
      guard let input = form.inputs.first(where: { $0.name == s.rawValue }) else { continue }
      if let choices { model.drafts.set(input, in: form, to: [choices[s]]) } else { model.drafts.discard(input, in: form) }
    }
  }

  /// Progress in chat in each design under trial: on Hub settings, in a chat's inspector for those built there, and
  /// what a press opens; the playing ones as they really play, a file for each time.
  private static func progressShots(settings: Page, chat: Page) throws -> [Shot] {
    guard case .settings(let tab) = settings, case .chat(let own) = chat, let card = tab.groups.first(where: { $0.id == "settings:chats:card" }) else { throw CocoaError(.coderReadCorrupt) }
    let app = AppModel.shared
    let form = ProgressForm(app: app, model: app.page(tab.base.path), form: card)
    var shots: [Shot] = []
    func window(_ name: String, _ design: ProgressDesign, _ choices: ProgressScene.Choices? = nil, on platform: ProgressScene.Platform = .discord, stage: ProgressStage = .init(), times: [Double] = []) {
      shots.append(Shot(name: "progress-" + name, place: .hubSettings, view: AnyView(MainWindow().environment(app).environment(\.progressStage, stage)), height: 1120,
                        defaults: ["hubSettings.fine": false, ProgressDesign.key: design.rawValue, "progress.platform": platform.rawValue], setting: "whileWorking", progress: choices, times: times))
    }
    let full = ProgressScene.Choices(detail: "full"), trail = ProgressScene.Choices(detail: "trail"), quiet = ProgressStyle.quiet.choices
    let emoji = ProgressScene.Choices(whileWorking: "reaction")
    let play: [Double] = [0.95, 1.65, 2.55, 3.65, 4.75, 5.65, 6.45, 8.0]
    for d in ProgressDesign.allCases { window(d.rawValue, d) }
    for d in [ProgressDesign.twoQuestions, .storyboard, .tiles, .preview] {
      window(d.rawValue + "-full", d, full)
      window(d.rawValue + "-emoji", d, emoji, on: .telegram)
      window(d.rawValue + "-telegram", d, trail, on: .telegram)
    }
    window("twoQuestions-quiet", .twoQuestions, quiet)
    window("styles-custom", .styles, full)
    window("rows-open", .rows, full, stage: .init(open: .detail))
    window("play-preview", .preview, trail, stage: .init(plays: true), times: play)
    window("play-preview-emoji", .preview, emoji, stage: .init(plays: true), times: play)
    for m in [ProgressScene.Moment.working, .after] { window("timeline-\(m == .after ? "after" : "working")", .timeline, trail, stage: .init(moment: m)) }
    window("timeline-play", .timeline, trail, stage: .init(plays: true), times: play)
    window("timeline-emoji", .timeline, emoji, on: .telegram)
    // A choice no longer offered, seen and kept.
    window("timeline-off", .timeline, .init(detail: "off"))
    for s in ProgressScene.Setting.allCases {
      shots.append(Shot(name: "progress-popover-" + s.rawValue, view: AnyView(ChoicesPopover(form: form, setting: s, platform: .discord).environment(app)), progress: full, sheet: true))
    }
    shots.append(Shot(name: "progress-compare-sheet", view: AnyView(CompareSheet(form: form, platform: .discord).environment(app)), sheet: true))
    shots.append(Shot(name: "progress-play-compare", view: AnyView(CompareSheet(form: form, platform: .discord).environment(app).environment(\.progressStage, .init(plays: true))), times: play, sheet: true))
    shots.append(Shot(name: "progress-still", view: AnyView(StillPair(choices: full, platform: .discord).frame(width: 560, height: 240).padding(16)), sheet: true))
    // A chat on an engine that knows no efforts, beside chat-overview, whose engine does.
    shots.append(Shot(name: "chat-overview-no-effort", place: .chats, chat: own.chat, tab: "overview"))
    // The inspector: a chat that follows the household, then one with choices of its own.
    for d in ChatProgressDesign.allCases where d != .today {
      for (name, id) in [("follows", 5), ("own", own.chat)] {
        for m in d == .timeline ? [ProgressScene.Moment.working, .after] : [.working] {
          shots.append(Shot(name: "progress-inspector-\(d.rawValue)-\(name)" + (m == .after ? "-after" : ""), place: .chats, chat: id, tab: "settings", view: AnyView(MainWindow().environment(app).environment(\.progressStage, .init(moment: m))), height: 1200,
                            defaults: [ChatProgressDesign.key: d.rawValue], progress: name == "own" ? full : nil, dark: d == .recommended))
        }
      }
    }
    return shots
  }
}

extension Snapshots {
  /// The sidebar's structures under trial, then what the recommended ones do together: a fold opened, the fine-tuning
  /// shown, a search.
  private static func structureShots() -> [Shot] {
    var shots: [Shot] = []
    func shot(_ name: String, _ place: Place, height: CGFloat = 1130, fine: Bool = false, unfolded: Bool = false, sidebar: SidebarDesign = .recommended, setting: String? = nil, view: AnyView? = nil) {
      let app = AppModel.shared
      shots.append(Shot(name: "structure-" + name, place: place, view: view ?? AnyView(MainWindow().environment(app).environment(\.foldsOpen, unfolded)), height: height,
                        defaults: ["hubSettings.fine": fine, SidebarDesign.key: sidebar.rawValue, ProgressDesign.key: ProgressDesign.recommended.rawValue], setting: setting))
    }
    for d in SidebarDesign.allCases {
      for place in d.places where d.holdsSettings(place) { shot("\(d.rawValue)-\(place.rawValue)", place, height: place == .backup ? 1700 : 1130, sidebar: d) }
    }
    shot("recommended", .hubSettings, height: 3400)
    shot("recommended-unfolded", .hubSettings, height: 4300, unfolded: true)
    shot("recommended-fine", .hubSettings, height: 5600, fine: true, unfolded: true)
    shot("fold-opened", .hubSettings, setting: "historyHours")
    shot("photos", .hubSettings, setting: "imageReader")
    for words in ["retry", "photos"] {
      shot("search-" + words, .hubSettings, view: AnyView(NavigationStack { SettingsPane(place: .hubSettings, query: words) }.environment(AppModel.shared)))
    }
    return shots
  }

  /// The structures switched in one live window as Design Options switches them: every page of each opens under its
  /// name there, and the page shown stays the nearest the next one has. What went wrong, or nil.
  static func checkStructures() async -> String? {
    let app = AppModel.shared
    let defaults = UserDefaults.standard
    let hosting = NSHostingView(rootView: MainWindow().environment(app))
    hosting.sceneBridgingOptions = [.toolbars, .title]
    let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = hosting
    window.setContentSize(size)
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    app.chat = nil
    app.place = .hubSettings
    window.orderFrontRegardless()
    defer { window.close(); defaults.removeObject(forKey: SidebarDesign.key); app.place = .status }
    func settle() async { try? await Task.sleep(for: .milliseconds(400)) }
    await settle()
    for design in SidebarDesign.allCases + [.today] {
      let before = app.place!
      defaults.set(design.rawValue, forKey: SidebarDesign.key)
      await settle()
      if app.place != design.shown(before) { return "structure=\(design) from=\(before) shown=\(app.place?.rawValue ?? "none")" }
      for place in design.places {
        app.go(place)
        await settle()
        if app.place != place || window.title != design.title(place) { return "structure=\(design) page=\(place) title=\(window.title)" }
      }
      // Left on a page of settings, which the next structure may name or divide otherwise.
      app.go(design.places.last { $0.path?.hasPrefix("/settings/household") == true } ?? .hubSettings)
      await settle()
    }
    return nil
  }

  /// Chats in one live window: the inspector hidden and shown again and again, and the page left for Status and back.
  /// At the usual width the window keeps its width throughout. At its least width, showing the inspector widens it at
  /// most once, to the least it can be with the inspector, and never again however often it comes back. What went
  /// wrong, or nil.
  static func checkSplit() async -> String? {
    let app = AppModel.shared
    app.place = .chats; app.chat = 5
    let defaults = UserDefaults.standard
    defaults.set(true, forKey: "inspector.chats")
    defer { defaults.set(true, forKey: "inspector.chats"); app.place = .chats }
    let hosting = NSHostingView(rootView: MainWindow().environment(app))
    hosting.sceneBridgingOptions = [.toolbars, .title]
    let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = hosting
    window.setContentSize(size)
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    defer { window.close() }
    func settle() async { try? await Task.sleep(for: .seconds(0.8)) }
    func inspector(_ shown: Bool) async { defaults.set(shown, forKey: "inspector.chats"); await settle() }
    await settle()
    for i in 0..<6 {
      await inspector(i % 2 == 1)
      if window.frame.width != size.width { return "window=\(Int(size.width))->\(Int(window.frame.width)) inspector=\(i % 2 == 1 ? "shown" : "hidden")" }
    }
    for place in [Place.status, .chats, .activity, .chats] {
      app.place = place
      await settle()
      if window.frame.width != size.width { return "window=\(Int(size.width))->\(Int(window.frame.width)) page=\(place.rawValue)" }
    }
    await inspector(false)
    window.setContentSize(NSSize(width: 400, height: size.height))
    await settle()
    await inspector(true)
    let least = window.frame.width
    for i in 0..<6 {
      await inspector(i % 2 == 1)
      if window.frame.width != least { return "least=\(Int(least))->\(Int(window.frame.width)) inspector=\(i % 2 == 1 ? "shown" : "hidden")" }
    }
    return nil
  }
}

extension Snapshots {
  /// A search of the messages typed letter by letter in a live window, pausing until its results land: the field keeps
  /// the keyboard and every letter while the list, the wait and the results take each other's place. Then a
  /// result picked shows its chat. What went wrong, or nil.
  static func checkSearch(_ found: ChatsSearchView) async -> String? {
    let app = AppModel.shared
    app.place = .chats; app.chat = nil; app.chatsQuery = ""; app.chatsScope = .messages
    let hosting = NSHostingView(rootView: MainWindow().environment(app))
    let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = hosting
    window.setContentSize(size)
    window.setFrameOrigin(NSPoint(x: -20_000, y: -20_000))
    window.orderFrontRegardless()
    defer { window.close(); app.chat = nil; app.chatsQuery = ""; app.chatsScope = .chats }
    func settle(_ ms: Int) async { try? await Task.sleep(for: .milliseconds(ms)) }
    func views<V: NSView>(_ kind: V.Type, in view: NSView) -> [V] { (view as? V).map { [$0] } ?? view.subviews.flatMap { views(kind, in: $0) } }
    await settle(1000)
    guard let field = views(NSSearchField.self, in: hosting).first else { return "field=none" }
    window.makeFirstResponder(field)
    var typed = ""
    for part in ["st", "ore", "-cupboard"] {
      for letter in part {
        typed.append(letter)
        (window.firstResponder as? NSTextView)?.insertText(String(letter), replacementRange: NSRange(location: NSNotFound, length: 0))
        await settle(60)
        if field.window == nil || field.currentEditor() == nil || app.chatsQuery != typed { return "typing=\(typed) query=\(app.chatsQuery) keyboard=\(type(of: window.firstResponder))" }
      }
      await settle(500)
      app.page(MessageSearch.path(typed)).show(.search(found))
      await settle(500)
      if field.window == nil || field.currentEditor() == nil || field.stringValue != typed { return "landed=\(typed) keyboard=\(type(of: window.firstResponder))" }
    }
    guard let list = views(NSTableView.self, in: hosting).max(by: { $0.numberOfRows < $1.numberOfRows }), let hit = found.hits.max(by: { $0.at < $1.at }) else { return "results=none" }
    // Picked as a click picks it, by the table itself: a mouse press is not delivered to a list off every screen.
    list.selectRowIndexes([(0..<list.numberOfRows).first { list.rect(ofRow: $0).height > 40 } ?? 0], byExtendingSelection: false)
    await settle(800)
    return app.chat == hit.chatId ? nil : "picked=\(hit.chatId) shown=\(app.chat.map(String.init) ?? "none")"
  }
}

/// A window as tall as its picture asks: a titled one is otherwise cut to the screen when it is ordered in.
private final class TallWindow: NSWindow {
  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// The window as the window server composed it: a view's own drawing leaves out what SwiftUI hands straight to layers,
/// such as lists and the sidebar. Looked up by name because the call is marked old in macOS 14 while the newer one asks
/// for screen recording; for the app's own windows this one needs no permission.
private let windowImage = unsafeBitCast(dlsym(dlopen(nil, RTLD_NOW), "CGWindowListCreateImage"),
                                        to: (@convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?).self)

/// The shared pieces drawn together as a page uses them, so they are seen working: a table with person sections, kept
/// sort and Copy, the inspector with tabs and copyable facts, settings that apply as changed, and the press bar.
private struct KitSample: View {
  @Environment(AppModel.self) private var app
  let rows: [ChatRow]
  let model: PageModel
  let form: BoardForm?
  let tab: String
  @State private var selection: Set<ChatRow.ID> = []
  private var kept = KeptTable<ChatRow>("sample", sorts: [
    ("last", KeyPathComparator(\ChatRow.last?.at, comparator: EmptyLast<String>(), order: .reverse)),
    ("chat", KeyPathComparator(\ChatRow.name)),
  ])

  init(rows: [ChatRow], model: PageModel, form: BoardForm?, tab: String) {
    self.rows = rows
    self.model = model
    self.form = form
    self.tab = tab
  }

  var body: some View {
    let people = Dictionary(grouping: rows, by: \.person).sorted { $0.key < $1.key }
    NavigationSplitView {
      List { Label(Place.chats.title, systemImage: Place.chats.symbol) }
    } detail: {
      Table(of: ChatRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
        TableColumn(Lines.navChats, value: \.name).customizationID("chat")
        TableColumn(Lines.macState) { Text(verbatim: $0.status?.line ?? "") }.customizationID("state")
        TableColumn(Lines.macColEngine, value: \.engine).customizationID("engine").defaultVisibility(.hidden)
        TableColumn(Lines.chatsColLast, value: \.last?.at, comparator: EmptyLast<String>()) { row in
          Text(verbatim: row.last.map { app.formats.time($0.at) } ?? "").help(row.last.map { app.formats.full($0.at) } ?? "")
        }
        .customizationID("last")
      } rows: {
        ForEach(people, id: \.key) { person, rows in
          Section(person) { ForEach(rows.sorted(using: kept.order)) { TableRow($0) } }
        }
      }
      .collectionTable(selection: selection, copy: { ids in rows.filter { ids.contains($0.id) }.map { [$0.name, $0.person] } }) { _ in
        Button { } label: { Text(verbatim: Lines.macOpen) }
      }
      .hubInspector("sample", tabs: [InspectorTab(id: "overview", title: Lines.macOverview), InspectorTab(id: "settings", title: Lines.macSettings)]) { tab in
        if let row = rows.first(where: { selection.contains($0.id) }) {
          Form {
            if tab == "settings", let form {
              Section { ForEach(form.inputs) { ApplyRow(model: model, form: form, input: $0) } }
            } else {
              FactsSection(facts: [
                LabeledFact(label: Lines.macMachine, value: row.machine),
                LabeledFact(label: Lines.macColEngine, value: row.engine),
                LabeledFact(label: Lines.macColModel, value: row.model),
              ])
            }
          }
          .formStyle(.grouped)
        } else {
          NoSelection()
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) { PressBar() }
      .navigationTitle(Place.chats.title)
    }
    .onAppear {
      UserDefaults.standard.set(tab, forKey: "inspector.sample.tab")
      selection = [rows[0].id]
      app.bar.show(Notice(code: .done, said: rows[0].name, stays: true))
    }
  }
}
