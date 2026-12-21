import AppKit
import HubKit
import SwiftUI

// The selected account (MA24): its Overview (where it is held, when and by whom it was set, what uses it, and its
// presses), a plan's Logins (each machine with its state and Log in, which opens the sheet that follows it), and its
// Usage (a plan's windows or a key's spend, and its use by day). A tool's login is its person's: their page is read for
// its state and its presses. A provider's page is read only while its row is selected.

struct AccountInspector: View {
  static let tabs = [
    InspectorTab(id: "overview", title: Lines.macOverview),
    InspectorTab(id: "logins", title: Lines.macLogins),
    InspectorTab(id: "usage", title: Lines.macUsageHeading),
  ]

  @Environment(AppModel.self) private var app
  let model: PageModel
  let entry: AccountEntry
  let tab: String
  @Binding var sheet: AccountSheet?

  var body: some View {
    Form {
      switch tab {
      case "logins": logins
      case "usage": usage
      default: overview
      }
    }
    .formStyle(.grouped)
    // The provider's page, read again while its row is selected, every 3 seconds while a login is on its way.
    .task(id: entry.provider) {
      guard let provider else { return }
      while !Task.isCancelled {
        await provider.read()
        try? await Task.sleep(for: .seconds(provider.view?.every ?? 10))
      }
    }
  }

  private var provider: PageModel? { entry.provider.map { app.page("/providers/" + $0) } }
  private var providerView: ProviderView? { if case .provider(let v)? = provider?.view { v } else { nil } }

  // MARK: - Overview

  @ViewBuilder private var overview: some View {
    FactsSection(facts: facts)
    if let s = entry.secrets.first, entry.section != .plans, !s.controls.isEmpty || s.set != nil {
      Section {
        HStack(spacing: 8) {
          ForEach(s.controls.compactMap(\.action), id: \.id) { a in
            if a.id == "show" { Button { sheet = .show(a, title: s.title) } label: { Text(verbatim: a.label) } }
            else { PressButton(action: a, model: model, source: entry.id + "/" + a.id) }
          }
          if let form = s.set { Button { sheet = .change(form) } label: { Text(verbatim: form.submit?.label ?? form.title) } }
        }
        .environment(\.pressesBordered, true)
        SaidLine(model: model, source: entry.id + "/remove")
      }
    }
    if entry.section == .tools, let person = entry.personId, let tool = entry.secrets.first?.tool { ToolSection(person: person, tool: tool.tool, sheet: $sheet) }
    if let plan = entry.plan {
      Section {
        Text(verbatim: plan.line).textSelection(.enabled)
        if let remove = plan.remove { PressButton(action: remove, model: model, source: entry.id + "/remove") }
        SaidLine(model: model, source: entry.id + "/remove")
      }
    }
  }

  private var facts: [LabeledFact] {
    var facts = [LabeledFact(label: Lines.macColWhose, value: entry.whose)]
    if !entry.state.isEmpty { facts.append(LabeledFact(label: Lines.macState, value: entry.state)) }
    let holders = entry.secrets.map(\.holderName)
    if !holders.isEmpty { facts.append(LabeledFact(label: Lines.macHeldOn, value: holders.joined(separator: ", "))) }
    if !entry.setLine.isEmpty { facts.append(LabeledFact(label: Lines.macColSet, value: entry.setLine)) }
    if let s = entry.secrets.first {
      facts.append(LabeledFact(label: Lines.macUsedBy, value: s.usedLine, help: s.usedBy.joined(separator: "\n")))
      if let server = s.server { facts.append(LabeledFact(label: Lines.macSectionApps, value: server)) }
    }
    return facts
  }

  // MARK: - Logins

  @ViewBuilder private var logins: some View {
    if let provider, let view = providerView {
      let mine = view.logins.filter { entry.login == nil || $0.login == entry.login }
      Section {
        ForEach(mine) { l in
          VStack(alignment: .leading, spacing: 4) {
            LabeledContent {
              HStack(spacing: 6) {
                if l.pending != nil {
                  Button { sheet = .login(provider: view.id, login: l.id) } label: { Text(verbatim: Lines.macLogIn) }
                } else {
                  ForEach(l.controls.compactMap(\.action), id: \.id) { a in
                    LoginPress(action: a, model: provider, source: l.id + "/" + a.id) { sheet = .login(provider: view.id, login: l.id) }
                  }
                }
              }
            } label: {
              Text(verbatim: l.machine)
            }
            StateMark(state: l.pending == nil ? l.state : .on, line: l.line)
            if let failed = l.failed { QuietLine(text: failed) }
            SaidLine(model: provider, source: l.id + "/login")
          }
        }
      } header: {
        Text(verbatim: view.machinesTitle ?? Lines.macLogins)
      } footer: {
        if mine.isEmpty { QuietLine(text: view.loginsEmpty) }
      }
      ForEach(view.notes, id: \.self) { QuietLine(text: $0.line) }
    } else if provider != nil {
      ProgressView().frame(maxWidth: .infinity)
    } else {
      NoSelection()
    }
  }

