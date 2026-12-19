import Foundation
import Testing
@testable import HubKit

// Finding the Board (MA05) and this Mac's Hub programs and logs (MA20 MA21).
@Suite("Discovery") struct DiscoveryTests {
  let status = json(#"""
  {"Self":{"HostName":"this","TailscaleIPs":["100.64.0.1"],"Online":true},
   "Peer":{
     "a":{"HostName":"pi","TailscaleIPs":["fd7a:115c::2","100.64.0.2"],"Online":true},
     "b":{"HostName":"phone","TailscaleIPs":["100.64.0.3"],"Online":false},
     "c":{"HostName":"mini","TailscaleIPs":["100.64.0.4","fd7a:115c::4"],"Online":true}}}
  """#)

  @Test func onlinePeersByTheirFirstIPv4() {
    let peers = Discovery.peers(status)
    #expect(peers.map(\.name) == ["mini", "pi"])
    #expect(peers.map(\.ip) == ["100.64.0.4", "100.64.0.2"])
    #expect(Discovery.peers(json("nope")).isEmpty)
  }

  @Test func thisMacFirstThenTailscale() {
    #expect(Discovery.candidates(tailscale: status).map(\.shown) == ["127.0.0.1:1337", "100.64.0.4:1337", "100.64.0.2:1337"])
    #expect(Discovery.candidates(tailscale: nil).map(\.shown) == ["127.0.0.1:1337"])
  }

  @Test func whatAnswers() async throws {
    let meta = try JSONDecoder().decode(Meta.self, from: Fixtures.data("meta"))
    let all = Discovery.candidates(tailscale: status)
    let local = await Discovery.find(all) { _ in meta }
    #expect(local.map(\.address.shown) == ["127.0.0.1:1337"])
    let two = await Discovery.find(all) { $0.shown.hasPrefix("127.") ? nil : meta }
    #expect(two.map(\.address.shown) == ["100.64.0.4:1337", "100.64.0.2:1337"])
    #expect(await Discovery.find(all) { _ in nil }.isEmpty)
  }
}

@Suite("Services") struct ServicesTests {
  @Test func anAddedMachine() {
    let a = ServicesAnswer.parse(json(#"{"hub":true,"kind":"added","machine":"mini","parts":[{"part":"chats","label":"Chats","running":true,"line":"Chats: running"},{"part":"repair","label":"Self-repair","running":false,"line":"Self-repair: stopped"}],"logs":[{"part":"chats","path":"/tmp/chats.log"}]}"#))!
    #expect(a.kindLine == Lines.macAddedMachine)
    #expect(a.parts.map(\.part) == ["chats", "repair"])
    #expect(a.logs.first?.path == "/tmp/chats.log")
  }

  @Test func noHub() {
    let a = ServicesAnswer.parse(json(#"{"hub":false,"said":"The Hub is not installed on this Mac.","parts":[],"logs":[]}"#))!
    #expect(!a.hub && a.kindLine == Lines.macNoHub)
  }

  @Test func aLogFollowedAsItGrows() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("hub-log-\(UUID().uuidString).log")
    try "one\ntwo\nhalf".write(to: file, atomically: true, encoding: .utf8)
    var tail = LogTail(path: file.path)
    #expect(read(&tail) == true)
    #expect(tail.lines == ["one", "two"])
    let h = try FileHandle(forWritingTo: file)
    try h.seekToEnd(); try h.write(contentsOf: Data(" line\nthree\n".utf8)); try h.close()
    #expect(read(&tail) == true)
    #expect(tail.lines == ["one", "two", "half line", "three"])
    #expect(read(&tail) == false)
    try "new\n".write(to: file, atomically: true, encoding: .utf8)
    #expect(read(&tail) == true)
    #expect(tail.lines == ["new"])
    // A character cut between two reads is whole once its line is.
    let e = Array("é\n".utf8)
    let g = try FileHandle(forWritingTo: file)
    try g.seekToEnd(); try g.write(contentsOf: Data(e[0..<1])); try g.close()
    #expect(read(&tail) == false)
    let k = try FileHandle(forWritingTo: file)
    try k.seekToEnd(); try k.write(contentsOf: Data(e[1...])); try k.close()
    #expect(read(&tail) == true)
    #expect(tail.lines == ["new", "é"])
    try FileManager.default.removeItem(at: file)
  }
}

private func read(_ tail: inout LogTail) -> Bool { tail.read() }
