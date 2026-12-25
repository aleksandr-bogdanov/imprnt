import HubKit
import SwiftUI

// Status, drawn natively (MA24): what needs a person, what is only for information, each plan's and key's use, a
// section per plugin with something to say and per machine; what happened is Activity's. Each is a value under a name, shown once; colour and a warning
// sign only for a real risk. The rows' values and words come from HubKit's StatusRows.

struct StatusPage: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: StatusView
  @SceneStorage("status.info") private var infoOpen = false

  var body: some View {
    ScrollViewReader { proxy in
      Form {
        needsSection
        infoSection
        usageSection
        pluginSections
        machinesSection
      }
      .formStyle(.grouped)
      .navigationSubtitle(subtitle)
      .toolbar {
        ToolbarItem(placement: .primaryAction) { CheckAgainButton(model: model, view: view) }
      }
      // Show in Hub Control from the menu brings what needs a person into view, once Status has drawn it (MA08 P9).
      .task(id: app.focus) {
        guard let focus = app.focus else { return }
        try? await Task.sleep(for: .milliseconds(250))
        withAnimation { proxy.scrollTo("needs", anchor: .top) }
        withAnimation { proxy.scrollTo(focus, anchor: .center) }
        app.focus = nil
      }
    }
  }

  /// When the Hub was checked, or that a check runs or did not finish (decision 2).
  private var subtitle: String {
    if view.running { return Lines.macChecking }
    if view.failed != nil { return Lines.macCheckFailed }
    return view.checked.map { Lines.macCheckedAt(time: app.formats.time($0.at)) } ?? ""
  }

  @ViewBuilder private var needsSection: some View {
    // An answer with no warnings yet, as a check's first answer, says nothing rather than that nothing needs you.
    if let warnings = view.warnings {
      let needs = view.needs
      Section {
        if let unread = warnings.unread { QuietLine(text: unread) }
        if !needs.isEmpty {
          NeedRows(rows: needs, model: model)
        } else if warnings.unread == nil {
          Text(verbatim: Lines.macFine).foregroundStyle(.secondary)
        }
      } header: {
        Heading(title: Lines.macNeedsYouHeading, count: needs.count)
      }
      .id("needs")
    }
  }

  @ViewBuilder private var infoSection: some View {
    let info = view.forInformation
    if !info.isEmpty {
      Section {
        Fold(isExpanded: $infoOpen) {
          NeedRows(rows: info, model: model)
        } label: {
          Heading(title: Lines.macInfoHeading, count: info.count)
        }
      }
    }
  }

  @ViewBuilder private var usageSection: some View {
    if let providers = view.providers {
      let usage = view.usage(app.formats)
      Section {
        if usage.isEmpty { QuietLine(text: providers.empty ?? providers.unread) } else { UsageRows(rows: usage) }
      } header: {
        HStack {
          Text(verbatim: Lines.macUsageHeading)
          Spacer()
          if let totals = view.costTotals(app.formats) {
            Text(verbatim: totals).monospacedDigit().textSelection(.enabled).help(view.costs?.period ?? "")
          }
        }
      }
    }
  }

  /// A section per machine, a row per fact; with none read, the Board's line under Machines.
  @ViewBuilder private var machinesSection: some View {
    if let machines = view.machines {
      if let grid = view.machineGrid(app.formats) {
        ForEach(Array(grid.machines.enumerated()), id: \.element) { i, _ in
          MachineSection(grid: grid, index: i)
        }
        // Under the machines in a section of its own: as the last machine's footer, that machine's last row was drawn as one.
        if view.foot != nil { Section {} footer: { foot } }
      } else {
        Section {
          QuietLine(text: machines.empty ?? machines.unread)
        } header: {
          Text(verbatim: Lines.machinesHeading)
        } footer: {
          foot
        }
      }
    }
  }

  /// What each plugin has to say, in its own lines under its name.
  private var pluginSections: some View {
    ForEach(view.plugins.filter { !$0.items.isEmpty }) { plugin in
      Section {
        ForEach(plugin.items) { item in
          ForEach(item.lines, id: \.self) { Text(verbatim: $0).textSelection(.enabled) }
            .contextMenu { CopyButton(text: item.lines.joined(separator: "\n")) }
        }
      } header: {
        Text(verbatim: plugin.name)
      }
    }
  }

  /// How often a step had no button yet, as the Board's foot says it: a measure of the Hub, not something to do.
  @ViewBuilder private var foot: some View {
    if let foot = view.foot { Text(verbatim: foot).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled) }
  }
}

/// Check again, in the toolbar with its words, since two circular arrows alone look alike: a spinner beside it while a
/// check runs, its line in the press bar (P4). Shift-Command-R is the Hub menu's.
private struct CheckAgainButton: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: StatusView

  var body: some View {
    if let check = view.controls.compactMap(\.action).first(where: { $0.path == "/check" }) {
      let busy = view.running || model.pressing.contains("status/" + check.id)
      Button {
        Task { await model.pressToBar(check, source: "status/" + check.id) }
      } label: {
        Label(check.label, systemImage: "arrow.clockwise")
      }
      .labelStyle(.titleAndIcon)
      .disabled(busy || check.disabled || !app.confirmed || app.pressing(check))
      .busy(busy)
    }
  }
}

/// Things on Status, a form row each: the thing with its symbol and, under it, the step to take; on the right its
/// value and its presses, the line a press gets back under the row. A value too long for its row is cut, whole in the
/// tooltip; each row's menu has its presses and Copy.
private struct NeedRows: View {
  @Environment(AppModel.self) private var app
  let rows: [NeedRow]
  let model: PageModel
  /// The row whose findings are open, so a person reads what a fix would touch before pressing it.
  @State private var opened: String?

