import Foundation

// The Board API's answers (spec 218 BD61-BD68), decoded tolerantly: a field missing or of another shape takes its
// empty value, and an unknown type of view, control or input decodes as `unsupported`, which the app draws as a link to
// the same Board page in the browser. One odd field never fails a whole view.

public typealias Fields = [String: [String]]

public enum BoardState: String, Codable, Sendable, Hashable {
  case ok, bad, on, idle
}

public struct When: Codable, Sendable, Hashable {
  public var at: String
  public var line: String
  public init(at: String, line: String) { self.at = at; self.line = line }
}

public struct Notice: Codable, Sendable, Hashable {
  public enum Code: String, Codable, Sendable { case done, said, stale, invalid }
  public var code: Code
  public var said: String
  public var stays: Bool
  public var field: String?
  public init(code: Code, said: String, stays: Bool = false, field: String? = nil) {
    self.code = code; self.said = said; self.stays = stays; self.field = field
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    code = Code(rawValue: c.string("code")) ?? .said
    said = c.string("said")
    stays = c.value("stays", false)
    field = c.optional("field")
  }
  /// A refusal: shown beside its control until the next press, never faded.
  public var refused: Bool { code == .stale || code == .invalid }
}

public struct Action: Codable, Sendable, Hashable {
  public enum Style: String, Codable, Sendable { case primary, `default`, quiet, danger }
  public var id: String
  public var label: String
  public var path: String
  public var fields: Fields
  public var style: Style
  public var confirm: String?
  public var timeout: Double?
  /// Shown, and not to be pressed now, as Check again while a check runs.
  public var disabled: Bool
  public init(id: String, label: String, path: String, fields: Fields = [:], style: Style = .default, confirm: String? = nil, timeout: Double? = nil, disabled: Bool = false) {
    self.id = id; self.label = label; self.path = path; self.fields = fields; self.style = style; self.confirm = confirm; self.timeout = timeout; self.disabled = disabled
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); label = c.string("label"); path = c.string("path")
    fields = c.value("fields", [:])
    style = Style(rawValue: c.string("style")) ?? .default
    confirm = c.optional("confirm"); timeout = c.optional("timeout"); disabled = c.value("disabled", false)
  }
}

public struct BoardLink: Codable, Sendable, Hashable {
  public var id: String
  public var label: String
  public var path: String
  public var browser: Bool
  public init(id: String, label: String, path: String, browser: Bool) { self.id = id; self.label = label; self.path = path; self.browser = browser }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); label = c.string("label"); path = c.string("path"); browser = c.value("browser", true)
  }
}

public enum Control: Decodable, Sendable, Hashable, Identifiable {
  case press(Action)
  case link(BoardLink)
  /// A control this app does not know: opened as its Board page in the browser.
  case unsupported(id: String, label: String, path: String)

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    switch c.string("type") {
    case "press": self = .press(try Action(from: decoder))
    case "link": self = .link(try BoardLink(from: decoder))
    default: self = .unsupported(id: c.string("id"), label: c.string("label"), path: c.string("path"))
    }
  }
  public var id: String {
    switch self { case .press(let a): a.id; case .link(let l): l.id; case .unsupported(let id, _, _): id }
  }
  public var label: String {
    switch self { case .press(let a): a.label; case .link(let l): l.label; case .unsupported(_, let label, _): label }
  }
  public var action: Action? { if case .press(let a) = self { a } else { nil } }
}

public struct Choice: Codable, Sendable, Hashable {
  public var value: String
  public var label: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    value = c.string("value"); label = c.optional("label")
  }
  public var shown: String { label ?? value }
}

public struct Input: Decodable, Sendable, Hashable, Identifiable {
  public enum Kind: String, Sendable { case text, choice, segmented, number, `switch`, textarea, unsupported }
  public var id: String
  public var name: String
  public var label: String
  public var kind: Kind
  public var value: [String]
  public var choices: [Choice]
  public var suggestions: [Choice]
  public var unit: String?
  public var min: Double?
  public var max: Double?
  public var placeholder: String?
  public var help: String?
  public var typed: String?
  public var changed: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); name = c.string("name"); label = c.string("label")
    kind = Kind(rawValue: c.string("kind")) ?? .unsupported
    value = c.list("value"); choices = c.list("choices"); suggestions = c.list("suggestions")
    unit = c.optional("unit"); min = c.optional("min"); max = c.optional("max")
    placeholder = c.optional("placeholder"); help = c.optional("help"); typed = c.optional("typed")
    changed = c.value("changed", false)
  }
}

