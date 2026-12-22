import Foundation

// What a person has typed and not saved yet (MA12): kept across every read again, shown as not saved, sent with the
// settings version its form was read with, so a save over someone else's newer change is refused as on the Board
// (BD46 BD68). Drafts belong to one page: they end with a submit of their form or when the page changes.

public struct Draft: Sendable, Hashable {
  /// The version of the form when the person started typing in it.
  public var version: String?
  public var values: [String: [String]] = [:]
  /// Counts the person's changes, so a save clears only what it sent.
  public var revision = 0
}

public struct Drafts: Sendable, Hashable {
  public private(set) var path: String
  public private(set) var forms: [String: Draft] = [:]
  /// The form typed in last: the one Return saves.
  public private(set) var last: String?

  public init(path: String) { self.path = path }

  /// The value an input shows: what was typed, or what the Board read.
  public func value(_ input: Input, in form: BoardForm) -> [String] {
    forms[form.id]?.values[input.name] ?? input.value
  }

  public func changed(_ input: Input, in form: BoardForm) -> Bool {
    guard let typed = forms[form.id]?.values[input.name] else { return false }
    return typed != input.value
  }

  public func editing(_ form: BoardForm) -> Bool { forms[form.id] != nil }

  public mutating func set(_ input: Input, in form: BoardForm, to value: [String]) {
    var draft = forms[form.id] ?? Draft(version: form.version)
    draft.values[input.name] = value
    draft.revision += 1
    forms[form.id] = draft
    last = form.id
  }

  /// The press a form's submit sends: the Board's own fields, every input as shown, and the version it was read with.
  public func submit(_ form: BoardForm) -> Action? {
    guard var action = form.submit else { return nil }
    for input in form.inputs where input.kind != .unsupported { action.fields[input.name] = sent(input, value(input, in: form), form) }
    if let version = forms[form.id]?.version ?? form.version { action.fields["version"] = [version] }
    return action
  }

  /// What an input posts: a group of boxes also posts the empty value its form carries after them, so none ticked is
  /// sent as none, as the page's form sends it.
  private func sent(_ input: Input, _ value: [String], _ form: BoardForm) -> [String] {
    input.kind == .checks ? value + (form.submit?.fields[input.name] ?? []) : value
  }

  /// The press for one setting applied as it changed (P3): that input as shown, every other input as the Board has
  /// it, so a value typed elsewhere in the form and not applied stays unsent, and the version the form was read with.
  public func submit(_ form: BoardForm, only input: Input) -> Action? {
    guard var action = form.submit else { return nil }
    for i in form.inputs where i.kind != .unsupported { action.fields[i.name] = sent(i, i.name == input.name ? value(i, in: form) : i.value, form) }
    if let version = forms[form.id]?.version ?? form.version { action.fields["version"] = [version] }
    return action
  }

  /// The press for several settings of a form changed by one pick, such as a named style: those values, every other
  /// input as the Board has it.
  public func submit(_ form: BoardForm, setting values: [String: [String]]) -> Action? {
    guard var action = form.submit else { return nil }
    for i in form.inputs where i.kind != .unsupported { action.fields[i.name] = sent(i, values[i.name] ?? i.value, form) }
    if let version = form.version { action.fields["version"] = [version] }
    return action
  }

  /// One setting the Board took: its draft goes, unless it was changed again while the press was out. The form's other
  /// drafts stay, to be sent against the form as the Board now has it, so the person's own apply never makes their next
  /// one stale.
  public mutating func applied(_ input: String, in form: String, sent: [String]?) {
    guard var draft = forms[form] else { return }
    if draft.values[input] == sent { draft.values[input] = nil }
    draft.version = nil
    forms[form] = draft.values.isEmpty ? nil : draft
  }

  /// Where a form's draft is now, to hand back to `saved` when its submit is answered.
  public func revision(_ form: String) -> Int { forms[form]?.revision ?? 0 }

  /// A submit the Board took: the form shows the Board's values again. What was typed while the submit was out stays,
  /// to be saved against the form as the Board now has it.
  public mutating func saved(_ form: String, at revision: Int) {
    guard var draft = forms[form] else { return }
    if draft.revision == revision { forms[form] = nil; return }
    draft.version = nil
    forms[form] = draft
  }

  /// A choice the Board refused goes back to the saved value; the form's other drafts stay (P3).
  public mutating func discard(_ input: Input, in form: BoardForm) {
    forms[form.id]?.values[input.name] = nil
    if forms[form.id]?.values.isEmpty == true { forms[form.id] = nil }
  }

  /// Save Again after a stale refusal: what was typed goes with the form's version as the Board has it now, since the
  /// person has seen the newer value beside it (BD46).
  public mutating func rebase(_ form: String) {
    forms[form]?.version = nil
  }

  /// A move to another page drops what was typed on this one.
  public mutating func moved(to path: String) {
    if path != self.path { self.path = path; forms = [:]; last = nil }
  }
}

/// Which read answers may still be shown (2.1): one read per view at a time, and an answer is dropped when the view's
/// path changed or a press on the view was sent after the read began.
public struct ReadGate: Sendable, Hashable {
  public private(set) var generation = 0
  public private(set) var reading = false
  public init() {}

  /// Starts a read, or nil while one is under way.
  public mutating func begin() -> Int? {
    if reading { return nil }
    reading = true
    return generation
  }
  public mutating func end(_ started: Int) -> Bool {
    if started == generation { reading = false }
    return started == generation
  }
  /// A press sent or the path changed: any read under way is answered into nothing, and the next may start.
  public mutating func invalidate() {
    generation += 1
    reading = false
  }
}
