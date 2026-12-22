import Foundation

// Status as values (MA24): what needs a person in one list, each plan's and key's use in a few words, and each
// machine's facts, one row per fact. The app only draws these; what is shown, and how it is worded, is decided here.

/// A thing on Status: a warning, a question waiting for a yes or a cut-off turn, named by its thing and its state in a
/// few words, with its presses and the step a person takes that none of them does.
public struct NeedRow: Identifiable, Hashable, Sendable {
  public enum Kind: Sendable { case warning, ask, cutOff, info }
  public var id: String
  public var kind: Kind
  public var title: String
  public var value: String?
  public var step: String?
  /// The Board's whole line and its facts, for the tooltip and Copy.
  public var more: [String]
  public var controls: [Control]
  /// When a warning was raised.
  public var raisedAt: String?
  /// What a warning found, one per line (a Vault Check's problems), shown under the row when it is opened.
  public var findings: [String] = []

  public init(warning w: Warning) {
    id = w.id; kind = w.waits ? .warning : .info; title = w.title; value = w.value; step = w.step
    more = (w.value == nil ? [] : [w.what]) + w.facts
    controls = w.controls; raisedAt = w.raisedAt; findings = w.facts
  }

  public init(ask: Item) {
    id = ask.id; kind = .ask; title = ask.name ?? ask.title; value = ask.value; step = nil; more = []; controls = ask.controls
  }

  public init(cutOff: Item) {
    id = cutOff.id; kind = .cutOff; title = cutOff.name ?? cutOff.title; value = cutOff.value; step = nil; more = []; controls = cutOff.controls
  }

  /// "Title: value", then the step and the rest, one per line, as Copy puts it.
  public var copy: String {
    ([[title, value].compactMap { $0 }.joined(separator: ": ")] + [step].compactMap { $0 } + more).joined(separator: "\n")
  }
}

/// A plan's or a key's use: a plan's windows, each worded with its share used, or a key's spend over the period.
public struct UsageRow: Identifiable, Hashable, Sendable {
  public struct Window: Hashable, Sendable {
    public var line: String
    /// Percent used, 0 to 100; nil while not read.
    public var used: Double?
    public var full: Bool
    public var resetsAt: String?
  }
  public var id: String
  public var name: String
  /// Whose own login the windows are, when not the household's.
  public var who: String?
  public var windows: [Window]
  /// A key's spend in words; nil for a plan.
  public var spent: String?
}

/// The machines' facts: a cell per machine for each fact, the machine's cells making its section on Status.
public struct MachineGrid: Hashable, Sendable {
  public struct Cell: Hashable, Sendable {
    public var text: String
    public var meter: Double?
    /// A real risk in words: nearly full, hot, a late report.
    public var pill: String?
    public var hint: String?
    /// Not recorded: shown quietly.
    public var missing = false
    /// The value and its pill, as copied.
    public var shown: String { [text, pill ?? ""].filter { !$0.isEmpty }.joined(separator: " ") }
  }
  public struct Row: Identifiable, Hashable, Sendable {
    public var id: String
    public var label: String
    public var cells: [Cell]
  }
  public var machines: [String]
  public var rows: [Row]
}

/// A window at nine tenths or more is said to be nearly full, as the Board says it beside the same window.
let nearlyFull = 90.0

/// The facts in the order a person reads a machine: its memory and disk together, then load, agents, heat and when it
/// last reported. A fact the Board adds later comes after them.
private let factOrder = ["runner", "memory", "disk", "load", "chats", "temperature", "report"]

extension StatusView {
  /// What needs a person, as the menu bar counts it: warnings that offer a press or a step, questions waiting for a
  /// yes, and cut-off turns.
  public var needs: [NeedRow] {
    (warnings?.act ?? []).map(NeedRow.init(warning:)) + (asks ?? []).map(NeedRow.init(ask:)) + (cutOff?.items ?? []).map(NeedRow.init(cutOff:))
  }

  /// The warnings that only inform.
  public var forInformation: [NeedRow] { (warnings?.info ?? []).map(NeedRow.init(warning:)) }