public struct BoardForm: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var about: String?
  public var lines: [String]
  public var inputs: [Input]
  public var submit: Action?
  public var version: String?
  /// Sent at once when a choice is picked, with no Save button.
  public var pick: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); title = c.string("title"); about = c.optional("about")
    lines = c.list("lines"); inputs = c.list("inputs")
    // A submit of a type this app does not know leaves the form to be read, not sent.
    submit = (c.optional("submit") as Control?)?.action
    version = c.optional("version"); pick = c.value("pick", false)
  }
}

public struct Fact: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var label: String
  public var value: String
  public var state: BoardState?
  public var meter: Double?
  public var pill: String?
  public var hint: String?
  public var link: BoardLink?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); label = c.string("label"); value = c.string("value")
    state = c.optional("state"); meter = c.optional("meter"); pill = c.optional("pill"); hint = c.optional("hint"); link = c.optional("link")
  }
}

public struct Item: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var title: String
  public var subtitle: String?
  public var state: BoardState?
  public var stateLine: String?
  public var lines: [String]
  public var facts: [Fact]
  public var folded: [String]
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); title = c.string("title"); subtitle = c.optional("subtitle")
    state = c.optional("state"); stateLine = c.optional("stateLine")
    lines = c.list("lines"); facts = c.list("facts"); folded = c.list("folded"); controls = c.list("controls")
  }
}

public struct Warning: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var key: String
  public var machine: String
  public var kind: String
  public var raisedAt: String
  public var checkedAt: String
  public var what: String
  public var todo: String
  public var asOf: String
  public var facts: [String]
  /// 0 offers a press, 1 a step for a person, 2 only informs.
  public var group: Int
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    key = c.string("key"); id = c.optional("id") ?? key
    machine = c.string("machine"); kind = c.string("kind")
    raisedAt = c.string("raisedAt"); checkedAt = c.string("checkedAt")
    what = c.string("what"); todo = c.string("todo"); asOf = c.string("asOf")
    facts = c.list("facts"); group = c.value("group", 2); controls = c.list("controls")
  }
  /// A warning that waits for someone: it offers a press or a step for a person (MA08 MA16).
  public var waits: Bool { group < 2 }
}

// MARK: - Meta and summary

public struct NavEntry: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var path: String
  public var label: String
  public var native: Bool
  public init(id: String, path: String, label: String, native: Bool) { self.id = id; self.path = path; self.label = label; self.native = native }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); path = c.string("path"); label = c.string("label"); native = c.value("native", false)
  }
}

public struct Meta: Decodable, Sendable, Hashable {
  public var api: Int
  public var hub: String
  public var machine: String
  public var zone: String
  public var zoneLine: String
  public var nav: [NavEntry]
  public var settings: [NavEntry]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    api = c.value("api", 0); hub = c.string("hub"); machine = c.string("machine")
    zone = c.string("zone"); zoneLine = c.string("zoneLine")
    nav = c.list("nav"); settings = c.list("settings")
  }
}

public struct Summary: Decodable, Sendable, Hashable {
  public var complete: Bool
  public var checked: When?
  public var checkedLine: String
  public var running: Bool
  public var failed: String?
  public var warnings: [Warning]
  public var asks: [Item]
  public var cutOff: [Item]
  public var waiting: Int
  public var zoneLine: String
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    complete = c.value("complete", false); checked = c.optional("checked"); checkedLine = c.string("checkedLine")
    running = c.value("running", false); failed = c.optional("failed")
    warnings = c.list("warnings"); asks = c.list("asks"); cutOff = c.list("cutOff")
    waiting = c.value("waiting", 0); zoneLine = c.string("zoneLine")
  }
}

