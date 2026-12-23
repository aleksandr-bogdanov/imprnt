import HubKit
import SwiftUI

// The selected chat's inspector (MA24): Overview, its name and the facts that are no choice; Settings, each applied as
// it is changed (P3).

struct ChatInspector: View {
  static let tabs = [
    InspectorTab(id: "overview", title: Lines.macOverview),
    InspectorTab(id: "settings", title: Lines.macSettings),
  ]

  let model: PageModel
  let view: ChatView
  let tab: String

  var body: some View {
    switch tab {
    case "settings": ChatSettings(model: model, view: view)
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
      FactsSection(facts: facts(overview?.facts ?? []))
      if let overview, !overview.permissions.isEmpty || !overview.servers.isEmpty {
        Section {
          if !overview.permissions.isEmpty { permissions(overview.permissions) }
          if !overview.servers.isEmpty { servers(overview) }
        }
      }
    }
    .formStyle(.grouped)
  }

  /// The Overview's facts, with the model its preset runs and its effort, where the engine has one, which the Board
  /// shows only among the setup's, after the provider, and when its last message came, after the last reply's model.
  private func facts(_ list: [Fact]) -> [LabeledFact] {
    var list = list
    if var model = view.setup?.facts.first(where: { $0.id == "model" }), let i = list.firstIndex(where: { $0.id == "provider" }) {
      if let effort = view.setup?.facts.first(where: { $0.id == "effort" }) { model.value = Lines.macModelEffort(model: model.value, effort: effort.value) }
      list.insert(model, at: i + 1)
    }
    var out = list.map(fact)
    let chats: ChatsView? = if case .chats(let v)? = app.page(Place.chats.path!).view { v } else { nil }
    // In a chat's own window the list may be unread: its newest message loaded says the same.
    let newest = view.history?.newest == true ? view.history?.messages.map(\.at).max() : nil
    if let at = chats?.rows.first(where: { $0.chat == view.chat })?.last?.at ?? newest {
      let after = (list.lastIndex { $0.id == "ranOn" || $0.id == "model" }).map { $0 + 1 } ?? out.count
      out.insert(LabeledFact(label: Lines.chatsColLast, value: app.formats.time(at), help: app.formats.full(at)), at: after)
    }
    return out
  }

  /// The app words what it has as a value: a cost as an amount, a link to its spending in Grafana where the Board
  /// gives one; the last answer's model with a tooltip.
  private func fact(_ f: Fact) -> LabeledFact {
    switch f.id {
    case "ranOn": return LabeledFact(label: Lines.macLastAnswer, value: f.value, help: Lines.macLastAnswerHelp)
    case "cost", "costTotal":
      let url = f.link.flatMap { $0.browser ? URL(string: $0.path) : nil }
      return LabeledFact(label: f.label, value: f.amount.map { app.formats.amount($0) } ?? Lines.macNoPrice, help: f.plan == true ? Lines.macCostAtApi : nil,
                         link: url.map { ($0, f.link?.label ?? "") })
    default: return LabeledFact(label: f.label, value: f.value, help: f.hint)
    }
  }

  /// The tool servers as one line; each that is the person's tool with a login is a link to it on Accounts, its state
  /// beside it while it does not work.
  private func servers(_ overview: ChatView.Overview) -> some View {
    var line = AttributedString()
    for (i, server) in overview.servers.enumerated() {
      if i > 0 { line += AttributedString(", ") }
      if let tool = overview.serverTools.first(where: { $0.server == server }) {
        var name = AttributedString(server)
        name.link = URL(string: tool.link.path)
        line += name
        if let mark = tool.mark { line += AttributedString(" (" + mark + ")") }
      } else {
        line += AttributedString(server)
      }
    }
    let plain = String(line.characters)
    return LabeledContent {
      Text(line).multilineTextAlignment(.trailing)
    } label: {
      Text(verbatim: Lines.macToolServers)
    }
    // A tool's link is a Board path, opened in the window: its tool selected on Accounts.
    .environment(\.openURL, OpenURLAction { url in app.open(url.relativeString); return .handled })
    .contextMenu { CopyButton(text: plain) }
  }