  /// Each plan with its windows, a row per login, the household's first; each key with its spend over the Spend period.
  public func usage(_ f: Formats) -> [UsageRow] {
    (providers?.items ?? []).flatMap { p -> [UsageRow] in
      let u = p.usage
      let window = { (w: ProviderUsage.Window) -> UsageRow.Window? in
        guard let used = w.used else {
          return w.window == "fiveHours" ? UsageRow.Window(line: w.absent ? Lines.macWindowNone : Lines.macWindowNotRead, used: nil, full: false, resetsAt: nil) : nil
        }
        let percent = String(Int(used.rounded()))
        let line: String
        switch w.window {
        case "fiveHours": line = Lines.macWindowFiveHours(percent: percent)
        case "week": line = Lines.macWindowWeek(percent: percent)
        default: return nil
        }
        return UsageRow.Window(line: line, used: min(max(used, 0), 100), full: used >= nearlyFull, resetsAt: w.resetsAt)
      }
      if u?.kind == "key" {
        let amount = u?.spent.map(f.amount) ?? Lines.macNoPrice
        return [UsageRow(id: p.id, name: p.title, windows: [], spent: costs?.period.map { Lines.macKeySpent(spent: amount, period: $0) } ?? amount)]
      }
      let all = u?.windows ?? []
      // A Board that names no window at all has read none.
      if all.isEmpty { return [UsageRow(id: p.id, name: p.title, windows: [UsageRow.Window(line: Lines.macWindowNotRead, used: nil, full: false, resetsAt: nil)])] }
      var logins: [Int?] = []
      for w in all where !logins.contains(w.personId) { logins.append(w.personId) }
      return logins.map { id in
        let mine = all.filter { $0.personId == id }
        return UsageRow(id: id.map { "\(p.id)/\($0)" } ?? p.id, name: p.title, who: mine.first?.person.map { Lines.statusQuotaWho(person: $0) },
                        windows: mine.compactMap(window), spent: nil)
      }
    }
  }

  /// The period's totals: what keys spent, and what plans' use would cost at API prices.
  public func costTotals(_ f: Formats) -> String? {
    guard let spent = costs?.spent, let atApi = costs?.atApi else { return nil }
    return Lines.macCostTotals(spent: f.amount(spent), atApi: f.amount(atApi))
  }

  /// The machines' facts, their state first. A fact no machine recorded is left out.
  public func machineGrid(_ f: Formats) -> MachineGrid? {
    guard let items = machines?.items, !items.isEmpty else { return nil }
    let ids = items.flatMap { $0.facts.map(\.id) }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
      .sorted { (factOrder.firstIndex(of: $0) ?? factOrder.count) < (factOrder.firstIndex(of: $1) ?? factOrder.count) }
    var rows = [MachineGrid.Row(id: "state", label: Lines.macState, cells: items.map(stateCell))]
    for id in ids {
      let facts = items.map { m in m.facts.first { $0.id == id } }
      guard let label = facts.compactMap({ $0?.label }).first, facts.contains(where: { $0 != nil && !$0!.missing }) else { continue }
      rows.append(MachineGrid.Row(id: id, label: label, cells: facts.map { $0.map { cell($0, f) } ?? MachineGrid.Cell(text: "") }))
    }
    return MachineGrid(machines: items.map(\.title), rows: rows)
  }
}

extension StatusView {
  /// Each machine's health as Machines shows it, by the machine's id: its state, and each fact as the same short value
  /// Status shows, in Status's order.
  public func health(_ f: Formats) -> [String: MachineHealth] {
    Dictionary((machines?.items ?? []).map { m in
      let facts = m.facts.filter { !$0.missing }
        .sorted { (factOrder.firstIndex(of: $0.id) ?? factOrder.count) < (factOrder.firstIndex(of: $1.id) ?? factOrder.count) }
        .map { MachineHealth.Fact(id: $0.id, label: $0.label, cell: cell($0, f)) }
      return (m.id, MachineHealth(state: stateCell(m), facts: facts))
    }, uniquingKeysWith: { a, _ in a })
  }
}

/// A machine's health as values: its state, and its facts, each a label and a short value.
public struct MachineHealth: Hashable, Sendable {
  public struct Fact: Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var cell: MachineGrid.Cell
  }
  public var state: MachineGrid.Cell
  public var facts: [Fact]
  public subscript(_ id: String) -> MachineGrid.Cell? { facts.first { $0.id == id }?.cell }
}

private func stateCell(_ m: Item) -> MachineGrid.Cell {
  switch m.touch {
  case .offline?: MachineGrid.Cell(text: Lines.statusOffline)
  case .late?: MachineGrid.Cell(text: "", pill: Lines.macReportLate)
  case .online?, nil: MachineGrid.Cell(text: Lines.macOnline)
  }
}

/// One fact as a short value: a share as used of total, a number, degrees, a time; the Board's words otherwise.
private func cell(_ fact: Fact, _ f: Formats) -> MachineGrid.Cell {
  if fact.missing { return MachineGrid.Cell(text: fact.value, missing: true) }
  var c = MachineGrid.Cell(text: fact.value, meter: fact.meter, pill: fact.pill, hint: fact.hint)
  if let used = fact.used, let total = fact.total {
    c.text = Lines.macOfGigabytes(used: number(used, f), total: number(total, f))
    c.hint = fact.value
  } else if let at = fact.at {
    c.text = f.time(at)
    c.hint = f.full(at)
  } else if let n = fact.number {
    c.text = fact.id == "temperature" ? Lines.macDegrees(n: number(n, f)) : number(n, f)
    c.hint = fact.hint ?? fact.value
  }
  return c
}

/// A number with at most one decimal, in the household's words.
private func number(_ x: Double, _ f: Formats) -> String {
  x.formatted(.number.precision(.fractionLength(0...1)).locale(f.locale))
}
