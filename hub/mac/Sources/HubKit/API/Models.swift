import Foundation

// The Board API's answers (spec 218 BD61-BD70), decoded tolerantly: a field missing or of another shape takes its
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
  /// The app's own question before this choice is sent, as switching to another engine asks (BD54).
  public var confirm: String?
  /// What a long list sorts it under, as a model's maker.
  public var group: String?
  /// What comes with it, shown beside it once it is ticked in a table.
  public var line: String?
  public init(value: String, label: String? = nil, confirm: String? = nil, group: String? = nil) {
    self.value = value; self.label = label; self.confirm = confirm; self.group = group
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    value = c.string("value"); label = c.optional("label"); confirm = c.optional("confirm"); group = c.optional("group"); line = c.optional("line")
  }
  public var shown: String { label ?? value }
}

public struct Input: Decodable, Sendable, Hashable, Identifiable {
  /// `checks`: any number of its choices; `secret`: typed and never shown, such as a key; `time`: a time of day as
  /// HH:MM on the household's clock; `modes`: one of its ways, with that way's number after a space.
  public enum Kind: String, Sendable { case text, choice, segmented, number, `switch`, textarea, checks, secret, time, modes, unsupported }
  /// One of the ways of a `modes` input.
  public struct Mode: Decodable, Sendable, Hashable { public var value: String; public var label: String; public var amount: Amount? }
  /// The number a way takes: what a pick of it starts with, and its usual values.
  public struct Amount: Decodable, Sendable, Hashable { public var label: String; public var unit: String; public var unitOne: String?; public var measure: String?; public var start: Int; public var suggestions: [Choice] }
  /// The other input of the form, and the values of it, under which this one does something.
  public struct When: Decodable, Sendable, Hashable { public var input: String; public var values: [String] }
  /// Why the pick cannot work now, and the form that puts it right.
  public struct Note: Decodable, Sendable, Hashable { public var line: String; public var set: BoardForm? }
  /// A name made from the form's model and provider while this input is empty (EN23).
  public struct Naming: Decodable, Sendable, Hashable { public var form: String; public var recommended: Choice? }
  /// The page of another site where its value is made.
  public struct Page: Decodable, Sendable, Hashable { public var label: String; public var url: URL }
  public var link: Page?
  public var id: String
  public var name: String
  public var label: String
  public var kind: Kind
  public var value: [String]
  public var choices: [Choice]
  public var suggestions: [Choice]
  public var unit: String?
  /// The unit beside 1.
  public var unitOne: String?
  /// What a number measures: "seconds" to "years", or "percent".
  public var measure: String?
  public var modes: [Mode]
  public var when: When?
  public var note: Note?
  public var naming: Naming?
  public var min: Double?
  public var max: Double?
  public var placeholder: String?
  public var help: String?
  public var typed: String?
  public var changed: Bool
  /// A line for a tooltip, the app's own (BD62).
  public var tip: String?
  /// What a value that follows a default comes to: the household's value of a chat's choice (BD75), a preset's
  /// compaction.
  public var resolved: String?
  /// A Hub setting's key, and its default as the settings file holds it (BD69).
  public var key: String?
  public var defaultValue: String?
  /// A Hub setting that is tuning, folded away in its section.
  public var advanced: Bool
  /// A timer or limit the Hub settles well by itself, shown only with Show fine-tuning settings.
  public var fine: Bool
  /// Its help stands under its name, which alone is misread.
  public var explained: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); name = c.string("name"); label = c.string("label")
    kind = Kind(rawValue: c.string("kind")) ?? .unsupported
    value = c.list("value"); choices = c.list("choices"); suggestions = c.list("suggestions")
    measure = c.optional("measure"); modes = c.list("modes"); when = c.optional("when"); note = c.optional("note"); naming = c.optional("naming")
    unit = c.optional("unit"); unitOne = c.optional("unitOne"); min = c.optional("min"); max = c.optional("max")
    placeholder = c.optional("placeholder"); link = c.optional("link"); help = c.optional("help"); typed = c.optional("typed")
    changed = c.value("changed", false); tip = c.optional("tip"); resolved = c.optional("resolved")
    key = c.optional("key"); defaultValue = c.optional("default"); advanced = c.value("advanced", false)
    fine = c.value("fine", false); explained = c.value("explained", false)
  }
  /// A Hub setting whose value is not its default, which has Reset to Default.
  public var differs: Bool {
    guard let d = defaultValue else { return false }
    return kind == .switch ? value != (d == "on" ? ["on"] : []) : value != [d]
  }
  /// The default as this input sends it: a Hub setting's own, or the value that makes a chat's setting follow the
  /// household's again.
  public var defaultSent: [String] {
    if follows != nil { return [followValue ?? ""] }
    guard let d = defaultValue else { return value }
    return kind == .switch ? (d == "on" ? ["on"] : []) : [d]
  }
  /// The value of a chat's choice that follows the household's default, which `resolved` says the value of (BD75).
  public var followValue: String? {
    guard resolved != nil else { return nil }
    return choices.first { $0.value.isEmpty || $0.value == "default" }?.value
  }
  /// Whether a chat's setting takes the household's value now, nil for one with no household value: a choice holding
  /// its follow value, a number left empty under the household's value as its placeholder.
  public var follows: Bool? {
    if let f = followValue { return (value.first ?? f) == f }
    if kind == .number, key == nil, placeholder != nil { return (value.first ?? "").isEmpty }
    return nil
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
  /// A form the app may send as soon as a value changes, with no Save button of its own.
  public var apply: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); title = c.string("title"); about = c.optional("about")
    lines = c.list("lines"); inputs = c.list("inputs")
    // A submit of a type this app does not know leaves the form to be read, not sent.
    submit = (c.optional("submit") as Control?)?.action
    version = c.optional("version"); pick = c.value("pick", false); apply = c.value("apply", false)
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
  /// The values behind the words (BD69): a share as used of total, a plain number, a time, an amount in US dollars
  /// (`plan`: at API prices), and `missing` when the machine did not say.
  public var used: Double?
  public var total: Double?
  public var number: Double?
  public var at: String?
  public var amount: Double?
  public var plan: Bool?
  public var missing: Bool
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); label = c.string("label"); value = c.string("value")
    state = c.optional("state"); meter = c.optional("meter"); pill = c.optional("pill"); hint = c.optional("hint"); link = c.optional("link")
    used = c.optional("used"); total = c.optional("total"); number = c.optional("number"); at = c.optional("at")
    amount = c.optional("amount"); plan = c.optional("plan"); missing = c.value("missing", false)
  }
}