// MARK: - Views

public struct HistoryRow: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var at: String
  public var time: String
  public var kind: String?
  public var words: String
  public var times: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); at = c.string("at"); time = c.string("time"); kind = c.optional("kind")
    words = c.string("words"); times = c.optional("times")
  }
}

public struct StatusView: Decodable, Sendable, Hashable {
  public struct Warnings: Decodable, Sendable, Hashable {
    public var unread: String?; public var empty: String?; public var act: [Warning]; public var info: [Warning]; public var infoTitle: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      unread = c.optional("unread"); empty = c.optional("empty"); act = c.list("act"); info = c.list("info"); infoTitle = c.optional("infoTitle")
    }
  }
  public struct Items: Decodable, Sendable, Hashable {
    public var unread: String?; public var empty: String?; public var items: [Item]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      unread = c.optional("unread"); empty = c.optional("empty"); items = c.list("items")
    }
  }
  public struct Costs: Decodable, Sendable, Hashable {
    public struct None: Decodable, Sendable, Hashable { public var title: String; public var items: [Item]
      public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); title = c.string("title"); items = c.list("items") }
    }
    public var title: String; public var total: String?; public var about: String?; public var unread: String?; public var empty: String?
    public var priced: [Item]; public var none: None?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); total = c.optional("total"); about = c.optional("about"); unread = c.optional("unread"); empty = c.optional("empty")
      priced = c.list("priced"); none = c.optional("none")
    }
  }
  public struct History: Decodable, Sendable, Hashable {
    public var unread: String?; public var empty: String?; public var rows: [HistoryRow]; public var older: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      unread = c.optional("unread"); empty = c.optional("empty"); rows = c.list("rows"); older = c.optional("older")
    }
  }
  public var base: Base
  public var checked: When?
  public var checkedLine: String
  public var running: Bool
  public var failed: String?
  public var pressedLine: String?
  public var controls: [Control]
  public var topOnly: Bool
  public var warnings: Warnings?
  public var asks: [Item]?
  public var cutOff: Items?
  public var providers: Items?
  public var machines: Items?
  public var costs: Costs?
  public var history: History?
  public var foot: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    checked = c.optional("checked"); checkedLine = c.string("checkedLine"); running = c.value("running", false)
    failed = c.optional("failed"); pressedLine = c.optional("pressedLine"); controls = c.list("controls")
    topOnly = c.value("topOnly", false)
    warnings = c.optional("warnings"); asks = c.optional("asks"); cutOff = c.optional("cutOff"); providers = c.optional("providers")
    machines = c.optional("machines"); costs = c.optional("costs"); history = c.optional("history"); foot = c.optional("foot")
  }

  /// The answer to Check again carries only the top of the page: the rest stays as it was shown (BD65).
  public func merging(top: StatusView) -> StatusView {
    var out = self
    out.base = top.base; out.checked = top.checked; out.checkedLine = top.checkedLine; out.running = top.running
    out.failed = top.failed; out.pressedLine = top.pressedLine; out.controls = top.controls
    return out
  }
}

/// What every view has: its Board path, its title, the zone line, how soon the Board reads it again, and whether the
/// store could be read.
public struct Base: Decodable, Sendable, Hashable {
  public var type: String
  public var path: String
  public var title: String
  public var zoneLine: String
  public var refresh: Double?
  public var notice: Notice?
  public var complete: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    type = c.string("type"); path = c.string("path"); title = c.string("title"); zoneLine = c.string("zoneLine")
    refresh = c.optional("refresh"); notice = c.optional("notice"); complete = c.value("complete", true)
  }
}

