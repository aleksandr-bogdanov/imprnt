import HubKit
import SwiftUI

// Status, drawn natively (MA24): what needs a person, what is only for information, each plan's and key's use, the
// machines side by side, and the history until Activity holds it. Each is a value under a name, shown once; colour and
// a warning sign only for a real risk. The rows' values and words come from HubKit's StatusRows.

struct StatusPage: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: StatusView
  @SceneStorage("status.info") private var infoOpen = false

  var body: some View {
    if model.path.contains("history=") {
      // An older part of the history, opened from Older: only the history.
      VStack(spacing: 0) {
        HistoryTable(rows: view.history?.rows ?? [])
        if let older = view.history?.older { OlderLink(older: older).padding(8) }
      }
    } else {
      page
    }
  }

  private var page: some View {
    ScrollViewReader { proxy in
      Form {
        needsSection
        infoSection
        usageSection
        machinesSection
        historySection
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
          NeedsGrid(rows: needs, model: model)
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
    let gaps = view.gaps ?? 0
    if !info.isEmpty || gaps > 0 {
      Section {
        DisclosureGroup(isExpanded: $infoOpen) {
          NeedsGrid(rows: info, model: model, gaps: gaps)
            .padding(.top, 6)
        } label: {
          Heading(title: Lines.macInfoHeading, count: info.count + (gaps > 0 ? 1 : 0))
        }
      }
    }
  }

  @ViewBuilder private var usageSection: some View {
    if let providers = view.providers {
      let usage = view.usage(app.formats)
      Section {
        if usage.isEmpty { QuietLine(text: providers.empty ?? providers.unread) } else { UsageGrid(rows: usage) }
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

  @ViewBuilder private var machinesSection: some View {
    if let machines = view.machines {
      Section {
        if let grid = view.machineGrid(app.formats) { MachinesGrid(grid: grid) } else { QuietLine(text: machines.empty ?? machines.unread) }
      } header: {
        Text(verbatim: Lines.machinesHeading)
      }
    }
  }

  @ViewBuilder private var historySection: some View {
    if let history = view.history {
      Section {
        if history.rows.isEmpty {
          QuietLine(text: history.empty ?? history.unread)
        } else {
          // A table in a page that scrolls has no height of its own: about eight rows show, the rest scroll inside it.
          HistoryTable(rows: history.rows).frame(height: CGFloat(min(history.rows.count, 8)) * 24 + 32)
        }
        if let older = history.older { OlderLink(older: older) }
      } header: {
        Text(verbatim: Lines.historyHeading)
      }
    }
  }
}

/// Check again, in the toolbar with its words, since two circular arrows alone look alike: a spinner in place of its
/// icon while a check runs, its line in the press bar (P4). Shift-Command-R is the Hub menu's.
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
        Label {
          Text(verbatim: check.label)
        } icon: {
          if busy { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.clockwise") }
        }
      }
      .labelStyle(.titleAndIcon)
      .disabled(busy || check.disabled || !app.confirmed || app.pressing(check))
    }
  }
}

/// A risk in words beside its value, in the system's orange with its warning sign (MA13).
private struct Pill: View {
  let text: String

  var body: some View {
    Label { Text(verbatim: text) } icon: { Image(systemName: "exclamationmark.triangle.fill") }
      .foregroundStyle(.orange)
      .labelStyle(.titleAndIcon)
  }
}

/// Things on Status in aligned columns: symbol, title, value with the step under it, and the presses with their lines.
/// A title or value too long for its column is cut, whole in the tooltip; each row's menu has its presses and Copy.
private struct NeedsGrid: View {
  @Environment(AppModel.self) private var app
  let rows: [NeedRow]
  let model: PageModel
  /// The count of steps the Board could not do for a person, a row of its own when above 0.
  var gaps = 0

  var body: some View {
    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
      ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
        if i > 0 { Divider() }
        GridRow {
          cell(row) { Image(systemName: symbol(row.kind)).foregroundStyle(.secondary) }
          cell(row) { Text(verbatim: row.title).fontWeight(.medium).lineLimit(1) }
            .id(row.id)
          cell(row) {
            VStack(alignment: .leading, spacing: 2) {
              if let value = row.value { Text(verbatim: value).foregroundStyle(.secondary).lineLimit(1) }
              if let step = row.step { Text(verbatim: step).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          cell(row) { ControlsRow(controls: row.controls, owner: row.id, model: model).controlSize(.small).environment(\.pressesBordered, true) }
            .gridColumnAlignment(.trailing)
        }
      }
      if gaps > 0 {
        if !rows.isEmpty { Divider() }
        GridRow {
          Image(systemName: "info.circle").foregroundStyle(.secondary)
          Text(verbatim: Lines.macGapsRow).fontWeight(.medium)
          Text(verbatim: String(gaps)).monospacedDigit().foregroundStyle(.secondary)
        }
        .contextMenu { CopyButton(text: CopyText.facts([(Lines.macGapsRow, String(gaps))])) }
      }
    }
    .textSelection(.enabled)
  }

  /// One cell of a row, with the row's tooltip and menu, so the whole row answers a right-click.
  private func cell(_ row: NeedRow, @ViewBuilder _ content: () -> some View) -> some View {
    content()
      .help(([row.copy] + [row.raisedAt.map { app.formats.full($0) }].compactMap { $0 }).joined(separator: "\n"))
      .contextMenu { RowMenu(controls: row.controls, owner: row.id, model: model, copy: row.copy) }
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

/// Each plan with a gauge per window and when it resets, each key with its spend. A name opens it on Accounts.
private struct UsageGrid: View {
  @Environment(AppModel.self) private var app
  let rows: [UsageRow]

  var body: some View {
    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 28, verticalSpacing: 8) {
      ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
        if i > 0 { Divider() }
        GridRow {
          Button { app.go(.accounts) } label: { Text(verbatim: row.name) }
            .buttonStyle(.link)
          if let spent = row.spent {
            Text(verbatim: spent).monospacedDigit().gridCellColumns(2)
          } else {
            ForEach(Array(row.windows.enumerated()), id: \.offset) { _, w in window(w) }
          }
        }
        .contextMenu { CopyButton(text: CopyText.tsv([[row.name] + (row.spent.map { [$0] } ?? row.windows.map(\.line))])) }
      }
    }
    .textSelection(.enabled)
  }

  private func window(_ w: UsageRow.Window) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 8) {
        Text(verbatim: w.line).monospacedDigit()
        if w.full { Pill(text: Lines.statusNearlyFull) }
      }
      ProgressView(value: w.used, total: 100)
        .tint(w.full ? .orange : nil)
        .frame(width: 160)
      if let at = w.resetsAt {
        Text(verbatim: Lines.macResets(time: app.formats.time(at))).font(.caption).foregroundStyle(.secondary)
          .help(app.formats.full(at))
      }
    }
    .frame(minWidth: 200, alignment: .leading)
  }
}

