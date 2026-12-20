import Foundation
import Testing
@testable import HubKit

// Status as values (MA24): what needs a person counted as the menu bar counts it, each named by title and value with
// only the step no press does; usage worded per window and key; the machines side by side with short values.
@Suite("StatusRows") struct StatusRowsTests {
  let f = Formats(zone: TimeZone(identifier: "Europe/Berlin")!, now: Formats.date("2026-12-12T18:40:00.000Z")!)

  private func status() throws -> StatusView {
    guard case .status(let v) = try Fixtures.page("status") else { throw Fixtures.Failure.notAPage }
    return v
  }

  @Test func needsAreWarningsQuestionsAndCutOffTurnsAsTheSummaryCountsThem() throws {
    let v = try status()
    let summary = try JSONDecoder().decode(Summary.self, from: Fixtures.data("summary"))
    #expect(v.needs.count == summary.waiting)
    #expect(v.needs.map(\.kind).filter { $0 == .warning }.count == v.warnings?.act.count)
    let stranger = try #require(v.needs.first { $0.id == "pi/stranger:telegram:8123" })
    #expect(stranger.title == "Jordan on Telegram" && stranger.value == "not one of the household" && stranger.step == "Find out who it was")
    #expect(stranger.copy.hasPrefix("Jordan on Telegram: not one of the household\nFind out who it was\n"))
    // A press that does the step leaves no step line.
    #expect(v.needs.first { $0.id == "mac/slots-above" }?.step == nil)
    let cut = try #require(v.needs.first { $0.kind == .cutOff })
    #expect(cut.title == "Garden plans" && cut.value == "reply stopped halfway")
    #expect(v.forInformation.map(\.kind) == [.info])
  }

  @Test func usageWordsEachWindowAndKeyAndSaysNearlyFull() throws {
    let v = try status()
    let usage = v.usage(f)
    let claude = try #require(usage.first { $0.id == "provider:claude-code" })
    #expect(claude.windows.map(\.line) == [Lines.macWindowFiveHours(percent: "72"), Lines.macWindowWeek(percent: "41")])
    #expect(claude.windows.allSatisfy { !$0.full } && claude.spent == nil)
    #expect(usage.first { $0.id == "provider:codex" }?.windows.map(\.full) == [false, true])
    #expect(usage.first { $0.id == "provider:key-openrouter" }?.spent == Lines.macKeySpent(spent: "US$0.03", period: "7 days"))
    #expect(v.costTotals(f) == Lines.macCostTotals(spent: "US$0.03", atApi: "US$2.00"))
  }

  @Test func machinesSideBySideWithShortValuesAndNoFactNobodyRecorded() throws {
    let grid = try #require(try status().machineGrid(f))
    #expect(grid.machines == ["mac", "pi"])
    #expect(grid.rows.map(\.id) == ["state", "memory", "disk", "load", "chats", "temperature", "report"])
    let row = { (id: String) in grid.rows.first { $0.id == id }!.cells }
    #expect(row("state").map(\.text) == [Lines.statusOffline, Lines.macOnline])
    #expect(row("memory").map(\.text) == ["14.6 of 16 GB", "5.1 of 8 GB"])
    #expect(row("memory").map(\.pill) == [Lines.statusNearlyFull, nil])
    #expect(row("load").map(\.text) == ["5.8", "1.3"])
    #expect(row("temperature").map(\.text) == ["71 C", "54 C"])
    #expect(row("report").map(\.text) == ["19:36", "19:40"])
  }
}
