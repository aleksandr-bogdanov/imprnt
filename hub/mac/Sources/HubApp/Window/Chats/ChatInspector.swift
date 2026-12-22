import HubKit
import SwiftUI

// The selected chat's inspector (MA24): Overview, its name and the facts that are no choice; Settings, each applied as
// it is changed (P3); Timing, the slowest answers, a section each with its steps.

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

  /// Its count, which opens the rules in a popover, a row each. Claude's allowed tools are one row; Codex and
  /// OpenCode name each tool's rule.
  private func permissions(_ list: [ChatView.Overview.Permission]) -> some View {
    let allowed = list.filter { $0.tool == nil }.map(\.rule)
    let rows = (allowed.isEmpty ? [] : [LabeledFact(label: Lines.macAllowed, value: allowed.joined(separator: ", "))])
      + list.compactMap { p in p.tool.map { LabeledFact(label: $0, value: p.rule) } }
    return LabeledContent {
      Button { rulesOpen = true } label: { Text(verbatim: Lines.macRulesCount(n: String(list.count))) }
        .buttonStyle(.link)
        .popover(isPresented: $rulesOpen, arrowEdge: .leading) {
          // A tool may have more than one rule, so the rows go by their place.
          Form {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
              LabeledContent { Text(verbatim: row.value).textSelection(.enabled) } label: { Text(verbatim: row.label) }
            }
          }
            .formStyle(.grouped)
            .frame(width: 420, height: min(480, CGFloat(rows.count) * 44 + 40))
        }
    } label: {
      Text(verbatim: Lines.macPermissions)
    }
    .contextMenu { CopyButton(text: CopyText.facts(rows.map { ($0.label, $0.value) })) }
  }
}

// MARK: - Settings

/// Every choice applies when changed, a typed value on Return (P3). The Board's forms are regrouped by what they are
/// about; a form the Board leaves out, as Between messages for an archived chat, leaves its row out. The agent is the
/// preset alone, whole: the chat has no model, effort or compaction of its own (EN03); the chat's own settings follow.
private struct ChatSettings: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView
  /// The preset being added from the chat's menu, and where its preset lands once added.
  @State private var adding: AgentsView.Add?
  @State private var landed: ((String) -> Void)?

  var body: some View {
    Form {
      if let change = view.change {
        Section {
          ForEach(change.inputs) { agentRow($0, in: change) }
        } header: {
          Text(verbatim: Lines.macSectionAgent)
        } footer: {
          if let pending = view.pending { Text(markdown: pending).foregroundStyle(.secondary) }
        }
      }
      if let kept = view.agent?.form {
        Section { rows(kept) }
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
    .sheet(isPresented: Binding(get: { adding != nil }, set: { if !$0 { adding = nil } })) {
      if let add = adding {
        AddPresetSheet(model: app.page("/settings/agents"), add: add) { id in if let id { landed?(id) } }
      }
    }
  }

  /// The agent's row: its preset menu ends with New Preset.
  private func agentRow(_ input: Input, in form: BoardForm) -> ApplyRow {
    let extra: (label: String, action: (@escaping (String) -> Void) -> Void)? =
      input.kind == .choice ? (label: Lines.macNewPreset, action: { then in newPreset(then) }) : nil
    return ApplyRow(model: model, form: form, input: shaped(input, label: nil, unit: nil), extra: extra)
  }

  /// New Preset: the Agent presets page's own Add sheet, read fresh; the preset it adds becomes this chat's.
  private func newPreset(_ then: @escaping (String) -> Void) {
    Task {
      let agents = app.page("/settings/agents")
      await agents.read(again: true)
      guard case .agents(let v)? = agents.view, let add = v.add else { return }
      landed = then
      adding = add
    }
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
        if c.value.isEmpty || c.value == "default" { c.label = i.name == "kept" ? Lines.macChoiceWithValue(choice: c.label ?? "", value: now) : Lines.macHouseholdDefaultChoice(value: now) }
        return c
      }
    }
    return i
  }
}

// MARK: - Timing

/// The slowest answers, the slowest first, a section each: its message, each step's time and what the Hub said
/// meanwhile.
private struct ChatTiming: View {
  @Environment(AppModel.self) private var app
  typealias Answer = ChatView.Slowest.Answer
  let model: PageModel
  let slowest: ChatView.Slowest?

  var body: some View {
    let items = (slowest?.items ?? []).sorted(using: KeyPathComparator(\Answer.tookSeconds, comparator: EmptyLast<Double>(), order: .reverse))
    if items.isEmpty {
      ContentUnavailableView { Label(slowest?.empty ?? slowest?.title ?? Lines.macTiming, systemImage: "clock") }
    } else {
      Form {
        ForEach(items) { answer($0) }
      }
      .formStyle(.grouped)
    }
  }

  private func answer(_ a: Answer) -> some View {
    Section {
      Text(markdown: a.text).lineLimit(4).textSelection(.enabled)
      if loaded(a) {
        Button { reveal(a) } label: { Text(verbatim: Lines.macShowInConversation) }
          .buttonStyle(.link)
      }
      ForEach(steps(a)) { fact in
        LabeledContent { Text(verbatim: fact.value).monospacedDigit().textSelection(.enabled) } label: { Text(verbatim: fact.label) }
      }
      LabeledContent {
        if a.meanwhile.isEmpty {
          Text(verbatim: Lines.macNothingSaid)
        } else {
          VStack(alignment: .trailing, spacing: 4) {
            ForEach(Array(a.meanwhile.enumerated()), id: \.offset) { _, said in
              (Text(verbatim: app.formats.clock(said.at)).monospacedDigit() + Text(verbatim: "  ") + Text(markdown: said.text))
                .multilineTextAlignment(.trailing)
            }
          }
          .textSelection(.enabled)
        }
      } label: {
        Text(verbatim: Lines.macMeanwhile)
      }
    } header: {
      LabeledContent {
        Text(verbatim: a.took).monospacedDigit()
      } label: {
        Text(verbatim: a.at.map { app.formats.time($0) } ?? "").help(a.at.map { app.formats.full($0) } ?? "")
      }
    }
    .contextMenu { CopyButton(text: CopyText.facts([(Lines.macTook, a.took), (Lines.macMessage, a.text)] + steps(a).map { ($0.label, $0.value) })) }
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