public struct ChatRow: Decodable, Sendable, Hashable, Identifiable {
  public struct StateWords: Decodable, Sendable, Hashable {
    public var line: String; public var state: BoardState?; public var asOf: String?; public var readAgain: BoardLink?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      line = c.string("line"); state = c.optional("state"); asOf = c.optional("asOf"); readAgain = c.optional("readAgain")
    }
  }
  public var id: String
  public var chat: Int
  public var name: String
  public var person: String
  public var platform: String
  public var server: String?
  public var state: StateWords
  public var runsOn: String
  public var runsOnMore: [String]
  public var switching: String?
  public var last: When?
  public var lastLine: String
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); chat = c.value("chat", 0); name = c.string("name"); person = c.string("person")
    platform = c.string("platform"); server = c.optional("server")
    state = try c.decode(StateWords.self, forKey: AnyKey("state"))
    runsOn = c.string("runsOn"); runsOnMore = c.list("runsOnMore"); switching = c.optional("switching")
    last = c.optional("last"); lastLine = c.string("lastLine"); controls = c.list("controls")
  }
}

public struct ChatsView: Decodable, Sendable, Hashable {
  public struct Columns: Decodable, Sendable, Hashable {
    public var chat: String; public var person: String; public var state: String; public var runsOn: String; public var last: String
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      chat = c.string("chat"); person = c.string("person"); state = c.string("state"); runsOn = c.string("runsOn"); last = c.string("last")
    }
  }
  public struct Group: Decodable, Sendable, Hashable, Identifiable {
    public var id: String; public var title: String; public var rows: [ChatRow]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); id = c.optional("id") ?? title; rows = c.list("rows")
    }
  }
  public var base: Base
  public var empty: String?
  public var unread: String?
  public var columns: Columns?
  public var held: [Item]
  public var gone: [Item]
  public var groups: [Group]
  public var archived: Group?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    empty = c.optional("empty"); unread = c.optional("unread"); columns = c.optional("columns")
    held = c.list("held"); gone = c.list("gone"); groups = c.list("groups"); archived = c.optional("archived")
  }
}

public struct Message: Decodable, Sendable, Hashable, Identifiable {
  public struct Answer: Decodable, Sendable, Hashable { public var who: String; public var text: String }
  public var id: String
  public var message: Int
  public var at: String
  public var day: String
  public var time: String
  public var who: String
  public var hub: Bool
  public var cut: Bool
  public var cutMark: String?
  public var text: String
  public var answer: Answer?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); message = c.value("message", 0); at = c.string("at"); day = c.string("day"); time = c.string("time")
    who = c.string("who"); hub = c.value("hub", false); cut = c.value("cut", false); cutMark = c.optional("cutMark")
    text = c.string("text"); answer = c.optional("answer")
  }
}

public struct ChatView: Decodable, Sendable, Hashable {
  public struct Agent: Decodable, Sendable, Hashable {
    public var form: BoardForm?; public var now: String; public var presses: [Control]; public var about: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      form = c.optional("form"); now = c.string("now"); presses = c.list("presses"); about = c.optional("about")
    }
  }
  public struct Harvest: Decodable, Sendable, Hashable {
    public var form: BoardForm?; public var now: String; public var limit: BoardForm?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      form = c.optional("form"); now = c.string("now"); limit = c.optional("limit")
    }
  }
  public struct Setup: Decodable, Sendable, Hashable {
    public struct Listed: Decodable, Sendable, Hashable { public var label: String; public var list: [String] }
    public var title: String; public var facts: [Fact]; public var permissions: Listed?; public var servers: Listed?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); facts = c.list("facts"); permissions = c.optional("permissions"); servers = c.optional("servers")
    }
  }
  public struct History: Decodable, Sendable, Hashable {
    public struct Moved: Decodable, Sendable, Hashable { public var line: String; public var link: BoardLink }
    public var title: String; public var empty: String?; public var messages: [Message]; public var older: String?; public var newest: Bool; public var moved: Moved?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); empty = c.optional("empty"); messages = c.list("messages"); older = c.optional("older")
      newest = c.value("newest", true); moved = c.optional("moved")
    }
  }
  public struct Slowest: Decodable, Sendable, Hashable {
    public struct Answer: Decodable, Sendable, Hashable, Identifiable {
      public var id: String; public var took: String; public var text: String; public var times: String; public var said: [String]; public var nothing: String?
      public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        id = c.string("id"); took = c.string("took"); text = c.string("text"); times = c.string("times"); said = c.list("said"); nothing = c.optional("nothing")
      }
    }
    public var title: String; public var empty: String?; public var items: [Answer]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); empty = c.optional("empty"); items = c.list("items")
    }
  }
  public var base: Base
  public var chat: Int
  public var name: String
  public var crumb: BoardLink?
  public var state: ChatRow.StateWords
  public var head: [Control]
  public var headAbout: String?
  public var needs: [Item]
  public var agent: Agent?
  public var progress: BoardForm?
  public var setup: Setup?
  public var change: BoardForm?
  public var compaction: BoardForm?
  public var harvest: Harvest?
  public var tools: BoardLink?
  public var downloads: [Item]
  public var history: History?
  public var slowest: Slowest?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    chat = c.value("chat", 0); name = c.string("name"); crumb = c.optional("crumb")
    state = try c.decode(ChatRow.StateWords.self, forKey: AnyKey("state"))
    head = c.list("head"); headAbout = c.optional("headAbout"); needs = c.list("needs")
    agent = c.optional("agent"); progress = c.optional("progress"); setup = c.optional("setup")
    change = c.optional("change"); compaction = c.optional("compaction"); harvest = c.optional("harvest"); tools = c.optional("tools")
    downloads = c.list("downloads"); history = c.optional("history"); slowest = c.optional("slowest")
  }
  /// The chat's forms, in the order the inspector shows them.
  public var forms: [BoardForm] { [agent?.form, change, compaction, harvest?.form, harvest?.limit, progress].compactMap { $0 } }
}

