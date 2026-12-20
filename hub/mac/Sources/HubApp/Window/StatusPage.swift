import HubKit
import SwiftUI

// Status, drawn natively (MA24): the last check with its presses, the warnings with theirs, the questions waiting for
// a yes, the cut-off turns, the providers by name, the machines, the costs and the history.

struct StatusPage: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: StatusView
  @SceneStorage("status.info") private var infoOpen = false
  @SceneStorage("status.unpriced") private var unpricedOpen = false

  var body: some View {
    ScrollViewReader { proxy in
      Form {
        Section {
          CheckRow(model: model, view: view)
        }

        if let w = view.warnings {
          Section {
            ForEach(w.act) { WarningRow(model: model, warning: $0).id($0.id) }
            ForEach(view.asks ?? []) { ItemRow(model: model, item: $0, symbol: "questionmark.bubble").id($0.id) }
            if w.act.isEmpty && (view.asks ?? []).isEmpty { QuietLine(text: w.empty ?? w.unread) }
            if !w.info.isEmpty {
              DisclosureGroup(isExpanded: $infoOpen) {
                ForEach(w.info) { WarningRow(model: model, warning: $0) }
              } label: {
                Heading(title: w.infoTitle ?? "", count: w.info.count).foregroundStyle(.secondary)
              }
            }
          } header: {
            Heading(title: Lines.warningsHeading, count: w.act.count + (view.asks ?? []).count)
          }
        }

        if let cut = view.cutOff {
          Section {
            ForEach(cut.items) { ItemRow(model: model, item: $0, symbol: "text.badge.xmark") }
            if cut.items.isEmpty { QuietLine(text: cut.empty ?? cut.unread) }
          } header: {
            Heading(title: Lines.statusCutOffHeading, count: cut.items.count)
          }
        }

        if let providers = view.providers {
          Section {
            ForEach(providers.items) { ItemRow(model: model, item: $0, symbol: "key") }
            if providers.items.isEmpty { QuietLine(text: providers.empty ?? providers.unread) }
          } header: {
            Text(verbatim: Lines.providersHeading)
          }
        }

        if let machines = view.machines {
          Section {
            ForEach(machines.items) { MachineRow(model: model, item: $0) }
            if machines.items.isEmpty { QuietLine(text: machines.empty ?? machines.unread) }
          } header: {
            Text(verbatim: Lines.machinesHeading)
          }
        }

        if let costs = view.costs {
          Section {
            if let about = costs.about { QuietLine(text: about) }
            ForEach(costs.priced) { ItemRow(model: model, item: $0, symbol: nil) }
            if costs.priced.isEmpty { QuietLine(text: costs.empty ?? costs.unread) }
            if let none = costs.none, !none.items.isEmpty {
              DisclosureGroup(isExpanded: $unpricedOpen) {
                ForEach(none.items) { ItemRow(model: model, item: $0, symbol: nil) }
              } label: {
                Heading(title: none.title, count: none.items.count).foregroundStyle(.secondary)
              }
            }
          } header: {
            HStack {
              Text(verbatim: costs.title)
              Spacer()
              if let total = costs.total { Text(verbatim: total).monospacedDigit().textSelection(.enabled) }
            }
          }
        }

        if let history = view.history {
          Section {
            if !history.rows.isEmpty {
              // One grid, so every row's time and kind keep one column each.
              Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 9) {
                ForEach(history.rows) { HistoryLine(row: $0) }
              }
            }
            if history.rows.isEmpty { QuietLine(text: history.empty ?? history.unread) }
            if let older = history.older {
              NavigationLink(value: "/?history=" + older) {
                Label(Lines.macOlder, systemImage: "chevron.down")
              }
              .buttonStyle(.link)
            }
          } header: {
            Text(verbatim: Lines.historyHeading)
          }
        }

        if let foot = view.foot {
          Section { QuietLine(text: foot).font(.caption) }
        }
      }
      .formStyle(.grouped)
      // Show in Hub Control from the menu brings the thing waiting into view, once Status has drawn it (MA08).
      .task(id: app.focus) {
        guard let focus = app.focus else { return }
        try? await Task.sleep(for: .milliseconds(250))
        withAnimation { proxy.scrollTo(focus, anchor: .top) }
        app.focus = nil
      }
    }
  }
}

