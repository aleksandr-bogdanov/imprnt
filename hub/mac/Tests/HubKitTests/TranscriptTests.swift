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
    #expect(t.next(latest: latest.older) == latest.older)
    let shown = t.messages(latest: latest.messages)
    #expect(shown.map(\.id) == latest.messages.reversed().map(\.id))

    let before = try history("chat-before")
    t.took(before.messages, next: before.older)
    let all = t.messages(latest: latest.messages)
    #expect(Set(all.map(\.id)) == Set(latest.messages.map(\.id) + before.messages.map(\.id)))
    #expect(all.map(\.at) == all.map(\.at).sorted())
    // Once a page was fetched, the next starts where that page ends, not where the latest read does.
    #expect(t.next(latest: latest.older) == before.older)
  }

  @Test func theLatestReadWinsForAMessageInBoth() throws {
    let latest = try history("chat-open")
    var t = Transcript()
    var stale = latest.messages[1]
    stale.answer = nil
    t.took([stale], next: nil)
    let shown = t.messages(latest: latest.messages)
    #expect(shown.filter { $0.id == stale.id }.count == 1)
    #expect(shown.first { $0.id == stale.id }?.answer != nil)
  }

  @Test func aDayIsShownWhereItChanges() throws {
    let shown = Transcript().messages(latest: try history("chat-open").messages)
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
    let m = try #require(try history("chat-open").messages.first { $0.answer != nil })
    #expect(CopyText.message(m) == m.text + "\n\n" + m.answer!.text)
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