public enum Page: Decodable, Sendable, Hashable {
  case status(StatusView)
  case chats(ChatsView)
  case chat(ChatView)
  /// A view of a type this app does not draw: opened in the browser at its path.
  case unsupported(Base)

  public init(from decoder: Decoder) throws {
    let base = try Base(from: decoder)
    switch base.type {
    case "status": self = .status(try StatusView(from: decoder))
    case "chats": self = .chats(try ChatsView(from: decoder))
    case "chat": self = .chat(try ChatView(from: decoder))
    default: self = .unsupported(base)
    }
  }
  public var base: Base {
    switch self { case .status(let v): v.base; case .chats(let v): v.base; case .chat(let v): v.base; case .unsupported(let b): b }
  }
  /// How soon to read the view again: every 10 seconds, or sooner when the Board asks for sooner (MA12).
  public var every: Double { min(10, max(2, base.refresh ?? 10)) }
}

/// What the Board answers to a read or a press (2.2).
public enum Answer: Decodable, Sendable, Hashable {
  case page(Page)
  case go(String)
  case said(Notice)
  case error(code: String, said: String)

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    switch c.string("type") {
    case "page": self = .page(try c.decode(Page.self, forKey: AnyKey("page")))
    case "go": self = .go(c.string("go"))
    case "said": self = .said(try c.decode(Notice.self, forKey: AnyKey("notice")))
    default: self = .error(code: c.string("code"), said: c.string("said"))
    }
  }
}

// MARK: - Tolerant decoding

public struct AnyKey: CodingKey {
  public var stringValue: String
  public var intValue: Int? { nil }
  public init(_ s: String) { stringValue = s }
  public init?(stringValue: String) { self.stringValue = stringValue }
  public init?(intValue: Int) { nil }
}

extension KeyedDecodingContainer where Key == AnyKey {
  func value<T: Decodable>(_ key: String, _ fallback: T) -> T {
    (try? decodeIfPresent(T.self, forKey: AnyKey(key))) ?? fallback
  }
  func optional<T: Decodable>(_ key: String) -> T? {
    (try? decodeIfPresent(T.self, forKey: AnyKey(key))) ?? nil
  }
  func string(_ key: String) -> String { value(key, "") }
}

/// One item of a list, decoded on its own: an item that does not decode is left out, never the list.
private struct Lossy<T: Decodable>: Decodable {
  let value: T?
  init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

extension KeyedDecodingContainer where Key == AnyKey {
  func list<T: Decodable>(_ key: String) -> [T] {
    ((try? decodeIfPresent([Lossy<T>].self, forKey: AnyKey(key))) ?? nil)?.compactMap(\.value) ?? []
  }
}