/// A provider's use: a plan's windows, or a key's spend over the Spend period in US dollars (null: no price recorded).
public struct ProviderUsage: Decodable, Sendable, Hashable {
  public struct Window: Decodable, Sendable, Hashable {
    /// `used` is nil while the window has not been read; `absent` when the plan has no such window.
    public var window: String; public var used: Double?; public var absent: Bool; public var resetsAt: String?; public var personId: Int?; public var person: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      window = c.string("window"); used = c.optional("used"); absent = c.value("absent", false); resetsAt = c.optional("resetsAt"); personId = c.optional("personId"); person = c.optional("person")
    }
  }
  public var kind: String
  public var windows: [Window]
  public var spent: Double?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    kind = c.string("kind"); windows = c.list("windows"); spent = c.optional("spent")
  }
}

public struct Item: Decodable, Sendable, Hashable, Identifiable {
  public enum Touch: String, Decodable, Sendable { case online, offline, late }
  public var id: String
  public var title: String
  public var subtitle: String?
  public var state: BoardState?
  public var stateLine: String?
  public var lines: [String]
  public var facts: [Fact]
  public var folded: [String]
  public var controls: [Control]
  /// The item's thing and its state in a few words, where it has them (BD69).
  public var name: String?
  public var value: String?
  /// A machine's touch with the Board.
  public var touch: Touch?
  /// A provider's use.
  public var usage: ProviderUsage?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); title = c.string("title"); subtitle = c.optional("subtitle")
    state = c.optional("state"); stateLine = c.optional("stateLine")
    lines = c.list("lines"); facts = c.list("facts"); folded = c.list("folded"); controls = c.list("controls")
    name = c.optional("name"); value = c.optional("value"); touch = c.optional("touch"); usage = c.optional("usage")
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
  /// The warning named by its thing and where (BD21), its state in a few words, and the step a person takes.
  public var title: String
  public var value: String?
  public var step: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    key = c.string("key"); id = c.optional("id") ?? key
    machine = c.string("machine"); kind = c.string("kind")
    raisedAt = c.string("raisedAt"); checkedAt = c.string("checkedAt")
    what = c.string("what"); todo = c.string("todo"); asOf = c.string("asOf")
    facts = c.list("facts"); group = c.value("group", 2); controls = c.list("controls")
    title = c.optional("title") ?? what; value = c.optional("value"); step = c.optional("step")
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

