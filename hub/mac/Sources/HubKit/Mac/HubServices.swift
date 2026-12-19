import Foundation

// This Mac's Hub programs (MA20), asked of the Hub's own program: `imprnt-hub services --json`, which uses the Hub's
// service manager and helper and never asks for a password. The app keeps no knowledge of services of its own.

public struct ServicesAnswer: Decodable, Sendable, Hashable {
  public struct Part: Decodable, Sendable, Hashable, Identifiable {
    public var part: String
    public var label: String
    public var running: Bool
    public var line: String
    public var id: String { part }
  }
  public struct Log: Decodable, Sendable, Hashable, Identifiable {
    public var part: String
    public var path: String
    public var id: String { part }
  }
  public var hub: Bool
  public var kind: String?
  public var machine: String?
  public var ok: Bool?
  public var said: String?
  public var parts: [Part]
  public var logs: [Log]

  public init(hub: Bool, said: String?) { self.hub = hub; self.said = said; parts = []; logs = [] }
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    hub = c.value("hub", false); kind = c.optional("kind"); machine = c.optional("machine")
    ok = c.optional("ok"); said = c.optional("said"); parts = c.list("parts"); logs = c.list("logs")
  }

  /// The line that names this Mac's place in the household.
  public var kindLine: String {
    if !hub { return said ?? Lines.macNoHub }
    return kind == "added" ? Lines.macAddedMachine : Lines.macMainMachine
  }

  public static func parse(_ data: Data) -> ServicesAnswer? { try? JSONDecoder().decode(ServicesAnswer.self, from: data) }
}

public actor HubServices {
  public enum Change: String, Sendable { case start, stop, restart }

  /// The Hub's command, found once in the person's login shell, where the install put it on the PATH.
  private var found: String??

  public init() {}

  public func read() async -> ServicesAnswer {
    await run(["services", "--json"])
  }

  public func change(_ change: Change, part: String? = nil) async -> ServicesAnswer {
    await run(["services", change.rawValue] + (part.map { [$0] } ?? []) + ["--json"])
  }

  private func command() async -> String? {
    if let found { return found }
    let out = await Run.output("/bin/zsh", ["-lc", "command -v imprnt-hub"], within: 10)
    let path = out.flatMap { String(data: $0, encoding: .utf8) }?.trimmingCharacters(in: .whitespacesAndNewlines)
    let result = (path?.hasPrefix("/") ?? false) ? path : nil
    found = .some(result)
    return result
  }

  private func run(_ args: [String]) async -> ServicesAnswer {
    guard let program = await command() else { return ServicesAnswer(hub: false, said: Lines.macNoHub) }
    // Through the login shell, so the Hub finds Bun and its programs on the PATH the install set.
    let quoted = ([program] + args).map { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(separator: " ")
    guard let r = await Run.result("/bin/zsh", ["-lc", "exec " + quoted], within: 180), let answer = ServicesAnswer.parse(r.out) else {
      return ServicesAnswer(hub: false, said: Lines.macNoHub)
    }
    return answer
  }
}