  var body: some View {
    ForEach(rows) { row in
      VStack(alignment: .leading, spacing: 4) {
        LabeledContent {
          HStack(spacing: 8) {
            value(row)
            ControlsRow(controls: row.controls, owner: row.id, model: model, saidBeside: false)
          }
        } label: {
          Label { Text(verbatim: row.title).lineLimit(1) } icon: { Image(systemName: symbol(row.kind)) }
            .id(row.id)
          if let step = row.step { Text(verbatim: step) }
        }
        ForEach(row.controls) { c in SaidLine(model: model, source: row.id + "/" + c.id) }
      }
      .help(([row.copy] + [row.raisedAt.map { app.formats.full($0) }].compactMap { $0 }).joined(separator: "\n"))
      .contextMenu { RowMenu(controls: row.controls, owner: row.id, model: model, copy: row.copy) }
    }
  }

  /// The value, or where a warning found things, the value as a link to them in a popover.
  @ViewBuilder private func value(_ row: NeedRow) -> some View {
    if let value = row.value {
      if row.findings.isEmpty {
        Text(verbatim: value).lineLimit(1).textSelection(.enabled)
      } else {
        Button { opened = row.id } label: { Text(verbatim: value) }
          .buttonStyle(.link)
          .popover(isPresented: Binding(get: { opened == row.id }, set: { if !$0 { opened = nil } }), arrowEdge: .bottom) {
            Findings(title: row.title, value: value, lines: row.findings)
          }
      }
    }
  }

  private func symbol(_ kind: NeedRow.Kind) -> String {
    switch kind {
    case .warning: "exclamationmark.triangle"
    case .ask: "questionmark.bubble"
    case .cutOff: "text.badge.xmark"
    case .info: "info.circle"
    }
  }
}

/// Each plan with a gauge per window and when it resets, each key with its spend, a form row each. A name opens it on
/// Accounts.
private struct UsageRows: View {
  @Environment(AppModel.self) private var app
  let rows: [UsageRow]

  var body: some View {
    ForEach(rows) { row in
      LabeledContent {
        if let spent = row.spent {
          Text(verbatim: spent).monospacedDigit()
        } else {
          HStack(alignment: .top, spacing: 20) {
            ForEach(Array(row.windows.enumerated()), id: \.offset) { _, w in window(w) }
          }
        }
      } label: {
        Button { app.account = row.id; app.go(.accounts) } label: { Text(verbatim: row.name) }
          .buttonStyle(.link)
        if let who = row.who { Text(verbatim: who) }
      }
      .textSelection(.enabled)
      .contextMenu { CopyButton(text: CopyText.tsv([[row.name] + (row.who.map { [$0] } ?? []) + (row.spent.map { [$0] } ?? row.windows.map(\.line))])) }
    }
  }

  private func window(_ w: UsageRow.Window) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(verbatim: w.line).monospacedDigit()
      if let used = w.used {
        ProgressView(value: used, total: 100)
          .tint(w.full ? .orange : nil)
      }
      if w.full { StateMark(state: .bad, line: Lines.statusNearlyFull).font(.caption) }
      if let at = w.resetsAt {
        Text(verbatim: Lines.macResets(time: app.formats.time(at))).font(.caption).foregroundStyle(.secondary)
          .help(app.formats.full(at))
      }
    }
  }
}

/// One machine: its name, which opens it on Machines, and a row per fact; a real risk with its warning sign and words.
/// Copy gives the machine's facts as "Label: value" lines.
private struct MachineSection: View {
  @Environment(AppModel.self) private var app
  let grid: MachineGrid
  let index: Int

  var body: some View {
    let name = grid.machines[index]
    // A fact this machine did not record, which another did, leaves its row out.
    let rows = grid.rows.filter { !$0.cells[index].text.isEmpty || $0.cells[index].pill != nil }
    let facts = rows.map { (label: $0.label, value: $0.cells[index].shown) }
    Section {
      ForEach(rows) { row in
        MachineFact(label: row.label, cell: row.cells[index], copy: CopyText.facts(facts))
      }
    } header: {
      Button { app.machine = name; app.go(.machines) } label: { Text(verbatim: name) }
        .buttonStyle(.link)
    }
  }
}

/// A machine's fact: its value with a meter where it has one, a real risk with its warning sign and words.
private struct MachineFact: View {
  let label: String
  let cell: MachineGrid.Cell
  let copy: String

  var body: some View {
    LabeledContent {
      HStack(spacing: 8) {
        if let meter = cell.meter {
          ProgressView(value: min(max(meter, 0), 100), total: 100).frame(width: 100)
        }
        if !cell.text.isEmpty {
          Text(verbatim: cell.text).monospacedDigit().foregroundStyle(cell.missing ? .secondary : .primary).textSelection(.enabled)
        }
        if let pill = cell.pill { StateMark(state: .bad, line: pill) }
      }
    } label: {
      Text(verbatim: label)
    }
    .help(cell.hint ?? "")
    .contextMenu { CopyButton(text: copy) }
  }
}

/// A warning's findings in a popover: every line, selectable as one text, with Copy for the whole list.
private struct Findings: View {
  let title: String
  let value: String
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(verbatim: title).font(.headline)
        Text(verbatim: value).foregroundStyle(.secondary)
        Spacer()
        CopyButton(text: lines.joined(separator: "\n"))
      }
      ScrollView {
        Text(verbatim: lines.joined(separator: "\n"))
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding()
    .frame(width: 560, height: min(480, CGFloat(lines.count) * 22 + 70))
  }
}
