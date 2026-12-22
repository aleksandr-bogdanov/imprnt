import Foundation

// The one way the app reaches the Board: its API at /api/v1 on the Board's own address (MA06 BD61). A read is a GET, a
// press a POST of the form's fields as JSON, sent once and never again by itself (MA28). The client sends no Origin, no
// Sec-Fetch-Site and no cookies, so the Board serves it as a program that is no browser (BD63).

/// The Board's address as the Board answers to it: its Tailscale address or 127.0.0.1, never `localhost` (MA05 BD03).
public struct BoardAddress: Sendable, Hashable, Codable {
  public let base: URL

  public init?(_ typed: String) {
    var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    while text.hasSuffix("/") { text.removeLast() }
    if text.isEmpty { return nil }
    if !text.contains("://") { text = "http://" + text }
    guard var parts = URLComponents(string: text), parts.scheme == "http" || parts.scheme == "https", let host = parts.host, !host.isEmpty else { return nil }
    // The Board refuses a name it does not answer to; this Mac's own Board answers to 127.0.0.1.
    if host == "localhost" { parts.host = "127.0.0.1" }
    parts.path = ""; parts.query = nil; parts.fragment = nil
    guard let url = parts.url else { return nil }
    base = url
  }

  /// The address as a person types it: host and port.
  public var shown: String {
    let host = base.host() ?? ""
    return base.port.map { "\(host):\($0)" } ?? host
  }

  /// The API's URL of a Board path, which may carry its own query.
  public func api(_ path: String) -> URL { URL(string: base.absoluteString + "/api/v1" + (path.hasPrefix("/") ? path : "/" + path))! }
  /// The Board page itself, for the browser.
  public func page(_ path: String) -> URL { URL(string: base.absoluteString + (path.hasPrefix("/") ? path : "/" + path))! }
}

/// What sends a request: URLSession in the app, a fake in the tests.
public protocol Transport: Sendable {
  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct SessionTransport: Transport {
  let session: URLSession
  public init() {
    // Nothing kept between requests: no cookies, no cache, no credentials.
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.urlCredentialStorage = nil
    session = URLSession(configuration: config)
  }
  public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (data, response) = try await session.data(for: request, delegate: NoRedirects.shared)
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    return (data, http)
  }
}

/// A redirect is answered as it came, never followed: a followed 307 or 308 would send a press again, perhaps to
/// another host. A Board's API does not redirect, so such an answer is no Board's.
final class NoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  static let shared = NoRedirects()
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
}

/// Why the Board gives no answer the app can use (MA07).
public enum Outage: Sendable, Hashable {
  case unreachable(reason: String)
  case notABoard
  /// A Board older than the API: it has no /api/v1 yet.
  case older

  public func line(_ address: BoardAddress) -> String {
    switch self {
    case .unreachable(let reason): Lines.macUnreachable(address: address.shown, reason: reason)
    case .notABoard: Lines.macNotABoard(address: address.shown)
    case .older: Lines.macOlderBoard(address: address.shown)
    }
  }
}

public enum Read<T: Sendable>: Sendable {
  case ok(T)
  case failed(Outage)
  /// The read was given up by the app itself, as a page left: no answer, and nothing about the Board.
  case cancelled
}

public enum Pressed: Sendable, Hashable {
  case answer(Answer)
  /// No answer within the press's time, or the connection dropped: the press may have been done (2.1).
  case noAnswer
  /// Not sent: this address has not answered as a Board with the API.
  case notSent
}

/// Reads only: what polls on its own gets this, and so can never press (MA06 BD65).
public protocol BoardReading: Sendable {
  var address: BoardAddress { get }
  func meta() async -> Read<Meta>
  func summary() async -> Read<Summary>
  /// A view's read; `refresh` marks a read again, which starts nothing on the Hub (BD65).
  func read(_ path: String, refresh: Bool) async -> Read<Answer>
}

/// Times each kind of call waits for its answer, in seconds (2.1).
public enum Timeouts {
  public static let quick: TimeInterval = 10
  public static let read: TimeInterval = 20
  public static let press: TimeInterval = 60
  /// An attachment's bytes, which may be a long recording or a large file.
  public static let file: TimeInterval = 300
}

