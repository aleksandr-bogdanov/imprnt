import Foundation
import Testing
@testable import HubKit

// A chat's conversation as one text (MA26 MA27): older pages add to what was loaded, a read again changes only the
// messages that differ, and Copy Message takes a message with its answer.
@Suite("Transcript") struct TranscriptTests {
  func history(_ name: String) throws -> ChatView.History {
    guard case .chat(let v) = try Fixtures.page(name), let h = v.history else { throw Fixtures.Failure.notAPage }
    return h
  }

  @Test func olderPagesAddToTheConversationOldestFirst() throws {
    let latest = try history("chat-open")
    var t = Transcript()
    t.read(latest.messages)
    #expect(t.next(latest: latest.older) == latest.older)
    #expect(t.messages.map(\.id) == latest.messages.reversed().map(\.id))

    let before = try history("chat-before")
    t.took(before.messages, next: before.older)
    #expect(Set(t.messages.map(\.id)) == Set(latest.messages.map(\.id) + before.messages.map(\.id)))
    #expect(t.messages.map(\.at) == t.messages.map(\.at).sorted())
    // Once a page was fetched, the next starts where that page ends, not where the latest read does.
    #expect(t.next(latest: latest.older) == before.older)
  }

  @Test func aMessageThatLeavesTheLatestPageStays() throws {
    let latest = try history("chat-open").messages
    var t = Transcript()
    t.read(latest)
    // A new message arrives: the latest page moves on by one and its oldest message falls out of it.
    t.read(Array(latest.dropLast()))
    #expect(t.messages.count == latest.count)
    #expect(t.messages.first?.id == latest.last?.id)
  }

  @Test func theLatestReadWinsForAMessageInBoth() throws {
    let latest = try history("chat-open")
    var t = Transcript()
    var stale = latest.messages[1]
    stale.answer = nil
    t.read([stale])
    t.read(latest.messages)
    #expect(t.messages.filter { $0.id == stale.id }.count == 1)
    #expect(t.messages.first { $0.id == stale.id }?.answer != nil)
  }

  @Test func aDayIsShownWhereItChanges() throws {
    var t = Transcript()
    t.read(try history("chat-open").messages)
    let shown = t.messages
    let segments = Transcript.segments(shown)
    #expect(segments.first?.day == true)
    for (i, s) in segments.enumerated().dropFirst() {
      #expect(s.day == (shown[i - 1].day != s.message.day))
    }
  }

  @Test func aReadAgainReplacesOnlyWhatChanged() {
    // A message added at the end.
    #expect(Splice.between([1, 2, 3], [1, 2, 3, 4]) == Splice(start: 3, removed: 0, inserted: 3..<4))
    // An older page added at the start.
    #expect(Splice.between([3, 4], [1, 2, 3, 4]) == Splice(start: 0, removed: 0, inserted: 0..<2))
    // One message changed, as when its answer arrives.
    #expect(Splice.between([1, 2, 3], [1, 9, 3]) == Splice(start: 1, removed: 1, inserted: 1..<2))
    // Nothing changed: nothing is touched.
    #expect(Splice.between([1, 2], [1, 2]) == nil)
    #expect(Splice.between([1, 2], []) == Splice(start: 0, removed: 2, inserted: 0..<0))
  }

  @Test func copyMessageTakesTheMessageWithItsAnswer() throws {
    let m = try #require(try history("chat-open").messages.first { $0.answer != nil && $0.files.isEmpty })
    #expect(CopyText.message(m) == m.text + "\n\n" + m.answer!.text)
  }

  /// MA30 BD73: a message's attachments decode with their kind, size and route, and a copy names them under their words.
  @Test func attachmentsDecodeAndCopyByTheirNames() throws {
    let m = try #require(try history("chat-open").messages.first { !$0.files.isEmpty })
    #expect(m.files.map(\.kind) == [.image, .voice])
    #expect(m.files[0].line == nil && m.files[1].line != nil && m.files[1].size == 46_200)
    #expect(m.files.allSatisfy { $0.path.hasSuffix("/files/" + $0.id) })
    let back = try #require(m.answer?.files)
    #expect(back.map(\.fileName) == ["week-of-meals.png", "shopping-list.pdf"])
    #expect(CopyText.message(m) == ([m.text] + m.files.map(\.fileName)).joined(separator: "\n") + "\n\n" + ([m.answer!.text] + back.map(\.fileName)).joined(separator: "\n"))
  }

  /// MA30: a fetched file is kept under its Board and id with its own name, which never leads out of its folder.
  @Test func aKeptFileStaysInItsFolder() throws {
    let m = try #require(try history("chat-open").messages.first { !$0.files.isEmpty })
    let caches = URL(fileURLWithPath: "/caches")
    let board = try #require(BoardAddress("100.64.0.1:1337"))
    #expect(AttachmentPlace.file(in: caches, board: board, m.files[0]).path == "/caches/100.64.0.1_1337/in-1/allotment.png")
    #expect(["../../etc/passwd", ".hidden", "", "a:b"].map(AttachmentPlace.name) == ["_.._etc_passwd", "hidden", "file", "a_b"])
  }

  @Test func fencedBlocksAreCutApart() {
    let fence = String(repeating: "`", count: 3)
    let blocks = MarkdownLite.blocks("Run this:\n\(fence)sh\nls -la\n\(fence)\nDone.")
    #expect(blocks.map(\.text) == ["Run this:", "ls -la", "Done."])
    #expect(blocks.map(\.code) == [false, true, false])
  }

  @Test func aClockIsTheTimeOfDayAlone() throws {
    let f = Formats(zone: TimeZone(identifier: "Europe/Berlin")!, locale: Locale(identifier: "en_GB"), now: try #require(Formats.date("2026-12-12T18:40:00Z")))
    #expect(f.clock("2026-12-09T04:40:00.000Z") == "05:40")
  }
}