/// The machines side by side, one row per fact; a machine's name opens it on Machines. Copy gives the grid as cells.
private struct MachinesGrid: View {
  @Environment(AppModel.self) private var app
  let grid: MachineGrid

  var body: some View {
    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 28, verticalSpacing: 8) {
      GridRow {
        Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
        ForEach(grid.machines, id: \.self) { name in
          Button { app.go(.machines) } label: { Text(verbatim: name).fontWeight(.semibold) }
            .buttonStyle(.link)
        }
      }
      ForEach(grid.rows) { row in
        GridRow {
          Text(verbatim: row.label).foregroundStyle(.secondary)
          ForEach(Array(row.cells.enumerated()), id: \.offset) { _, c in cell(c) }
        }
      }
    }
    .textSelection(.enabled)
    .contextMenu {
      CopyButton(text: CopyText.tsv([[""] + grid.machines] + grid.rows.map { r in [r.label] + r.cells.map { [$0.text, $0.pill].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ") } }))
    }
  }

  private func cell(_ c: MachineGrid.Cell) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 8) {
        if !c.text.isEmpty { Text(verbatim: c.text).monospacedDigit().foregroundStyle(c.missing ? .secondary : .primary) }
        if let pill = c.pill { Pill(text: pill) }
      }
      if let meter = c.meter {
        ProgressView(value: min(max(meter, 0), 100), total: 100)
          .tint(meter >= 90 ? .orange : nil)
          .frame(width: 120)
      }
    }
    .frame(minWidth: 160, alignment: .leading)
    .help(c.hint ?? "")
  }
}

extension HistoryRow {
  /// What happened, as the column shows it: the Board's word without the colon that leads its line.
  var event: String { (kind ?? "").trimmingCharacters(in: CharacterSet(charactersIn: ": ")) }
}

