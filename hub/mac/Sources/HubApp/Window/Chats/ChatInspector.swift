import HubKit
import SwiftUI

// The selected chat's inspector (MA24): Overview, its name and the facts that are no choice; Settings, each applied as
// it is changed (P3); Timing, the slowest answers as a table with the selected one's steps under it.

struct ChatInspector: View {
  static let tabs = [
    InspectorTab(id: "overview", title: Lines.macOverview),
    InspectorTab(id: "settings", title: Lines.macSettings),
    InspectorTab(id: "timing", title: Lines.macTiming),
  ]

  let model: PageModel
  let view: ChatView
  let tab: String

  var body: some View {
    switch tab {
    case "settings": ChatSettings(model: model, view: view)
    case "timing": ChatTiming(model: model, slowest: view.slowest)
    default: ChatOverview(model: model, view: view)
    }
  }
}

// MARK: - Overview

private struct ChatOverview: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView
  @State private var rulesOpen = false

  var body: some View {
    let overview = view.overview
    Form {
      // Its name, renamed on Return, where the Board offers Rename (BD72).
      if let rename = view.rename, let input = rename.inputs.first {
        Section { ApplyRow(model: model, form: rename, input: input) }
      }
      FactsSection(facts: (overview?.facts ?? []).map(fact))
      if let overview, !overview.permissions.isEmpty || !overview.servers.isEmpty || overview.tools != nil {
        Section {
          if !overview.permissions.isEmpty { permissions(overview.permissions) }
          if !overview.servers.isEmpty {
            LabeledContent {
              Text(verbatim: overview.servers.joined(separator: ", ")).textSelection(.enabled)
            } label: {
              Text(verbatim: Lines.macToolServers)
            }
            .contextMenu { CopyButton(text: overview.servers.joined(separator: ", ")) }
          }
          if let tools = overview.tools {
            LabeledContent {
              // The person's tool logins, selected on Accounts.
              Button { app.open(tools.path, browser: tools.browser) } label: { Image(systemName: "arrow.forward.circle") }
                .buttonStyle(.borderless)
                .help(tools.label)
            } label: {
              Text(verbatim: Lines.macToolLogins)
            }
          }
        }
      }
    }
    .formStyle(.grouped)
  }

  /// The app words what it has as a value: the cost as an amount, the last answer's model with a tooltip.
  private func fact(_ f: Fact) -> LabeledFact {
    switch f.id {
    case "ranOn": return LabeledFact(label: Lines.macLastAnswer, value: f.value, help: Lines.macLastAnswerHelp)
    case "cost": return LabeledFact(label: f.label, value: f.amount.map { app.formats.amount($0) } ?? Lines.macNoPrice, help: f.plan == true ? Lines.macCostAtApi : nil)
    default: return LabeledFact(label: f.label, value: f.value, help: f.hint)
    }
  }

  /// Folded under its count. Claude's allowed tools are one row; Codex and OpenCode name each tool's rule.
  private func permissions(_ list: [ChatView.Overview.Permission]) -> some View {
    let allowed = list.filter { $0.tool == nil }.map(\.rule)
    let rows = (allowed.isEmpty ? [] : [(Lines.macAllowed, allowed.joined(separator: ", "))]) + list.compactMap { p in p.tool.map { ($0, p.rule) } }
    return DisclosureGroup(isExpanded: $rulesOpen) {
      Grid(alignment: .topLeading, horizontalSpacing: 10, verticalSpacing: 4) {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          GridRow {
            Text(verbatim: row.0).font(.caption.monospaced())
            Text(verbatim: row.1).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      .textSelection(.enabled)
    } label: {
      LabeledContent {
        Text(verbatim: Lines.macRulesCount(n: String(list.count)))
      } label: {
        Text(verbatim: Lines.macPermissions)
      }
    }
    .contextMenu { CopyButton(text: CopyText.facts(rows.map { (label: $0.0, value: $0.1) })) }
  }
}

// MARK: - Settings

/// Every choice applies when changed, a typed value on Return (P3). The Board's forms are regrouped by what they are
/// about; a form the Board leaves out, as Between messages for an archived chat, leaves its row out.
private struct ChatSettings: View {
  let model: PageModel
  let view: ChatView

  var body: some View {
    Form {
      if let change = view.change {
        Section {
          rows(change)
        } header: {
          Text(verbatim: Lines.macColModel)
        } footer: {
          if let pending = view.pending { Text(markdown: pending).foregroundStyle(.secondary) }
        }
      }
      if view.agent?.form != nil || view.compaction != nil {
        Section {
          if let kept = view.agent?.form { rows(kept) }
          if let compaction = view.compaction { rows(compaction, label: Lines.macCompactBy) }
        } header: {
          Text(verbatim: Lines.macSectionAgent)
        }
      }
      if let harvest = view.harvest {
        Section {
          if let mode = harvest.form { rows(mode) }
          if let limit = harvest.limit { rows(limit, label: Lines.macHarvestLimit, unit: Lines.macMinutesUnit) }
        } header: {
          Text(verbatim: Lines.macSectionVault)
        }
      }
      if let progress = view.progress {
        Section { rows(progress) } header: { Text(verbatim: Lines.macSectionStatusInChat) }
      }
    }
    .formStyle(.grouped)
  }

  private func rows(_ form: BoardForm, label: String? = nil, unit: String? = nil) -> some View {
    ForEach(form.inputs) { ApplyRow(model: model, form: form, input: shaped($0, label: label, unit: unit)) }
  }

  /// An input as the inspector draws it: segments as a menu, which fits its width; a shorter label where the Board's
  /// is written for its page; the choice that follows the household's default naming what that default is now.
  private func shaped(_ input: Input, label: String?, unit: String?) -> Input {
    var i = input
    if i.kind == .segmented { i.kind = .choice }
    if let label { i.label = label }
    if let unit { i.unit = unit }
    if let resolved = i.resolved, let now = i.choices.first(where: { $0.value == resolved })?.shown {
      i.choices = i.choices.map { c in
        var c = c
        if c.value.isEmpty || c.value == "default" { c.label = Lines.macDefaultChoice(value: now) }
        return c
      }
    }
    return i
  }
}

// MARK: - Timing

/// The slowest answers, sortable, the slowest first; under them the selected one's steps and what the Hub said
/// meanwhile.
private struct ChatTiming: View {
  @Environment(AppModel.self) private var app
  typealias Answer = ChatView.Slowest.Answer
  let model: PageModel
  let slowest: ChatView.Slowest?
  @State private var selection: Answer.ID?
  private var kept = KeptTable<Answer>("timing", sorts: [
    ("took", KeyPathComparator(\Answer.tookSeconds, comparator: EmptyLast<Double>(), order: .reverse)),
    ("message", KeyPathComparator(\Answer.text)),
    ("day", KeyPathComparator(\Answer.at, comparator: EmptyLast<String>(), order: .reverse)),
  ])

  init(model: PageModel, slowest: ChatView.Slowest?) {
    self.model = model
    self.slowest = slowest
  }

  var body: some View {
    let items = (slowest?.items ?? []).sorted(using: kept.order)
    if items.isEmpty {
      ContentUnavailableView { Label(slowest?.empty ?? slowest?.title ?? Lines.macTiming, systemImage: "clock") }
    } else {
      VStack(spacing: 0) {
        Table(of: Answer.self, selection: $selection, sortOrder: kept.sort, columnCustomization: kept.columns) {
          TableColumn(Lines.macTook, value: \.tookSeconds, comparator: EmptyLast<Double>()) { Text(verbatim: $0.took).monospacedDigit() }
            .width(min: 44, ideal: 54)
            .customizationID("took")
          TableColumn(Lines.macMessage, value: \.text) { Text(verbatim: $0.text).truncationMode(.tail) }
            .customizationID("message")
          TableColumn(Lines.macDay, value: \.at, comparator: EmptyLast<String>()) { a in
            Text(verbatim: a.at.map { app.formats.time($0) } ?? "").monospacedDigit().help(a.at.map { app.formats.full($0) } ?? "")
          }
          .width(min: 60, ideal: 96)
          .customizationID("day")
        } rows: {
          ForEach(items) { TableRow($0) }
        }
        .collectionTable(selection: Set([selection].compactMap { $0 }), copy: { ids in
          items.filter { ids.contains($0.id) }.map { [$0.took, $0.text, $0.at.map { app.formats.time($0) } ?? ""] }
        }) { ids in
          if let a = items.first(where: { ids.contains($0.id) }), loaded(a) {
            Button { reveal(a) } label: { Text(verbatim: Lines.macShowInConversation) }
          }
        }
        .frame(height: CGFloat(min(items.count, 5)) * 24 + 32)
        Divider()
        if let a = items.first(where: { $0.id == selection }) { detail(a) } else { NoSelection() }
      }
      .onAppear { if selection == nil { selection = items.first?.id } }
    }
  }

  private func detail(_ a: Answer) -> some View {
    Form {
      Section {
        Text(markdown: a.text).lineLimit(4).textSelection(.enabled)
        if loaded(a) {
          Button { reveal(a) } label: { Text(verbatim: Lines.macShowInConversation) }
            .buttonStyle(.link)
        }
      }
      FactsSection(facts: steps(a))
      Section {
        if a.meanwhile.isEmpty {
          Text(verbatim: Lines.macNothingSaid).foregroundStyle(.secondary)
        } else {
          ForEach(Array(a.meanwhile.enumerated()), id: \.offset) { _, said in
            HStack(alignment: .firstTextBaseline, spacing: 8) {
              Text(verbatim: app.formats.clock(said.at)).monospacedDigit()
              Text(markdown: said.text).foregroundStyle(.secondary)
            }
            .textSelection(.enabled)
          }
        }
      } header: {
        Text(verbatim: Lines.macMeanwhile)
      }
    }
    .formStyle(.grouped)
  }

  /// Each step's time; the day only where a step fell on another day than the message came.
  private func steps(_ a: Answer) -> [LabeledFact] {
    let s = a.stamps
    let day = s?.came.flatMap(Formats.date).map { Calendar.current.dateComponents(in: app.formats.zone, from: $0) }
    func when(_ iso: String?) -> String {
      guard let iso, let d = Formats.date(iso) else { return "" }
      let c = Calendar.current.dateComponents(in: app.formats.zone, from: d)
      return c.year == day?.year && c.month == day?.month && c.day == day?.day ? app.formats.clock(iso) : app.formats.time(iso)
    }
    return [(Lines.macCame, s?.came), (Lines.macPickedUp, s?.pickedUp), (Lines.macStarted, s?.started), (Lines.macAnswered, s?.answered), (Lines.macSent, s?.sent)]
      .map { LabeledFact(label: $0.0, value: when($0.1)) }
  }

  private func loaded(_ a: Answer) -> Bool {
    guard let n = a.message else { return false }
    return model.messages.contains { $0.message == n }
  }

  private func reveal(_ a: Answer) {
    model.reveal = model.messages.first { $0.message == a.message }?.id
  }
}
