import Foundation

// Accounts' rows (MA24): what the Hub signs in with, one row per thing a person sets. A plan is one row per engine
// and whose login it is, the household's and each person's own, with the secrets its machines hold folded in; every
// other secret is one row by its name, its holders folded in, as Show, Change and Remove act on the name. A plan's and
// a key's use come from Status's Usage, under the same ids, so a provider's name there selects its row here.

public struct AccountEntry: Identifiable, Hashable, Sendable {
  public enum Section: String, CaseIterable, Sendable {
    case plans, keys, tools, apps, hub
    public var title: String {
      switch self {
      case .plans: Lines.macSectionPlans
      case .keys: Lines.macSectionKeys
      case .tools: Lines.macToolLogins
      case .apps: Lines.macSectionApps
      case .hub: Lines.macGroupHub
      }
    }
  }
  /// A plan's or a key's id as Status's Usage has it ("provider:<id>", "provider:<engine>/<person>"); any other
  /// secret's "secret:<name>".
  public var id: String
  public var section: Section
  public var name: String
  public var whose: String
  /// The state only when it is not the normal one: not set, a login broken.
  public var state: String
  public var bad: Bool
  public var usage: String
  /// When it was last set on any holder, for sorting; and in words.
  public var setAt: String
  public var setLine: String
  /// The secret on each of its holders: for a plan, its login on each machine.
  public var secrets: [SecretRow]
  /// The plan login setting behind a plan, when the Board has one.
  public var plan: PlanLoginRow?
  /// The provider's page with its logins and its use by day: a plan's engine, a key's "key-<name>".
  public var provider: String?
  /// A plan's login on its machines: household, or person-<id>.
  public var login: String?
  public var personId: Int?
  public var usageRow: UsageRow?

  /// Whether a link from elsewhere names this row: a provider by Status's id, a person's tool logins ("tools:<id>"),
  /// or one tool of theirs (`toolSelector`).
  public func named(by selector: String) -> Bool {
    if selector.hasPrefix("tools:") { return section == .tools && personId.map(String.init) == String(selector.dropFirst(6)) }
    if selector.hasPrefix("tool:"), let tool = secrets.first?.tool { return section == .tools && selector == Self.toolSelector(person: tool.personId, tool: tool.tool) }
    return id == selector
  }

  /// One tool of a person's, as a chat's tool server names it: "tool:<person id>/<tool>".
  public static func toolSelector(person: Int, tool: String) -> String { "tool:\(person)/\(tool)" }
}

extension KeysView {
  /// The rows, in sections: plans, keys, tool logins, chat apps, then the Hub's own.
  public func accounts(status: StatusView?, formats: Formats) -> [AccountEntry] {
    let usage = Dictionary((status?.usage(formats) ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let broken = Set((status?.providers?.items ?? []).filter { $0.state == .bad }.map(\.id))
    let usageLine = { (u: UsageRow?) in u.map { $0.spent ?? $0.windows.map(\.line).joined(separator: ", ") } ?? "" }
    let latest = { (rows: [SecretRow]) in rows.compactMap(\.setAt).max() ?? "" }

    // Plans: the household's login of every plan Status names or the Board sets, then each person's own.
    let planSecrets = secrets.filter { $0.section == "plans" }
    var engines: [String] = (status?.providers?.items ?? []).map { String($0.id.dropFirst("provider:".count)) }.filter { !$0.hasPrefix("key-") }
    for p in planLogins?.items ?? [] where !engines.contains(p.engine) { engines.append(p.engine) }
    var plans: [(engine: String, person: Int?)] = engines.map { ($0, nil) }
    for p in planLogins?.items ?? [] { if let id = p.personId { plans.append((p.engine, id)) } }
    let planRows = plans.map { engine, person -> AccountEntry in
      let login = person.map { "person-\($0)" } ?? "household"
      let held = planSecrets.filter { $0.secret == "plan/\(engine)/\(login)" }
      let setting = planLogins?.items.first { $0.engine == engine && $0.personId == person }
      let id = "provider:" + engine + (person.map { "/\($0)" } ?? "")
      let title = status?.providers?.items.first { $0.id == "provider:" + engine }?.title ?? setting?.engineName ?? engine
      let bad = person == nil && broken.contains("provider:" + engine)
      return AccountEntry(id: id, section: .plans, name: title, whose: held.first?.owner ?? setting?.person ?? "",
                          state: bad ? Lines.macLoginBroken : "", bad: bad, usage: usageLine(usage[id]), setAt: latest(held),
                          setLine: held.first(where: { $0.setAt == latest(held) })?.setLine ?? "", secrets: held, plan: setting,
                          provider: engine, login: login, personId: person, usageRow: usage[id])
    }

    // Every other secret, one row by its name.
    var names: [String] = []
    for s in secrets where s.section != "plans" && !names.contains(s.secret) { names.append(s.secret) }
    let others = names.map { name -> AccountEntry in
      let held = secrets.filter { $0.secret == name }
      let first = held[0]
      let section: AccountEntry.Section = switch first.section {
      case "keys": .keys
      case "tools": .tools
      case "apps": .apps
      default: .hub
      }
      let key = name.hasPrefix("keys/") ? "key-" + name.dropFirst("keys/".count) : nil
      let id = key.map { "provider:" + $0 } ?? "secret:" + name
      let unset = held.contains { $0.setAt == nil }
      return AccountEntry(id: id, section: section, name: first.title, whose: first.owner, state: unset ? first.setLine : "", bad: unset && section != .hub,
                          usage: usageLine(usage[id]), setAt: latest(held), setLine: held.first(where: { $0.setAt == latest(held) })?.setLine ?? first.setLine,
                          secrets: held, provider: key, personId: first.tool?.personId ?? first.personId, usageRow: usage[id])
    }
    return planRows + others
  }
}