  /// Its count, which opens the rules in a popover, a row each.
  private func permissions(_ list: [ChatView.Overview.Permission]) -> some View {
    let rules = PermissionRules(list: list)
    return LabeledContent {
      Button { rulesOpen = true } label: { Text(verbatim: list.count == 1 ? Lines.macRulesCountOne : Lines.macRulesCount(n: String(list.count))) }
        .buttonStyle(.link)
        .popover(isPresented: $rulesOpen, arrowEdge: .leading) { rules }
    } label: {
      Text(verbatim: Lines.macPermissions)
    }
    .contextMenu { CopyButton(text: CopyText.facts(rules.rows.map { ($0.label, $0.value) })) }
  }
}

/// A chat's permission rules, a row each: the tools it may use as they are, under Allowed; then each tool's own rule,
/// as Codex and OpenCode name them. Tall enough for about twenty rows without scrolling, never taller than the screen.
struct PermissionRules: View {
  let list: [ChatView.Overview.Permission]

  private var allowed: [String] { list.filter { $0.tool == nil }.map(\.rule) }
  private var named: [LabeledFact] { list.compactMap { p in p.tool.map { LabeledFact(label: $0, value: p.rule) } } }
  /// As copied: each rule with what it is.
  var rows: [LabeledFact] { allowed.map { LabeledFact(label: Lines.macAllowed, value: $0) } + named }

  /// A grouped form's row, a section's header and the form's own margins, as macOS draws them.
  private static let row: CGFloat = 37, header: CGFloat = 36, margins: CGFloat = 30

  var body: some View {
    let sections = (allowed.isEmpty ? 0 : 1) + (named.isEmpty ? 0 : 1)
    let tallest = (NSScreen.main?.visibleFrame.height ?? 800) - 80
    Form {
      if !allowed.isEmpty {
        Section {
          // A tool may be allowed by more than one rule, so the rows go by their place.
          ForEach(Array(allowed.enumerated()), id: \.offset) { _, rule in Text(verbatim: rule).textSelection(.enabled) }
        } header: {
          Text(verbatim: Lines.macAllowed)
        }
      }
      if !named.isEmpty {
        Section {
          ForEach(Array(named.enumerated()), id: \.offset) { _, row in
            LabeledContent { Text(verbatim: row.value).textSelection(.enabled) } label: { Text(verbatim: row.label) }
          }
        }
      }
    }
    .formStyle(.grouped)
    .frame(width: 420, height: min(tallest, CGFloat(list.count) * Self.row + CGFloat(sections) * Self.header + Self.margins))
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
  @AppStorage(ChatProgressDesign.key) private var progressDesign = ChatProgressDesign.today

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
        Section { rows(kept) } header: { Text(verbatim: kept.title) }
      }
      if let harvest = view.harvest {
        Section {
          if let mode = harvest.form { rows(mode) }
          if let limit = harvest.limit { rows(limit) }
        } header: {
          Text(verbatim: Lines.macSectionVault)
        }
      }
      if let progress = view.progress {
        Section {
          if progressDesign == .today {
            rows(progress)
          } else {
            ProgressRows(design: progressDesign.design, form: ProgressForm(app: app, model: model, form: progress), chatPlatform: platform, narrow: true)
          }
        } header: { Text(verbatim: Lines.macSectionStatusInChat) }
      }
    }
    .formStyle(.grouped)
  }

  /// The chat's platform, as the chats list names it; Discord until the list is read.
  private var platform: ProgressScene.Platform {
    let chats: ChatsView? = if case .chats(let v)? = app.page(Place.chats.path!).view { v } else { nil }
    return chats?.rows.first { $0.chat == view.chat }?.platform.hasPrefix(Lines.macTelegram) == true ? .telegram : .discord
  }

  /// The agent's row: its preset menu ends with New Preset.
  @ViewBuilder private func agentRow(_ input: Input, in form: BoardForm) -> some View {
    let input = shaped(input)
    if input.kind == .choice { PresetMenuRow(model: model, form: form, input: input) } else { ApplyRow(model: model, form: form, input: input) }
  }

  private func rows(_ form: BoardForm) -> some View {
    ForEach(form.inputs) { ApplyRow(model: model, form: form, input: shaped($0)) }
  }

  /// An input as the inspector draws it: segments as a menu, which fits its width. Its label and the section's name
  /// are the ones Household settings give the household's default (BD75).
  private func shaped(_ input: Input) -> Input {
    var i = input
    if i.kind == .segmented { i.kind = .choice }
    return i
  }
}