/// The last check: when, whether one runs, and Check again and Sync now (BD44).
struct CheckRow: View {
  let model: PageModel
  let view: StatusView

  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      Group {
        if view.running {
          ProgressView().controlSize(.small)
        } else {
          Image(systemName: view.failed == nil ? "checkmark.seal.fill" : "exclamationmark.octagon.fill")
            .foregroundStyle(view.failed == nil ? Color.green : Color.red)
            .font(.title2)
        }
      }
      .frame(width: 28)
      VStack(alignment: .leading, spacing: 3) {
        Text(markdown: view.checkedLine).font(.headline)
        if let failed = view.failed { Text(markdown: failed).foregroundStyle(.red) }
        if let pressed = view.pressedLine { Text(markdown: pressed).foregroundStyle(.secondary) }
      }
      .textSelection(.enabled)
      Spacer()
      ControlsRow(controls: view.controls, owner: "status", model: model)
    }
    .padding(.vertical, 4)
    .contextMenu { RowMenu(controls: view.controls, owner: "status", model: model, copy: view.checkedLine) }
  }
}

struct WarningRow: View {
  let model: PageModel
  let warning: Warning
  @State private var factsOpen = false

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
      Image(systemName: warning.group == 2 ? "info.circle" : "exclamationmark.triangle.fill")
        .foregroundStyle(warning.group == 2 ? Color.secondary : Color.orange)
      VStack(alignment: .leading, spacing: 5) {
        Text(markdown: warning.what).font(.headline)
        if !warning.todo.isEmpty { Text(markdown: warning.todo) }
        if !warning.facts.isEmpty {
          DisclosureGroup(isExpanded: $factsOpen) {
            VStack(alignment: .leading, spacing: 3) {
              ForEach(Array(warning.facts.enumerated()), id: \.offset) { Text(markdown: $0.element).foregroundStyle(.secondary) }
            }
            .padding(.top, 2)
          } label: {
            Text(markdown: warning.asOf).font(.caption).foregroundStyle(.secondary)
          }
        } else {
          Text(markdown: warning.asOf).font(.caption).foregroundStyle(.secondary)
        }
        ControlsRow(controls: warning.controls, owner: warning.id, model: model)
          .padding(.top, 2)
      }
      .textSelection(.enabled)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 4)
    .contextMenu {
      RowMenu(controls: warning.controls, owner: warning.id, model: model, copy: ([warning.what, warning.todo] + warning.facts + [warning.asOf]).joined(separator: "\n"))
    }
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
    .padding(.vertical, 2)
    .contextMenu {
      RowMenu(controls: item.controls, owner: item.id, model: model, copy: ([item.title] + [item.subtitle].compactMap { $0 } + item.lines + item.facts.map { "\($0.label): \($0.value)" }).joined(separator: "\n"))
    }
  }
}

/// A machine's card: its state and its last report's facts, each bar said in words beside it (BD45 X19).
struct MachineRow: View {
  let model: PageModel
  let item: Item

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline) {
        Image(systemName: "server.rack").foregroundStyle(.secondary)
        Text(verbatim: item.title).font(.headline)
        Spacer()
        StateMark(state: item.state, line: item.stateLine)
      }
      FactsGrid(facts: item.facts)
      ControlsRow(controls: item.controls, owner: item.id, model: model)
    }
    .textSelection(.enabled)
    .padding(.vertical, 4)
    .contextMenu {
      RowMenu(controls: item.controls, owner: item.id, model: model, copy: ([item.title] + item.facts.map { "\($0.label): \($0.value)" }).joined(separator: "\n"))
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
              if let pill = fact.pill {
                Text(verbatim: pill)
                  .font(.caption.weight(.medium))
                  .padding(.horizontal, 6).padding(.vertical, 1)
                  .background(Color.orange.opacity(0.18), in: Capsule())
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

/// One row of Status's history: when, what happened (a warning, marked seen, cleared), and what.
struct HistoryLine: View {
  let row: HistoryRow

  var body: some View {
    GridRow {
      Text(verbatim: row.time).foregroundStyle(.secondary).monospacedDigit()
      Text(verbatim: row.kind ?? "").fontWeight(.medium).foregroundStyle(row.kind == Lines.statusKindWarning ? Color.orange : Color.secondary)
      VStack(alignment: .leading, spacing: 2) {
        Text(markdown: row.words).fixedSize(horizontal: false, vertical: true)
        if let times = row.times { Text(verbatim: times).foregroundStyle(.secondary).font(.caption) }
      }
      .gridColumnAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .textSelection(.enabled)
    .contextMenu { CopyButton(text: [row.time, row.kind, row.words].compactMap { $0 }.joined(separator: " ")) }
  }
}