/// Status's history as a table, until Activity holds it: when, what happened, and to what, sorted by any column,
/// newest first by default, and copied as rows.
private struct HistoryTable: View {
  @Environment(AppModel.self) private var app
  let rows: [HistoryRow]
  @State private var selection: Set<HistoryRow.ID> = []
  private var kept = KeptTable<HistoryRow>("status.history", sorts: [
    ("time", KeyPathComparator(\HistoryRow.at, order: .reverse)),
    ("event", KeyPathComparator(\HistoryRow.event)),
    ("what", KeyPathComparator(\HistoryRow.words)),
  ])

  init(rows: [HistoryRow]) { self.rows = rows }

  var body: some View {
    Table(of: HistoryRow.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
      TableColumn(Lines.macColTime, value: \.at) { r in
        Text(verbatim: app.formats.time(r.at)).monospacedDigit().help(app.formats.full(r.at))
      }
      .width(min: 80, ideal: 120, max: 180)
      .customizationID("time")
      TableColumn(Lines.macColEvent, value: \.event) { r in Text(verbatim: r.event) }
        .width(min: 60, ideal: 90, max: 140)
        .customizationID("event")
      TableColumn(Lines.macColWhat, value: \.words) { r in
        Text(markdown: words(r)).lineLimit(1).help(words(r))
      }
      .customizationID("what")
    } rows: {
      ForEach(rows.sorted(using: kept.order)) { TableRow($0) }
    }
    .collectionTable(selection: selection, copy: { ids in
      rows.filter { ids.contains($0.id) }.map { [app.formats.time($0.at), $0.event, words($0)] }
    }) { _ in EmptyView() }
  }

  private func words(_ r: HistoryRow) -> String { [r.words, r.times].compactMap { $0 }.joined(separator: " ") }
}

/// The history before the rows shown, as its own page.
private struct OlderLink: View {
  let older: String

  var body: some View {
    NavigationLink(value: "/?history=" + older) { Text(verbatim: Lines.macOlder) }
      .buttonStyle(.link)
  }
}

/// An item of a list: a question, a cut-off turn, a provider, a cost.
struct ItemRow: View {
  let model: PageModel
  let item: Item
  let symbol: String?
  @State private var foldedOpen = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      if let symbol { Image(systemName: symbol).foregroundStyle(.secondary) }
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline) {
          Text(markdown: item.title).font(.body.weight(.medium))
          Spacer(minLength: 8)
          if item.state != nil || item.stateLine != nil { StateMark(state: item.state, line: item.stateLine) }
        }
        if let subtitle = item.subtitle { Text(markdown: subtitle).foregroundStyle(.secondary) }
        ForEach(Array(item.lines.enumerated()), id: \.offset) { Text(markdown: $0.element) }
        if !item.facts.isEmpty { FactsGrid(facts: item.facts) }
        if !item.folded.isEmpty {
          DisclosureGroup(isExpanded: $foldedOpen) {
            VStack(alignment: .leading, spacing: 3) {
              ForEach(Array(item.folded.enumerated()), id: \.offset) { Text(markdown: $0.element).foregroundStyle(.secondary) }
            }
          } label: { EmptyView() }
        }
        ControlsRow(controls: item.controls, owner: item.id, model: model)
      }
      .textSelection(.enabled)
    }
    .contextMenu {
      RowMenu(controls: item.controls, owner: item.id, model: model, copy: ([item.title] + [item.subtitle].compactMap { $0 } + item.lines + item.facts.map { "\($0.label): \($0.value)" }).joined(separator: "\n"))
    }
  }
}

struct FactsGrid: View {
  @Environment(AppModel.self) private var app
  let facts: [Fact]

  var body: some View {
    Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 5) {
      ForEach(facts) { fact in
        GridRow {
          Text(verbatim: fact.label).foregroundStyle(.secondary).gridColumnAlignment(.trailing)
          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              if let state = fact.state { Image(systemName: StateMark.symbol(state)).foregroundStyle(StateMark.tint(state)).imageScale(.small) }
              Text(markdown: fact.value).monospacedDigit()
              // A pill is a warning about the value, such as nearly full: its words beside the system's warning sign.
              if let pill = fact.pill {
                Label { Text(verbatim: pill) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
              }
              if let link = fact.link {
                Button { app.open(link.path, browser: link.browser) } label: { Text(verbatim: link.label) }
                  .buttonStyle(.link)
              }
            }
            if let meter = fact.meter {
              ProgressView(value: min(max(meter, 0), 100), total: 100)
                .tint(meter >= 90 ? .orange : nil)
                .frame(maxWidth: 220)
            }
          }
          .help(fact.hint ?? "")
        }
      }
    }
    .font(.callout)
  }
}

