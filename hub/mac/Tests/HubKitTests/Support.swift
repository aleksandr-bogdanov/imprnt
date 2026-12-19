import Foundation
@testable import HubKit

/// The Board API's real answers, written by the demo Board (hub/src/board/api/fixtures-dump.ts). IMPRNT_API_FIXTURES
/// points at another copy of them.
enum Fixtures {
  static let folder: URL = {
    if let other = ProcessInfo.processInfo.environment["IMPRNT_API_FIXTURES"] { return URL(fileURLWithPath: other) }
    return URL(fileURLWithPath: #filePath).deletingLastPathComponent()
      .appendingPathComponent("../../../src/board/api/fixtures").standardizedFileURL
  }()

  static func data(_ name: String) throws -> Data { try Data(contentsOf: folder.appendingPathComponent(name + ".json")) }
  static func answer(_ name: String) throws -> Answer { try JSONDecoder().decode(Answer.self, from: data(name)) }
  static func page(_ name: String) throws -> Page {
    guard case .page(let p) = try answer(name) else { throw Failure.notAPage }
    return p
  }
  enum Failure: Error { case notAPage }
}

/// A transport that answers from a table and keeps every request it was sent.
final class FakeTransport: Transport, @unchecked Sendable {
  struct Reply { var status: Int; var type: String; var body: Data }
  private let lock = NSLock()
  private var _sent: [URLRequest] = []
  var sent: [URLRequest] { lock.withLock { _sent } }
  let answer: @Sendable (URLRequest) throws -> Reply

  init(_ answer: @escaping @Sendable (URLRequest) throws -> Reply) { self.answer = answer }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    lock.withLock { _sent.append(request) }
    let r = try answer(request)
    let http = HTTPURLResponse(url: request.url!, statusCode: r.status, httpVersion: "HTTP/1.1", headerFields: ["content-type": r.type])!
    return (r.body, http)
  }

  /// A Board with the API: its fixtures at their paths.
  static func board() -> FakeTransport {
    FakeTransport { request in
      let path = request.url!.path()
      let name: String
      switch path {
      case "/api/v1/meta": name = "meta"
      case "/api/v1/summary": name = "summary"
      case "/api/v1/", "/api/v1": name = "status"
      case "/api/v1/chats": name = "chats"
      case "/api/v1/seen": name = "press-status-done"
      default: name = path.hasPrefix("/api/v1/chats/") ? "chat-open" : "error-missing"
      }
      return Reply(status: name == "error-missing" ? 404 : 200, type: "application/json", body: try Fixtures.data(name))
    }
  }
}

func json(_ text: String) -> Data { Data(text.utf8) }