/// A line of Status's history (BD25): about a warning, what happened to it (`event`, worded in `kind`) and the warning by
/// its title and state; any other line is its whole line as `title`.
public struct HistoryRow: Decodable, Sendable, Hashable, Identifiable {
  public enum Event: String, Decodable, Sendable { case raised, seen, cleared }
  public var id: String
  public var at: String
  public var time: String
  public var event: Event?
  public var kind: String?
  public var title: String
  public var value: String?
  public var times: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); at = c.string("at"); time = c.string("time"); event = c.optional("event"); kind = c.optional("kind")
    title = c.string("title"); value = c.optional("value"); times = c.optional("times")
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
    /// The Spend period in words, and its totals in US dollars: spent on keys, and plans' use at API prices.
    public var period: String?; public var spent: Double?; public var atApi: Double?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); total = c.optional("total"); about = c.optional("about"); unread = c.optional("unread"); empty = c.optional("empty")
      priced = c.list("priced"); none = c.optional("none")
      period = c.optional("period"); spent = c.optional("spent"); atApi = c.optional("atApi")
    }
  }
  public struct Plugin: Decodable, Sendable, Hashable, Identifiable {
    public var id: String; public var name: String; public var items: [Item]
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); id = c.string("id"); name = c.string("name"); items = c.list("items") }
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
  /// What each plugin switched on has to say; none when none has.
  public var plugins: [Plugin]
  /// The number of gaps in the history; nil when it could not be read.
  public var gaps: Int?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    gaps = c.optional("gaps")
    checked = c.optional("checked"); checkedLine = c.string("checkedLine"); running = c.value("running", false)
    failed = c.optional("failed"); pressedLine = c.optional("pressedLine"); controls = c.list("controls")
    topOnly = c.value("topOnly", false)
    warnings = c.optional("warnings"); asks = c.optional("asks"); cutOff = c.optional("cutOff"); providers = c.optional("providers")
    machines = c.optional("machines"); costs = c.optional("costs"); history = c.optional("history"); foot = c.optional("foot"); plugins = c.list("plugins")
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
    public var line: String; public var state: BoardState?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      line = c.string("line"); state = c.optional("state")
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
  /// A chat's state beyond its normal one (BD70), worst first; absent when it is open and quiet or archived.
  public struct Status: Decodable, Sendable, Hashable {
    public enum Kind: String, Decodable, Sendable {
      case cutOff, outOfTouch, gone, held, answering, switching, reopening, reconnecting, paused, making, archiving, deleting, unknown
    }
    public var kind: Kind; public var line: String; public var state: BoardState?; public var lines: [String]; public var since: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      kind = Kind(rawValue: c.string("kind")) ?? .unknown; line = c.string("line"); state = c.optional("state")
      lines = c.list("lines"); since = c.optional("since")
    }
  }
  /// Its cost over the Spend period in US dollars: nil when no price is recorded; `plan`: at API prices.
  public struct Cost: Decodable, Sendable, Hashable {
    public var amount: Double?; public var plan: Bool
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      amount = c.optional("amount"); plan = c.value("plan", false)
    }
  }
  public var last: When?
  public var lastLine: String
  public var controls: [Control]
  public var personId: Int
  public var channel: String
  public var archived: Bool
  public var status: Status?
  public var engine: String
  public var model: String
  public var preset: String
  public var machine: String
  public var cost: Cost?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    personId = c.value("personId", 0); channel = c.string("channel"); archived = c.value("archived", false); status = c.optional("status")
    engine = c.string("engine"); model = c.string("model"); preset = c.string("preset")
    machine = c.string("machine"); cost = c.optional("cost")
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
  /// Every chat once, archived ones included, for a table the app sorts and groups itself (BD69).
  public var rows: [ChatRow]
  public var people: [Person]
  public struct Person: Decodable, Sendable, Hashable, Identifiable {
    public var id: Int; public var name: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); id = c.value("id", 0); name = c.string("name") }
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    rows = c.list("rows"); people = c.list("people")
    empty = c.optional("empty"); unread = c.optional("unread"); columns = c.optional("columns")
    held = c.list("held"); gone = c.list("gone"); groups = c.list("groups"); archived = c.optional("archived")
  }
}

