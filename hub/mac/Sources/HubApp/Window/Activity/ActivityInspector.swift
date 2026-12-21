import HubKit
import SwiftUI

// The selected row of Activity (MA24): a worker's Overview, its Commands with their input, and its Report as one
// selectable text, redacted as the Board redacts it (X27); an answer's, a council's or an event's facts.

struct ActivityInspector: View {
  static let tabs = [
    InspectorTab(id: "overview", title: Lines.macOverview),
    InspectorTab(id: "commands", title: Lines.macCommands),
    InspectorTab(id: "report", title: Lines.macReport),
  ]

  @Environment(AppModel.self) private var app
  let row: ActivityRow
  let tab: String
  let stop: () -> Void

  var body: some View {
    if let worker = row.work?.worker {
      let model = app.page("/workers/\(worker)")
      let view: WorkerView? = if case .worker(let v)? = model.view { v } else { nil }
      Group {
        switch tab {
        case "commands": WorkerCommands(commands: view?.commands ?? [])
        case "report": WorkerReport(view: view)
        default: overview(view?.facts)
        }
      }
      .readsAgain(model)
    } else {
      overview(nil)
    }
  }

  /// The facts as values: a worker's from its page, once read; any other row's from the row itself.
  private func overview(_ facts: [Fact]?) -> some View {
    Form {
      FactsSection(facts: facts.map(worded) ?? rowFacts)
      if let action = row.stop {
        Section {
          Button(action: stop) { Text(verbatim: action.label) }
        }
      }
    }
    .formStyle(.grouped)
  }

  private var took: String? { row.took(now: app.formats.now).map(Formats.duration) }

  private var rowFacts: [LabeledFact] {
    var facts = [LabeledFact(label: Lines.macColKind, value: row.kind.word), LabeledFact(label: Lines.macColWhat, value: row.what, help: row.help)]
    // A council says its stage here, as its page does, even the normal one.
    if let state = row.work?.stateLine ?? row.state { facts.append(LabeledFact(label: Lines.macState, value: state)) }
    if !row.chat.isEmpty { facts.append(LabeledFact(label: Lines.chatsColChat, value: row.chat)) }
    if !row.machine.isEmpty { facts.append(LabeledFact(label: Lines.macMachine, value: row.machine)) }
    if let at = row.at { facts.append(LabeledFact(label: row.kind.agent ? Lines.macStarted : Lines.macColTime, value: app.formats.full(at))) }
    if let took { facts.append(LabeledFact(label: Lines.macTook, value: took)) }
    if let cost = row.cost { facts.append(LabeledFact(label: Lines.macColCost, value: app.formats.amount(cost))) }
    return facts
  }

  /// A worker's facts in its page's order, its times and cost formatted here, with how long it took after its times.
  private func worded(_ facts: [Fact]) -> [LabeledFact] {
    var out: [LabeledFact] = facts.map { f in
      if let at = f.at { return LabeledFact(label: f.label, value: app.formats.full(at)) }
      if f.id == "cost" { return LabeledFact(label: f.label, value: f.amount.map { app.formats.amount($0) } ?? f.value) }
      return LabeledFact(label: f.label, value: f.value)
    }
    if let took { out.append(LabeledFact(label: Lines.macTook, value: took)) }
    if let state = row.state { out.insert(LabeledFact(label: Lines.macState, value: state), at: 0) }
    return out
  }
}

/// Each command the worker ran, with its input as a selectable caption; Command-C copies the selected ones.
private struct WorkerCommands: View {
  let commands: [WorkerView.Command]
  @State private var selection: Set<Int> = []

  private struct Line: Identifiable, Sendable {
    let id: Int
    let name: String
    let input: String
  }

  var body: some View {
    let lines = commands.enumerated().map { Line(id: $0.offset, name: $0.element.name, input: $0.element.input ?? "") }
    Table(lines, selection: $selection) {
      TableColumn(Lines.macColCommand) { Text(verbatim: $0.name).font(.body.monospaced()) }
        .width(min: 70, ideal: 90, max: 140)
      TableColumn(Lines.macColInput) { line in
        Text(verbatim: line.input).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2).help(line.input)
      }
    }
    .collectionTable(selection: selection, copy: { ids in lines.filter { ids.contains($0.id) }.map { [$0.name, $0.input] } },
                     empty: lines.isEmpty ? .none(Lines.macNoCommands, symbol: "terminal") : nil) { _ in }
  }
}

/// The worker's result, or why it has none, then what its engine reported, as one text to select and copy.
private struct WorkerReport: View {
  let view: WorkerView?

  var body: some View {
    let text = ([view?.result, view?.why].compactMap { $0 } + (view?.reported ?? [])).filter { !$0.isEmpty }.joined(separator: "\n\n")
    if text.isEmpty {
      ContentUnavailableView { Label(Lines.macNoReport, systemImage: "doc.text") }
    } else {
      ReadOnlyText(text: text)
    }
  }
}
