import Foundation

// Finding the Board at the first start (MA05): this Mac's own Board first, then each Tailscale machine that is online
// and answers the API on port 1337, from Tailscale's own list on this Mac.

public struct Found: Sendable, Hashable, Identifiable {
  public var address: BoardAddress
  public var machine: String
  public var id: String { address.shown }
}

public enum Discovery {
  public static let port = 1337
  /// Where Tailscale's command lives on a Mac: the app's own, then Homebrew's on Apple silicon and on Intel.
  public static let tailscalePaths = [
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/opt/homebrew/bin/tailscale",
    "/usr/local/bin/tailscale",
  ]

  /// The online peers of `tailscale status --json`, each by its first IPv4 address and its machine name.
  public static func peers(_ json: Data) -> [(name: String, ip: String)] {
    guard let root = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
          let peers = root["Peer"] as? [String: Any] else { return [] }
    return peers.values.compactMap { value -> (String, String)? in
      guard let peer = value as? [String: Any], peer["Online"] as? Bool == true,
            let ips = peer["TailscaleIPs"] as? [String],
            let ip = ips.first(where: { $0.contains(".") && !$0.contains(":") }) else { return nil }
      let name = (peer["HostName"] as? String) ?? ip
      return (name, ip)
    }.sorted { $0.0 < $1.0 }
  }

  /// Every address to try, in order: this Mac, then the online Tailscale peers.
  public static func candidates(tailscale: Data?) -> [BoardAddress] {
    var out = [BoardAddress("127.0.0.1:\(port)")!]
    for peer in peers(tailscale ?? Data()) { if let a = BoardAddress("\(peer.ip):\(port)") { out.append(a) } }
    return out
  }

  /// The Boards that answer the API, probed at once, two seconds each. This Mac's own Board, when it answers, is the
  /// only one: it is the Board this Mac belongs to.
  public static func find(_ candidates: [BoardAddress], probe: @escaping @Sendable (BoardAddress) async -> Meta?) async -> [Found] {
    let answers = await withTaskGroup(of: (Int, Found?).self) { group in
      for (i, address) in candidates.enumerated() {
        group.addTask { (i, await probe(address).map { Found(address: address, machine: $0.machine) }) }
      }
      var out: [(Int, Found)] = []
      for await (i, found) in group { if let found { out.append((i, found)) } }
      return out.sorted { $0.0 < $1.0 }.map(\.1)
    }
    if let local = answers.first, local.address == candidates.first { return [local] }
    return answers
  }

  /// `tailscale status --json` from the first Tailscale command found, or nothing.
  public static func tailscaleStatus() async -> Data? {
    guard let program = tailscalePaths.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else { return nil }
    return await Run.output(program, ["status", "--json"], within: 5)
  }

  /// The real probe: the address's meta, within two seconds.
  public static func probe(_ address: BoardAddress) async -> Meta? {
    let client = BoardClient(address: address, transport: QuickTransport(seconds: 2))
    if case .ok(let meta) = await client.meta() { return meta }
    return nil
  }
}

/// A transport whose every request waits at most a few seconds, for probing many machines at once.
struct QuickTransport: Transport {
  let seconds: TimeInterval
  let inner = SessionTransport()
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    var r = request
    r.timeoutInterval = seconds
    return try await inner.send(r)
  }
}

/// Runs a program and hands back what it printed, or nothing when it failed or took too long.
public enum Run {
  public static func output(_ program: String, _ args: [String], environment: [String: String]? = nil, within seconds: TimeInterval) async -> Data? {
    guard let r = await result(program, args, environment: environment, within: seconds), r.status == 0 else { return nil }
    return r.out
  }

  /// Runs a program to its end and hands back its output and status, however it ended.
  /// With `errors`, what the program says on its error output comes in its output too.
  public static func result(_ program: String, _ args: [String], environment: [String: String]? = nil, errors: Bool = false, within seconds: TimeInterval) async -> (status: Int32, out: Data)? {
    await withCheckedContinuation { (done: CheckedContinuation<(Int32, Data)?, Never>) in
      let process = Process()
      process.executableURL = URL(fileURLWithPath: program)
      process.arguments = args
      if let environment { process.environment = environment }
      let out = Pipe()
      process.standardOutput = out
      process.standardError = errors ? out : FileHandle.nullDevice
      process.standardInput = FileHandle.nullDevice
      let box = OnceResult(done)
      // Read as it comes, so a long answer never fills the pipe and stalls the program.
      let collected = Collected()
      out.fileHandleForReading.readabilityHandler = { h in collected.add(h.availableData) }
      process.terminationHandler = { p in
        out.fileHandleForReading.readabilityHandler = nil
        collected.add(out.fileHandleForReading.readDataToEndOfFile())
        box.finish((p.terminationStatus, collected.all))
      }
      do { try process.run() } catch { box.finish(nil); return }
      DispatchQueue.global().asyncAfter(deadline: .now() + seconds) {
        if process.isRunning { process.terminate() }
      }
    }
  }
}

/// A continuation resumed once, whether the program ran or could not start.
final class OnceResult: @unchecked Sendable {
  private var continuation: CheckedContinuation<(Int32, Data)?, Never>?
  private let lock = NSLock()
  init(_ c: CheckedContinuation<(Int32, Data)?, Never>) { continuation = c }
  func finish(_ value: (Int32, Data)?) {
    lock.lock(); let c = continuation; continuation = nil; lock.unlock()
    c?.resume(returning: value)
  }
}

/// What a program printed, gathered from the pipe's reader as it comes.
final class Collected: @unchecked Sendable {
  private var data = Data()
  private let lock = NSLock()
  func add(_ chunk: Data) { lock.lock(); data.append(chunk); lock.unlock() }
  var all: Data { lock.lock(); defer { lock.unlock() }; return data }
}