/// A message's attachment (BD73): a picture is drawn in the conversation, anything else is a row of its name and `line`.
public struct Attachment: Decodable, Sendable, Hashable, Identifiable {
  public enum Kind: String, Decodable, Sendable { case image, voice, file }
  public var id: String
  public var fileName: String
  public var kind: Kind
  public var size: Int
  /// The Board path that serves its bytes, read through the API.
  public var path: String
  /// Its kind and size worded, for a row.
  public var line: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); fileName = c.string("fileName"); kind = c.value("kind", .file); size = c.value("size", 0); path = c.string("path"); line = c.optional("line")
  }
}

public struct Message: Decodable, Sendable, Hashable, Identifiable {
  public struct Answer: Decodable, Sendable, Hashable {
    public var who: String
    public var text: String
    public var files: [Attachment]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      who = c.string("who"); text = c.string("text"); files = c.list("files")
    }
  }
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
  /// What the person sent with it; what the chat sent back is under its answer.
  public var files: [Attachment]
  public var answer: Answer?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); message = c.value("message", 0); at = c.string("at"); day = c.string("day"); time = c.string("time")
    who = c.string("who"); hub = c.value("hub", false); cut = c.value("cut", false); cutMark = c.optional("cutMark")
    text = c.string("text"); files = c.list("files"); answer = c.optional("answer")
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
  public var base: Base
  public var chat: Int
  public var name: String
  public var crumb: BoardLink?
  public var state: ChatRow.StateWords
  public var head: [Control]
  public var headAbout: String?
  public var needs: [Item]
  public var agent: Agent?
  /// Its name with Rename, only where a rename can apply (BD72).
  public var rename: BoardForm?
  public var progress: BoardForm?
  public var setup: Setup?
  /// Its preset, the chat's only agent choice (EN03 BD54).
  public var change: BoardForm?
  public var harvest: Harvest?
  public var tools: BoardLink?
  public var downloads: [Item]
  public var history: History?
  /// The presses the chat's state allows, in order, for a toolbar.
  public var toolbar: [Control]
  public var overview: Overview?
  /// A change asked and not yet carried out, in words.
  public var pending: String?
  public struct Overview: Decodable, Sendable, Hashable {
    public struct Permission: Decodable, Sendable, Hashable {
      public var tool: String?; public var rule: String
      public init(tool: String?, rule: String) { self.tool = tool; self.rule = rule }
    }
    /// A tool server that is the person's tool with a sign-in or a key: its link to that tool's login, and the Board's
    /// words for its state while it does not work.
    public struct ServerTool: Decodable, Sendable, Hashable {
      public var server: String; public var link: BoardLink; public var mark: String?
      public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        server = c.string("server"); link = try c.decode(BoardLink.self, forKey: AnyKey("link")); mark = c.optional("mark")
      }
    }
    public var facts: [Fact]; public var permissions: [Permission]; public var servers: [String]; public var serverTools: [ServerTool]; public var personId: Int
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      facts = c.list("facts"); permissions = c.list("permissions"); servers = c.list("servers"); serverTools = c.list("serverTools"); personId = c.value("personId", 0)
    }
  }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    toolbar = c.list("toolbar"); overview = c.optional("overview"); pending = c.optional("pending")
    chat = c.value("chat", 0); name = c.string("name"); crumb = c.optional("crumb")
    state = try c.decode(ChatRow.StateWords.self, forKey: AnyKey("state"))
    head = c.list("head"); headAbout = c.optional("headAbout"); needs = c.list("needs")
    agent = c.optional("agent"); rename = c.optional("rename"); progress = c.optional("progress"); setup = c.optional("setup")
    change = c.optional("change"); harvest = c.optional("harvest"); tools = c.optional("tools")
    downloads = c.list("downloads"); history = c.optional("history")
  }
  /// The chat's forms, in the order the inspector shows them.
  public var forms: [BoardForm] { [rename, agent?.form, change, harvest?.form, harvest?.limit, progress].compactMap { $0 } }
}