public actor BoardClient: BoardReading {
  public nonisolated let address: BoardAddress
  let transport: Transport
  /// Whether this address answered /api/v1/meta as a Board with the API: no press goes anywhere else.
  private var confirmed = false

  public init(address: BoardAddress, transport: Transport = SessionTransport()) {
    self.address = address
    self.transport = transport
  }

  public func meta() async -> Read<Meta> {
    switch await get(address.api("/meta"), timeout: Timeouts.quick) {
    case .failed(let outage): return .failed(outage)
    case .cancelled: return .cancelled
    case .ok(let (data, http)):
      if http.statusCode == 200, let meta = try? JSONDecoder().decode(Meta.self, from: data), meta.api >= 1 {
        confirmed = true
        return .ok(meta)
      }
      confirmed = false
      return .failed(await notTheAPI(http))
    }
  }

  public func summary() async -> Read<Summary> {
    switch await get(address.api("/summary"), timeout: Timeouts.quick) {
    case .failed(let outage): return .failed(outage)
    case .cancelled: return .cancelled
    case .ok(let (data, http)):
      guard isJSON(http), let s = try? JSONDecoder().decode(Summary.self, from: data) else { return .failed(await notTheAPI(http)) }
      return .ok(s)
    }
  }

  public func read(_ path: String, refresh: Bool) async -> Read<Answer> {
    switch await get(address.api(refresh ? Self.again(path) : path), timeout: Timeouts.read) {
    case .failed(let outage): return .failed(outage)
    case .cancelled: return .cancelled
    case .ok(let (data, http)):
      guard isJSON(http), let answer = try? JSONDecoder().decode(Answer.self, from: data) else { return .failed(await notTheAPI(http)) }
      return .ok(answer)
    }
  }

  /// An attachment's bytes, by the route its message names (BD73); nil when the Board did not send them.
  public func file(_ path: String) async -> Data? {
    guard case .ok(let (data, http)) = await get(address.api(path), timeout: Timeouts.file), http.statusCode == 200, !isJSON(http) else { return nil }
    return data
  }

  /// Sends a press once. Never retried: on a timeout or a dropped connection the caller says the press may have been
  /// done and reads the view again (2.1 MA28).
  public func press(_ action: Action) async -> Pressed {
    guard confirmed else { return .notSent }
    var request = URLRequest(url: address.api(action.path), timeoutInterval: action.timeout ?? Timeouts.press)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpShouldHandleCookies = false
    request.httpBody = try? JSONEncoder().encode(["fields": action.fields])
    do {
      let (data, _) = try await transport.send(request)
      guard let answer = try? JSONDecoder().decode(Answer.self, from: data) else { return .noAnswer }
      return .answer(answer)
    } catch {
      return .noAnswer
    }
  }

  /// A read again: `refresh=1` added to the path's own query (BD65).
  static func again(_ path: String) -> String { path + (path.contains("?") ? "&" : "?") + "refresh=1" }

  private func get(_ url: URL, timeout: TimeInterval) async -> Read<(Data, HTTPURLResponse)> {
    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = "GET"
    request.httpShouldHandleCookies = false
    do { return .ok(try await transport.send(request)) }
    catch {
      if error is CancellationError || (error as? URLError)?.code == .cancelled || Task.isCancelled { return .cancelled }
      return .failed(.unreachable(reason: Self.reason(error)))
    }
  }

  /// An answer that is not the API's: a Board older than the API answers its 404 page as HTML and still serves its own
  /// script (2.2 MA07); anything else answers, but not as a Board.
  private func notTheAPI(_ http: HTTPURLResponse) async -> Outage {
    if http.statusCode == 404, !isJSON(http), await servesBoardScript() { return .older }
    return .notABoard
  }

  private func servesBoardScript() async -> Bool {
    guard case .ok(let (_, http)) = await get(address.page("/settings.js"), timeout: Timeouts.quick) else { return false }
    return http.statusCode == 200 && (http.value(forHTTPHeaderField: "content-type") ?? "").contains("javascript")
  }

  private nonisolated func isJSON(_ http: HTTPURLResponse) -> Bool {
    (http.value(forHTTPHeaderField: "content-type") ?? "").contains("json")
  }

  /// The system's own words for a failed connection, without their closing period: the line adds its own.
  static func reason(_ error: Error) -> String {
    var words = (error as? URLError)?.localizedDescription ?? error.localizedDescription
    while words.hasSuffix(".") { words.removeLast() }
    return words
  }
}
