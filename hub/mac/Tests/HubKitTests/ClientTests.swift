import Foundation
import Testing
@testable import HubKit

// The client reads and presses only through the API, presses once, and tells why a Board gives no answer (MA06 MA07).
@Suite("Client") struct ClientTests {
  let address = BoardAddress("127.0.0.1:4337")!

  @Test func addressIsTheBoardsOwnName() {
    #expect(BoardAddress("localhost:1337")?.shown == "127.0.0.1:1337")
    #expect(BoardAddress("http://100.64.0.9:1337/")?.api("/chats/5?before=-3").absoluteString == "http://100.64.0.9:1337/api/v1/chats/5?before=-3")
    #expect(BoardAddress("100.64.0.9:1337")?.api("/").absoluteString == "http://100.64.0.9:1337/api/v1/")
    #expect(BoardAddress("  ") == nil)
  }

  @Test func readAgainIsMarked() async {
    let t = FakeTransport.board()
    let c = BoardClient(address: address, transport: t)
    _ = await c.read("/chats/5?before=-3", refresh: true)
    _ = await c.read("/", refresh: false)
    #expect(t.sent.map { $0.url!.absoluteString } == ["http://127.0.0.1:4337/api/v1/chats/5?before=-3&refresh=1", "http://127.0.0.1:4337/api/v1/"])
    #expect(t.sent.allSatisfy { $0.httpMethod == "GET" && $0.timeoutInterval == Timeouts.read })
  }

  @Test func noPressBeforeTheBoardAnswersAsOne() async {
    let t = FakeTransport.board()
    let c = BoardClient(address: address, transport: t)
    let seen = Action(id: "seen", label: "Seen", path: "/seen", fields: ["key": ["k"]])
    #expect(await c.press(seen) == .notSent)
    #expect(t.sent.isEmpty)
    guard case .ok = await c.meta() else { Issue.record("no meta"); return }
    guard case .answer(.page(.status)) = await c.press(seen) else { Issue.record("no status"); return }
    let post = t.sent.last!
    #expect(post.httpMethod == "POST" && post.url!.path() == "/api/v1/seen")
    #expect(post.value(forHTTPHeaderField: "content-type") == "application/json")
    #expect(post.value(forHTTPHeaderField: "Origin") == nil && post.value(forHTTPHeaderField: "Cookie") == nil)
    let body = try? JSONSerialization.jsonObject(with: post.httpBody!) as? [String: [String: [String]]]
    #expect(body == ["fields": ["key": ["k"]]])
    #expect(post.timeoutInterval == Timeouts.press)
  }

  @Test func aPressIsSentOnceAndWaitsItsTime() async {
    let t = FakeTransport { r in
      if r.url!.path() == "/api/v1/meta" { return .init(status: 200, type: "application/json", body: try Fixtures.data("meta")) }
      throw URLError(.timedOut)
    }
    let c = BoardClient(address: address, transport: t)
    _ = await c.meta()
    let retry = Action(id: "retry", label: "Retry", path: "/backup/retry", timeout: 2100)
    #expect(await c.press(retry) == .noAnswer)
    let posts = t.sent.filter { $0.httpMethod == "POST" }
    #expect(posts.count == 1)
    #expect(posts.first?.timeoutInterval == 2100)
  }

  @Test func anOlderBoard() async {
    let t = FakeTransport { r in
      switch r.url!.path() {
      case "/settings.js": return .init(status: 200, type: "text/javascript; charset=utf-8", body: json("x"))
      default: return .init(status: 404, type: "text/html; charset=utf-8", body: json("<html>"))
      }
    }
    let c = BoardClient(address: address, transport: t)
    guard case .failed(let o) = await c.meta() else { Issue.record("answered"); return }
    #expect(o == .older)
    #expect(o.line(address) == Lines.macOlderBoard(address: address.shown))
    // The summary the app polls says the same, so an older Board never counts as silent (MA19).
    guard case .failed(let s) = await c.summary() else { Issue.record("answered"); return }
    #expect(s == .older)
    #expect(t.sent.allSatisfy { $0.httpMethod == "GET" })
    #expect(await c.press(Action(id: "s", label: "S", path: "/seen")) == .notSent)
  }

  @Test func notABoard() async {
    let t = FakeTransport { _ in .init(status: 404, type: "text/html", body: json("<html>")) }
    guard case .failed(let o) = await BoardClient(address: address, transport: t).meta() else { Issue.record("answered"); return }
    #expect(o == .notABoard)
  }

  @Test func unreachableSaysWhy() async {
    let t = FakeTransport { _ in throw URLError(.cannotConnectToHost) }
    guard case .failed(.unreachable(let reason)) = await BoardClient(address: address, transport: t).summary() else { Issue.record("answered"); return }
    #expect(!reason.isEmpty && !reason.hasSuffix("."))
  }

  /// A read the app gave up, as a page left, says nothing about the Board: it is no outage (MA07).
  @Test func aCancelledReadIsNoOutage() async {
    let t = FakeTransport { _ in throw URLError(.cancelled) }
    guard case .cancelled = await BoardClient(address: address, transport: t).read("/chats", refresh: true) else { Issue.record("an outage"); return }
    var reach = Reachability()
    let looked = await Watch.look(BoardClient(address: address, transport: t), seen: Seen(), reach: &reach, wanted: Wanted(warnings: true, questions: true), now: .now)
    #expect(looked.outage == nil && looked.summary == nil && looked.reach == nil)
  }

  /// What the app does on its own sends only GETs: a look at the summary and a view read again (MA06 BD65).
  @Test func lookingSendsOnlyReads() async {
    let t = FakeTransport.board()
    let c = BoardClient(address: address, transport: t)
    _ = await c.meta()
    var reach = Reachability()
    let looked = await Watch.look(c, seen: Seen(), reach: &reach, wanted: Wanted(), now: .now)
    #expect(looked.summary != nil)
    _ = await Watch.again(c, "/")
    _ = await Watch.again(c, "/chats/5")
    #expect(!t.sent.isEmpty && t.sent.allSatisfy { $0.httpMethod == "GET" })
    #expect(t.sent.filter { $0.url!.path().hasPrefix("/api/v1/chats") || $0.url!.path() == "/api/v1/" }.allSatisfy { $0.url!.query()?.contains("refresh=1") == true })
  }
}