/// A worker, a council, or a job with no worker yet, on Workers (WK15 WK16): its state as a fixed name, worded by
/// `stateLine` as the page words it; times ISO, cost in US dollars.
public struct WorkRow: Decodable, Sendable, Hashable, Identifiable {
  public enum Kind: String, Decodable, Sendable { case worker, council }
  public enum State: String, Decodable, Sendable { case waiting, working, done, failed, stopped }
  public struct Tokens: Decodable, Sendable, Hashable {
    public var input: Double; public var output: Double
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); input = c.value("input", 0); output = c.value("output", 0) }
  }
  public var id: String
  public var kind: Kind
  public var worker: Int?
  public var task: String
  public var chatId: Int
  public var chat: String
  public var setup: String?
  public var machine: String?
  public var state: State
  public var stateLine: String?
  public var startedAt: String?
  public var endedAt: String?
  public var cost: Double?
  public var tokens: Tokens?
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); kind = Kind(rawValue: c.string("kind")) ?? .worker; worker = c.optional("worker"); task = c.string("task")
    chatId = c.value("chatId", 0); chat = c.string("chat"); setup = c.optional("setup"); machine = c.optional("machine")
    state = State(rawValue: c.string("state")) ?? .working; stateLine = c.optional("stateLine")
    startedAt = c.optional("startedAt"); endedAt = c.optional("endedAt"); cost = c.optional("cost"); tokens = c.optional("tokens")
    controls = c.list("controls")
  }
}

public struct WorkersView: Decodable, Sendable, Hashable {
  public var base: Base
  public var empty: String?
  public var unread: String?
  public var running: [WorkRow]
  public var finished: [WorkRow]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    empty = c.optional("empty"); unread = c.optional("unread"); running = c.list("running"); finished = c.list("finished")
  }
}

/// A worker's own page (WK17): its facts, its commands with their input, its result or why it has none, and what its
/// engine reported, redacted as the Board redacts them (X27).
public struct WorkerView: Decodable, Sendable, Hashable {
  public struct Command: Decodable, Sendable, Hashable {
    public var name: String; public var input: String?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); name = c.string("name"); input = c.optional("input") }
  }
  public var base: Base
  public var row: WorkRow
  public var facts: [Fact]
  public var commands: [Command]
  public var result: String?
  public var why: String?
  public var reported: [String]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    row = try c.decode(WorkRow.self, forKey: AnyKey("row"))
    facts = c.list("facts"); commands = c.list("commands"); result = c.optional("result"); why = c.optional("why"); reported = c.list("reported")
  }
}

