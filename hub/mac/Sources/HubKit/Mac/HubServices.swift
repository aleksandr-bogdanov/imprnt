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

  /// The Hub's program and the PATH it runs with, as the person's login shell has them: found once, run directly.
  private var found: (program: String, path: String)?

  public init() {}

  public func read() async -> ServicesAnswer {
    await run(["services", "--json"])
  }

  public func change(_ change: Change, part: String? = nil) async -> ServicesAnswer {
    await run(["services", change.rawValue] + (part.map { [$0] } ?? []) + ["--json"])
  }

  private func run(_ args: [String]) async -> ServicesAnswer {
    guard let hub = await locate() else { return ServicesAnswer(hub: false, said: Lines.macNoHub) }
    var environment = ProcessInfo.processInfo.environment
    environment["PATH"] = hub.path
    guard let r = await Run.result(hub.program, args, environment: environment, errors: true, within: 180) else {
      // The program is gone since it was found: looked for again next time.
      found = nil
      return ServicesAnswer(hub: false, said: Lines.macNoHub)
    }
    if let answer = ServicesAnswer.parse(r.out) { return answer }
    let said = String(decoding: r.out, as: UTF8.self).split(separator: "\n").last { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    return ServicesAnswer(hub: false, said: said.map { Lines.macServicesFailed(reason: String($0)) } ?? Lines.macServicesSilent)
  }

  /// The install puts `imprnt-hub` on the PATH of the person's login shell, with Bun beside it; the app, started by
  /// launchd, has neither. The shell's environment is read once and the program found on its PATH.
  private func locate() async -> (program: String, path: String)? {
    if let found { return found }
    guard let env = await Run.output("/bin/zsh", ["-lc", "env"], within: 20) else { return nil }
    let path = String(decoding: env, as: UTF8.self).split(separator: "\n").first { $0.hasPrefix("PATH=") }.map { String($0.dropFirst(5)) } ?? ""
    let program = path.split(separator: ":").map { "\($0)/imprnt-hub" }.first { FileManager.default.isExecutableFile(atPath: $0) }
    found = program.map { ($0, path) }
    return found
  }
}
