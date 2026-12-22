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
    #expect(stranger.title == "Jordan on Telegram" && stranger.value == "not in household" && stranger.step == "Check who sent the message")
    #expect(stranger.copy.hasPrefix("Jordan on Telegram: not in household\nCheck who sent the message\n"))
    // A press that does the step leaves no step line.
    #expect(v.needs.first { $0.id == "mac/slots-above" }?.step == nil)
    let cut = try #require(v.needs.first { $0.kind == .cutOff })
    #expect(cut.title == "Garden plans" && cut.value == "reply stopped partway through")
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
    // A person's own login is a row of its own, named as theirs, and a window not read yet says so.
    let own = try #require(usage.first { $0.id == "provider:codex/2" })
    #expect(own.who == Lines.statusQuotaWho(person: "Robin") && own.windows.map(\.line) == [Lines.macWindowNotRead] && own.windows[0].used == nil)
  }

  @Test func aPlanWhoseWindowsNoBoardReadSaysSo() throws {
    var v = try status()
    var items = try #require(v.providers?.items)
    let i = try #require(items.firstIndex { $0.id == "provider:claude-code" })
    items[i].usage?.windows = []
    v.providers?.items = items
    #expect(v.usage(f).first { $0.id == "provider:claude-code" }?.windows.map(\.line) == [Lines.macWindowNotRead])
  }

  @Test func machinesSideBySideWithShortValuesAndNoFactNobodyRecorded() throws {
    let grid = try #require(try status().machineGrid(f))
    #expect(grid.machines == ["mac", "pi"])
    #expect(grid.rows.map(\.id) == ["state", "memory", "disk", "load", "chats", "temperature", "report"])
    let row = { (id: String) in grid.rows.first { $0.id == id }!.cells }
    #expect(row("state").map(\.text) == [Lines.statusOffline, Lines.macOnline])
    #expect(row("memory").map(\.text) == ["14.6 GB of 16 GB", "5.1 GB of 8 GB"])
    #expect(row("memory").map(\.pill) == [Lines.statusNearlyFull, nil])
    #expect(row("load").map(\.text) == ["5.8", "1.3"])
    #expect(row("temperature").map(\.text) == ["71 C", "54 C"])
    #expect(row("report").map(\.text) == ["19:36", "19:40"])
  }

  // Activity (MA24): answers, workers and councils running now; finished ones and Status's history earlier, newest first.
  @Test func activityRunningThenEarlierNewestFirst() throws {
    guard case .chats(let chats) = try Fixtures.page("chats"), case .workers(let workers) = try Fixtures.page("workers") else { throw Fixtures.Failure.notAPage }
    let v = try status()
    let a = Activity(chats: chats, workers: workers, history: v.history?.rows ?? [])
    let answering: [ChatRow] = chats.rows.filter { $0.status?.kind == .answering }
    let answers: [ActivityRow] = a.running.filter { $0.kind == .answer }
    #expect(!answers.isEmpty)
    #expect(answers.count == answering.count)
    #expect(a.running.filter { $0.kind != .answer }.count == workers.running.count)
    #expect(a.running.allSatisfy { $0.running && $0.stop != nil })
    #expect(a.earlier.count == workers.finished.count + (v.history?.rows.count ?? 0))
    let times = a.earlier.compactMap(\.at)
    #expect(times == times.sorted(by: >))
    // A worker at work says no state; a failed one says it, marked; a waiting one says it.
    let working = try #require(a.running.first { $0.id == "worker:1" })
    #expect(working.state == nil && working.took(now: f.now).map(Formats.duration) == "12 min")
    let failed = try #require(a.earlier.first { $0.id == "worker:4" })
    #expect(failed.state == "Failed" && failed.bad && !failed.running)
    #expect(failed.took(now: f.now).map(Formats.duration) == "2 min")
    #expect(a.running.first { $0.id == "worker:2" }?.state == Lines.macWaiting)
    // A history line about a warning names what happened to it as its kind, and the warning by title and state.
    let raised = try #require(a.earlier.first { $0.id.hasPrefix("history:") && $0.what.hasPrefix("Recipes harvest") })
    #expect(raised.kind == .warning && raised.what == "Recipes harvest: Vault Check could not finish")
    #expect(a.earlier.contains { $0.kind == .seen } && a.earlier.contains { $0.kind == .cleared })
    #expect(ActivityRow.Show.agents.keeps(.council) && !ActivityRow.Show.agents.keeps(.warning) && ActivityRow.Show.events.keeps(.cleared))
  }

  // Machines (MA24): each machine's health by its id, as the same short values Status's grid shows.
  @Test func machineHealthByIdAsShortValues() throws {
    let health = try status().health(f)
    let mac = try #require(health["machine:mac"])
    #expect(mac.state.text == Lines.statusOffline)
    let memory = try #require(mac["memory"])
    #expect(memory.text == "14.6 GB of 16 GB")
    #expect(memory.shown == "14.6 GB of 16 GB nearly full")
    #expect(mac["temperature"]?.text == "71 C")
    #expect(mac["runner"] == nil)
    #expect(mac.facts.map(\.id) == ["memory", "disk", "load", "chats", "temperature", "report"])
    #expect(health["machine:pi"]?.state.text == Lines.macOnline)
  }
}