/// A machine on Settings' Machines tab: its role, version, when it was last seen, its update, its name and working
/// chats as forms, and an added machine's Retire and Retire as lost.
public struct MachineRow: Decodable, Sendable, Hashable, Identifiable {
  public enum Role: String, Decodable, Sendable { case main, added }
  public struct Update: Decodable, Sendable, Hashable {
    public var state: String; public var line: String; public var controls: [Control]
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); state = c.string("state"); line = c.string("line"); controls = c.list("controls") }
  }
  public struct Said: Decodable, Sendable, Hashable {
    public var line: String; public var control: Action?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); line = c.string("line"); control = (c.optional("control") as Control?)?.action }
  }
  public struct Slots: Decodable, Sendable, Hashable {
    public var form: BoardForm?; public var max: Int; public var recommended: Int?; public var recommendedLines: [String]; public var use: Action?
    public var below: String?; public var held: Int; public var heldLine: String; public var anyway: Said?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      form = c.optional("form"); max = c.value("max", 0); recommended = c.optional("recommended"); recommendedLines = c.list("recommendedLines")
      use = (c.optional("use") as Control?)?.action; below = c.optional("below"); held = c.value("held", 0); heldLine = c.string("heldLine"); anyway = c.optional("anyway")
    }
  }
  public struct Retire: Decodable, Sendable, Hashable {
    public var about: String; public var controls: [Control]; public var preview: Said?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); about = c.string("about"); controls = c.list("controls"); preview = c.optional("preview") }
  }
  public var id: String
  public var machine: String
  public var name: String
  public var role: Role
  public var roleLine: String
  public var version: String?
  public var lastSeen: String
  public var older: String?
  public var update: Update?
  public var rename: BoardForm?
  public var slots: Slots?
  public var retire: Retire?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); machine = c.string("machine"); name = c.string("name"); role = Role(rawValue: c.string("role")) ?? .added
    roleLine = c.string("roleLine"); version = c.optional("version"); lastSeen = c.string("lastSeen"); older = c.optional("older")
    update = c.optional("update"); rename = c.optional("rename"); slots = c.optional("slots"); retire = c.optional("retire")
  }
}

public struct MachinesView: Decodable, Sendable, Hashable {
  public struct Join: Decodable, Sendable, Hashable, Identifiable {
    public var id: String; public var machine: String; public var title: String; public var askedAt: String?; public var form: BoardForm?; public var remove: Action?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      id = c.string("id"); machine = c.string("machine"); title = c.string("title"); askedAt = c.optional("askedAt"); form = c.optional("form")
      remove = (c.optional("remove") as Control?)?.action
    }
  }
  public struct Update: Decodable, Sendable, Hashable {
    public var version: String; public var line: String; public var control: Action?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      version = c.string("version"); line = c.string("line"); control = (c.optional("control") as Control?)?.action
    }
  }
  public var base: Base
  public var unread: String?
  public var update: Update?
  public var machines: [MachineRow]
  public var joinsTitle: String
  public var joinsEmpty: String?
  public var joins: [Join]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    unread = c.optional("unread"); update = c.optional("update"); machines = c.list("machines")
    joinsTitle = c.string("joinsTitle"); joinsEmpty = c.optional("joinsEmpty"); joins = c.list("joins")
  }
}

/// Settings' Chats, Household or Advanced tab (BD68 BD69): each group a form applied as it changes, saved with its tab,
/// group and version; a copy on an added machine is read only (BD47).
public struct SettingsTabView: Decodable, Sendable, Hashable {
  public struct Install: Decodable, Sendable, Hashable {
    public var title: String; public var about: String; public var facts: [Fact]
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); title = c.string("title"); about = c.string("about"); facts = c.list("facts") }
  }
  public struct SharedNotes: Decodable, Sendable, Hashable {
    public var title: String; public var line: String; public var link: BoardLink?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); title = c.string("title"); line = c.string("line"); link = c.optional("link") }
  }
  public var base: Base
  public var tab: String
  public var version: String
  public var readOnly: Bool
  public var readOnlyLine: String?
  public var groups: [BoardForm]
  public var install: Install?
  public var sharedNotes: SharedNotes?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    tab = c.string("tab"); version = c.string("version"); readOnly = c.value("readOnly", false); readOnlyLine = c.optional("readOnlyLine")
    groups = c.list("groups"); install = c.optional("install"); sharedNotes = c.optional("sharedNotes")
  }
}