  // MARK: - Usage

  @ViewBuilder private var usage: some View {
    if let row = entry.usageRow {
      Section {
        if let spent = row.spent { Text(verbatim: spent) }
        ForEach(Array(row.windows.enumerated()), id: \.offset) { _, w in
          LabeledContent {
            if let at = w.resetsAt { Text(verbatim: Lines.macResets(time: app.formats.time(at))).foregroundStyle(.secondary).help(app.formats.full(at)) }
          } label: {
            Text(verbatim: w.line)
          }
        }
      }
    }
    if let view = providerView {
      Section {
        ForEach(view.days) { d in
          LabeledContent {
            Text(verbatim: "\(d.turns) · \(d.tokens.formatted()) · \(d.cost.map(app.formats.amount) ?? Lines.macNoPrice)").monospacedDigit()
          } label: {
            Text(verbatim: app.formats.day(d.day))
          }
          .help(d.line)
          .contextMenu { CopyButton(text: d.line) }
        }
      } header: {
        Text(verbatim: view.usageTitle)
      } footer: {
        if view.days.isEmpty { QuietLine(text: view.usageEmpty) }
        else { Text(verbatim: [Lines.macDay, Lines.macTurns, Lines.macTokens, Lines.macColCost].joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
      }
    } else if entry.usageRow == nil {
      NoSelection()
    }
  }
}

/// Log in on a machine: sent, then the sheet that follows the sign-in opens.
private struct LoginPress: View {
  @Environment(AppModel.self) private var app
  let action: Action
  let model: PageModel
  let source: String
  let then: () -> Void

  var body: some View {
    let busy = model.pressing.contains(source)
    Button {
      Task {
        await model.press(action, source: source)
        if model.said[source]?.refused != true { then() }
      }
    } label: {
      Text(verbatim: action.label).opacity(busy ? 0 : 1).overlay { if busy { ProgressView().controlSize(.small) } }
    }
    .buttonStyle(.bordered)
    .disabled(busy || !app.confirmed || app.pressing(action))
  }
}

/// A person's tool login or key, as their page has it: its state, Sign in or the key, and the sign-in page to finish
/// it in the browser.
private struct ToolSection: View {
  @Environment(AppModel.self) private var app
  let person: Int
  let tool: String
  @Binding var sheet: AccountSheet?

  var body: some View {
    let model = app.page("/settings/people/\(person)")
    let view: PersonView? = if case .person(let v)? = model.view { v } else { nil }
    Section {
      if let t = view?.tools?.logins.first(where: { $0.tool == tool }) {
        StateMark(state: t.state, line: t.line)
        HStack(spacing: 8) {
          ForEach(t.controls.compactMap(\.action), id: \.id) { PressButton(action: $0, model: model, source: t.id + "/" + $0.id) }
          if let key = t.key { Button { sheet = .toolKey(person: person, form: key) } label: { Text(verbatim: key.submit?.label ?? key.title) } }
          if let link = t.waiting?.link, let url = URL(string: link) {
            Button { NSWorkspace.shared.open(url) } label: { Label(Lines.macOpenSignIn, systemImage: "arrow.up.forward.square") }
          }
        }
        .environment(\.pressesBordered, true)
        ForEach(t.controls) { SaidLine(model: model, source: t.id + "/" + $0.id) }
        if let entry = view?.tools?.entries.first(where: { $0.tool == tool }) {
          Text(verbatim: entry.url).foregroundStyle(.secondary).textSelection(.enabled)
          if let remove = entry.remove { PressButton(action: remove, model: model, source: entry.id + "/remove") }
          SaidLine(model: model, source: entry.id + "/remove")
        }
      } else {
        ProgressView().frame(maxWidth: .infinity)
      }
    }
    .readsAgain(model)
    .modifier(AskFirst(model: model))
  }
}
