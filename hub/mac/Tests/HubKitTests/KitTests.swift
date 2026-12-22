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

  /// The Board's own rule (BD71): any case, ё as е and е as ё, and no other letters for one another.
  @Test func foundWordsMatchAsTheBoardDoes() {
    for words in ["отчёт", "ОТЧЁТ", "отчет", "ОТЧЕТ"] {
      for text in ["😀 Мой Отчёт готов", "😀 Мой ОТЧЕТ готов"] {
        let at = FoundWords.range(of: words, in: text)
        #expect(at.map { (text as NSString).substring(with: $0).count } == 5 && at?.location == 7)
      }
    }
    #expect(FoundWords.found("отчёт готов", in: "Отчет\nготов"))
    #expect(!FoundWords.found("май", in: "маи") && !FoundWords.found("50%", in: "50 percent") && !FoundWords.found(" ", in: "a b"))
  }

  @Test func durationsAndAmounts() {
    #expect(Formats.duration(240) == "4 min")
    #expect(Formats.duration(25) == Lines.macUnderMinute)
    #expect(Formats.duration(2 * 3600 + 600) == "2 h 10 min")
    #expect(Formats.duration(3 * 3600) == "3 h")
    // British English whatever this Mac's region.
    let f = Formats(zone: berlin)
    #expect(f.amount(12.86) == "$12.86")
    #expect(f.time("2025-12-12T10:00:00.000Z") == "12 Dec 2025")
    #expect(f.amount(0.001) == Lines.macUnderCent)
    #expect(f.amount(0) == "$0.00")
  }

  @Test func copyKeepsEachCellInItsCell() {
    #expect(CopyText.tsv([["Recipes", "Answering"], ["Two\tlines\nhere", ""]]) == "Recipes\tAnswering\nTwo lines here\t")
    #expect(CopyText.facts([("Machine", "pi"), ("Engine", ""), ("Cost", "$1.00")]) == "Machine: pi\nCost: $1.00")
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
    #expect(SidebarDesign.today.groups.map(\.id) == ["daily", "hub", "setup", "thisMac"])
    #expect(SidebarDesign.today.places == [.status, .chats, .activity, .machines, .accounts, .backup, .presets, .people, .hubSettings, .programs, .appSettings])
    #expect(Place(board: "/") == .status)
    #expect(Place(board: "/chats?filter=x") == .chats)
    #expect(Place(board: "/chats/7#m12") == .chats)
    #expect(Place(board: "/settings/keys") == .accounts)
    #expect(Place(board: "/workers/3") == .activity && Place(board: "/settings/machines#machine-pi") == .machines)
    #expect(Place(board: "/dashboards") == nil)
    #expect(Place(board: "/settings/household") == .hubSettings && Place(board: "/settings/chats") == .hubSettings && Place(board: "/settings/agents") == .presets)
    #expect(SidebarDesign.today.places.compactMap(\.digit) == ["1", "2", "3", "4", "5", "6", "7"])
  }

  @Test func everyStructureHasEachPageOnceAndAPlaceForEverySetting() throws {
    var groups: [(String, String)] = []
    for tab in ["settings-chats", "settings-household"] {
      guard case .settings(let v) = try Fixtures.page(tab) else { Issue.record(); return }
      groups += v.groups.flatMap { g in g.inputs.map { (g.id, $0.key ?? $0.name) } }
    }
    #expect(groups.count == SettingTrial.settings.count && groups.allSatisfy { SettingTrial.settings[$0.1] != nil })
    #expect(SettingTrial.settings.values.filter(\.lean).count == 43)
    for design in SidebarDesign.allCases {
      #expect(Set(design.places).count == design.places.count)
      #expect(Place.allCases.allSatisfy { design.places.contains(design.shown($0)) })
      for (group, key) in groups {
        let page = design.page(group: group, key: key)
        #expect(design.places.contains(page) && design.holdsSettings(page))
        #expect(groups.contains { $0.0 == design.section(group: group, key: key) })
      }
    }
  }
}