/// One machine where a preset's engine cannot run, or is not checked, waits or installs, with Install and then its yes.
public struct EngineOffer: Decodable, Sendable, Hashable, Identifiable {
  public var id: String; public var machine: String; public var name: String; public var line: String; public var state: String
  public var ask: String?; public var controls: [Action]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); machine = c.string("machine"); name = c.string("name"); line = c.string("line"); state = c.string("state"); ask = c.optional("ask")
    controls = (c.list("controls") as [Control]).compactMap(\.action)
  }
}

/// A preset on Settings' Agents tab (EN03 EN04 EN07 EN08 EN27 IH16): its values, its card as one form saved with Save,
/// who uses it, the household's default and its presses, Remove, and what keeps it from running.
public struct PresetRow: Decodable, Sendable, Hashable, Identifiable {
  public struct Efforts: Decodable, Sendable, Hashable {
    /// `price`: what the model costs, in one line, where the preset is paid by key and it is known.
    public var model: String; public var choices: [Choice]; public var price: String?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); model = c.string("model"); choices = c.list("choices"); price = c.optional("price") }
  }
  /// Dollars per million tokens, in and out.
  public struct Price: Decodable, Sendable, Hashable { public var input: Double; public var output: Double }
  public struct Person: Decodable, Sendable, Hashable {
    public var id: Int; public var name: String; public var role: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); id = c.value("id", 0); name = c.string("name"); role = c.string("role") }
  }
  public struct UsedBy: Decodable, Sendable, Hashable {
    public var people: [Person]; public var chats: Int; public var lines: [Fact]
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); people = c.list("people"); chats = c.value("chats", 0); lines = c.list("lines") }
  }
  public struct Household: Decodable, Sendable, Hashable {
    public var `is`: Bool; public var line: String; public var ask: String?; public var controls: [Action]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      `is` = c.value("is", false); line = c.string("line"); ask = c.optional("ask"); controls = (c.list("controls") as [Control]).compactMap(\.action)
    }
  }
  public struct Remove: Decodable, Sendable, Hashable {
    public var line: String; public var control: Action?
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); line = c.string("line"); control = (c.optional("control") as Control?)?.action }
  }
  public var id: String
  public var name: String
  public var engine: String
  public var engineLine: String
  public var pays: String
  public var paysLine: String
  public var provider: String
  public var model: String
  public var effort: String
  public var price: Price?
  public var form: BoardForm?
  public var more: [String]
  public var efforts: [Efforts]
  public var usedBy: UsedBy?
  public var household: Household?
  public var remove: Remove?
  public var problems: [String]
  public var offers: [EngineOffer]
  public var links: [BoardLink]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); name = c.string("name"); engine = c.string("engine"); engineLine = c.string("engineLine"); pays = c.string("pays"); paysLine = c.string("paysLine")
    provider = c.string("provider"); model = c.string("model"); effort = c.string("effort"); price = c.optional("price"); form = c.optional("form"); more = c.list("more"); efforts = c.list("efforts")
    usedBy = c.optional("usedBy"); household = c.optional("household"); remove = c.optional("remove"); problems = c.list("problems"); offers = c.list("offers"); links = c.list("links")
  }
  /// The efforts a model takes, as its card offers them.
  public func efforts(for model: String) -> [Choice]? { efforts.first { $0.model == model }?.choices }
}

