import Foundation
import Testing
@testable import HubKit

// The pieces every page shares: times and amounts worded in the household's zone (MA11), Copy's text (MA27), the sort
// that keeps empty values last (MA29), and the window's pages (MA09).
@Suite("Kit") struct KitTests {
  let berlin = TimeZone(identifier: "Europe/Berlin")!
  let gb = Locale(identifier: "en_GB")

  @Test func timesAreAsShortAsTheyCanBeToldApart() throws {
    let now = try #require(Formats.date("2026-12-12T18:40:00.000Z"))
    let f = Formats(zone: berlin, locale: gb, now: now)
    #expect(f.time("2026-12-12T18:38:00.000Z") == "19:38")
    // The locale joins day and time in its own words, as the Board does: "10 Dec at 19:40" in British English.
    #expect(f.time("2026-12-10T18:40:00Z") == "10 Dec at 19:40")
    #expect(f.time("2025-12-12T10:00:00.000Z") == "12 Dec 2025")
    #expect(f.full("2026-12-12T18:38:00.000Z").contains("2026"))
    // Today is the household's today: 23:30 in Berlin is already the next day there.
    let late = Formats(zone: berlin, locale: gb, now: try #require(Formats.date("2026-12-12T23:30:00Z")))
    #expect(late.time("2026-12-13T00:10:00Z") == "01:10")
    #expect(f.time("not a time") == "not a time")
  }

  @Test func listsShowDatesAsMailDoes() throws {
    let f = Formats(zone: berlin, locale: gb, now: try #require(Formats.date("2026-12-12T18:40:00.000Z")))
    #expect(f.listed("2026-12-12T18:38:00.000Z") == "19:38")
    #expect(f.listed("2026-12-10T18:40:00Z") == "10 Dec")
    #expect(f.listed("2025-12-12T10:00:00.000Z") == "12/12/2025")
    #expect(f.day("2026-12-12") == "Sat 12 Dec")
    #expect(f.day("2025-12-12") == "Fri, 12 Dec 2025")
  }

  @Test func durationsAndAmounts() {
    #expect(Formats.duration(240) == "4 min")
    #expect(Formats.duration(25) == Lines.macUnderMinute)
    #expect(Formats.duration(2 * 3600 + 600) == "2 h 10 min")
    #expect(Formats.duration(3 * 3600) == "3 h")
    // British English whatever this Mac's region.
    let f = Formats(zone: berlin)
    #expect(f.amount(12.86) == "US$12.86")
    #expect(f.time("2025-12-12T10:00:00.000Z") == "12 Dec 2025")
    #expect(f.amount(0.001) == Lines.macUnderCent)
    #expect(f.amount(0) == "US$0.00")
  }

  @Test func copyKeepsEachCellInItsCell() {
    #expect(CopyText.tsv([["Recipes", "Answering"], ["Two\tlines\nhere", ""]]) == "Recipes\tAnswering\nTwo lines here\t")
    #expect(CopyText.facts([("Machine", "pi"), ("Engine", ""), ("Cost", "US$1.00")]) == "Machine: pi\nCost: US$1.00")
  }

  struct Row: Equatable { var name: String; var last: String? }

  @Test func emptyValuesSortLastBothWays() {
    let rows = [Row(name: "a", last: "2026-12-01"), Row(name: "b", last: nil), Row(name: "c", last: "2026-12-12")]
    let newest = rows.sorted(using: KeyPathComparator(\Row.last, comparator: EmptyLast<String>(), order: .reverse))
    #expect(newest.map(\.name) == ["c", "a", "b"])
    let oldest = rows.sorted(using: KeyPathComparator(\Row.last, comparator: EmptyLast<String>(), order: .forward))
    #expect(oldest.map(\.name) == ["a", "c", "b"])
  }

  @Test func pagesComeInTheirGroupsAndBoardPathsFindTheirPage() {
    #expect(Place.allCases.map(\.group) == [.daily, .daily, .daily, .hub, .hub, .hub, .setup, .setup, .setup, .thisMac, .thisMac])
    #expect(Place(board: "/") == .status)
    #expect(Place(board: "/chats?filter=x") == .chats)
    #expect(Place(board: "/chats/7#m12") == .chats)
    #expect(Place(board: "/settings/keys") == .accounts)
    #expect(Place(board: "/workers/3") == .activity && Place(board: "/settings/machines#machine-pi") == .machines)
    #expect(Place(board: "/dashboards") == nil)
    #expect(Place(board: "/settings/household") == .hubSettings && Place(board: "/settings/advanced") == .hubSettings && Place(board: "/settings/agents") == .presets)
    #expect(Place.allCases.compactMap(\.digit) == ["1", "2", "3", "4", "5", "6", "7"])
  }

  @Test func chatsListGivesWayBeforeTheConversation() {
    // Room to spare: the list as wanted, the conversation the rest.
    #expect(ChatsSplit.list(room: 940, wanted: 400) == 400)
    // The usual window with the inspector open: the list gives way so the conversation keeps about 60 characters.
    #expect(ChatsSplit.list(room: 640, wanted: 400) == 640 - ChatsSplit.comfortable)
    // Narrower still: the list stops at its least and the conversation wraps narrower.
    #expect(ChatsSplit.list(room: 500, wanted: 400) == ChatsSplit.leastList)
    #expect(ChatsSplit.list(room: 120, wanted: 400) == 120)
    // A width wanted past either end is held to it.
    #expect(ChatsSplit.list(room: 2000, wanted: 9000) == ChatsSplit.mostList)
    #expect(ChatsSplit.dragged(from: 300, by: -400) == ChatsSplit.leastList)
    #expect(ChatsSplit.dragged(from: 300, by: 60) == 360)
    // The columns fill the list; narrower, the name gives way, then a state's words, then the Last message header.
    let edges = ChatsSplit.tableEdges
    #expect(ChatsSplit.columns(list: 400 + edges, state: 110, last: 100, times: 50) == (190, 110, 100))
    #expect(ChatsSplit.columns(list: 280 + edges, state: 110, last: 100, times: 50) == (110, 70, 100))
    #expect(ChatsSplit.columns(list: 180 + edges, state: 110, last: 100, times: 50) == (110, 18, 52))
    #expect(ChatsSplit.columns(list: 100 + edges, state: 110, last: 100, times: 50) == (60, 18, 50))
  }
}
