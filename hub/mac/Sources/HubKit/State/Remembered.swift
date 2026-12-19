import Foundation

// The app's own settings and what it remembers, kept on this Mac only (page 223's Settings). What was notified is kept
// for each Board apart, by the Board's machine and address, so another Board starts with a first silent look (MA17).

public final class Remembered: @unchecked Sendable {
  let defaults: UserDefaults
  public init(_ defaults: UserDefaults = .standard) { self.defaults = defaults }

  public var address: BoardAddress? {
    get { defaults.string(forKey: "boardAddress").flatMap(BoardAddress.init) }
    set { defaults.set(newValue?.base.absoluteString, forKey: "boardAddress") }
  }

  public var notifyWarnings: Bool {
    get { defaults.object(forKey: "notifyWarnings") as? Bool ?? true }
    set { defaults.set(newValue, forKey: "notifyWarnings") }
  }
  public var notifyQuestions: Bool {
    get { defaults.object(forKey: "notifyQuestions") as? Bool ?? true }
    set { defaults.set(newValue, forKey: "notifyQuestions") }
  }
  public var notifyReach: Bool {
    get { defaults.object(forKey: "notifyReach") as? Bool ?? true }
    set { defaults.set(newValue, forKey: "notifyReach") }
  }

  static func board(_ machine: String, _ address: BoardAddress) -> String { "seen.\(machine).\(address.shown)" }

  public func seen(machine: String, address: BoardAddress) -> Seen {
    guard let data = defaults.data(forKey: Self.board(machine, address)) else { return Seen() }
    return (try? JSONDecoder().decode(Seen.self, from: data)) ?? Seen()
  }

  public func keep(_ seen: Seen, machine: String, address: BoardAddress) {
    defaults.set(try? JSONEncoder().encode(seen), forKey: Self.board(machine, address))
  }
}