/// Settings' Agents tab: the presets, the household's default machine, and Add a preset's combinations with their forms.
public struct AgentsView: Decodable, Sendable, Hashable {
  public struct Combo: Decodable, Sendable, Hashable, Identifiable {
    public var id: String; public var engine: String; public var pays: String; public var label: String; public var line: String; public var form: BoardForm?
    public var efforts: [PresetRow.Efforts]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      id = c.string("id"); engine = c.string("engine"); pays = c.string("pays"); label = c.string("label"); line = c.string("line"); form = c.optional("form")
      efforts = c.list("efforts")
    }
  }
  public struct Add: Decodable, Sendable, Hashable {
    public var title: String; public var lead: String; public var combos: [Combo]
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); title = c.string("title"); lead = c.string("lead"); combos = c.list("combos") }
  }
  public var base: Base
  public var version: String
  public var empty: String?
  public var noHousehold: String?
  public var presets: [PresetRow]
  public var machine: BoardForm?
  public var add: Add?
  public var landed: String?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    version = c.string("version"); empty = c.optional("empty"); noHousehold = c.optional("noHousehold"); presets = c.list("presets")
    machine = c.optional("machine"); add = c.optional("add"); landed = c.optional("landed")
  }
}

public enum Page: Decodable, Sendable, Hashable {
  case status(StatusView)
  case chats(ChatsView)
  case chat(ChatView)
  case workers(WorkersView)
  case worker(WorkerView)
  case machines(MachinesView)
  case keys(KeysView)
  case provider(ProviderView)
  case people(PeopleView)
  case person(PersonView)
  case plugins(PluginsView)
  case personAdd(PersonAddView)
  case settings(SettingsTabView)
  case agents(AgentsView)
  case search(ChatsSearchView)
  case backup(BackupView)
  case logs(LogsView)
  /// A view of a type this app does not draw: opened in the browser at its path.
  case unsupported(Base)

  public init(from decoder: Decoder) throws {
    let base = try Base(from: decoder)
    switch base.type {
    case "status": self = .status(try StatusView(from: decoder))
    case "chats": self = .chats(try ChatsView(from: decoder))
    case "chat": self = .chat(try ChatView(from: decoder))
    case "workers": self = .workers(try WorkersView(from: decoder))
    case "worker": self = .worker(try WorkerView(from: decoder))
    case "machines": self = .machines(try MachinesView(from: decoder))
    case "keys": self = .keys(try KeysView(from: decoder))
    case "provider": self = .provider(try ProviderView(from: decoder))
    case "people": self = .people(try PeopleView(from: decoder))
    case "person": self = .person(try PersonView(from: decoder))
    case "plugins": self = .plugins(try PluginsView(from: decoder))
    case "person-add": self = .personAdd(try PersonAddView(from: decoder))
    case "settings": self = .settings(try SettingsTabView(from: decoder))
    case "agents": self = .agents(try AgentsView(from: decoder))
    case "chats-search": self = .search(try ChatsSearchView(from: decoder))
    case "backup": self = .backup(try BackupView(from: decoder))
    case "logs": self = .logs(try LogsView(from: decoder))
    default: self = .unsupported(base)
    }
  }
  /// A form of the page by its id, among those whose settings apply one by one: as the last answer left it.
  public func form(_ id: String) -> BoardForm? {
    let forms: [BoardForm?] = switch self {
    case .chat(let v): v.forms
    case .settings(let v): v.groups
    case .machines(let v): v.machines.flatMap { [$0.rename, $0.slots?.form] }
    case .person(let v): [v.rename, v.quiet?.form, v.harvest]
    case .plugins(let v): v.plugins.flatMap { [$0.switch] + $0.people.flatMap(\.settings.tables).flatMap(\.lists).map(\.form) }
    case .agents(let v): [v.machine]
    case .backup(let v): [v.settings]
    default: []
    }
    return forms.compactMap { $0 }.first { $0.id == id }
  }
  public var base: Base {
    switch self {
    case .status(let v): v.base
    case .chats(let v): v.base
    case .chat(let v): v.base
    case .workers(let v): v.base
    case .worker(let v): v.base
    case .machines(let v): v.base
    case .keys(let v): v.base
    case .provider(let v): v.base
    case .people(let v): v.base
    case .person(let v): v.base
    case .plugins(let v): v.base
    case .personAdd(let v): v.base
    case .settings(let v): v.base
    case .agents(let v): v.base
    case .search(let v): v.base
    case .backup(let v): v.base
    case .logs(let v): v.base
    case .unsupported(let b): b
    }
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
