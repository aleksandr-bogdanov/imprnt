import HubKit
import SwiftUI

// The selected machine (MA24): its Overview, health and version as values, its name applied on Return, its update
// with Retry, and for an added machine Retire machine and It was lost or broken, each asking first; its Working chats,
// each number applied as it is changed (P3), the number recommended with Use, and the answers held for memory; and for
// the main machine its Log.

struct MachineInspector: View {
  /// The main machine's also has its Log, the Board's Logs page (BD66): an added machine's logs stay on it.
  static func tabs(main: Bool) -> [InspectorTab] {
    [InspectorTab(id: "overview", title: Lines.macOverview), InspectorTab(id: "slots", title: Lines.macWorkingChats)]
      + (main ? [InspectorTab(id: "log", title: Lines.macLog)] : [])
  }

  let model: PageModel
  let row: MachineRow
  let health: MachineHealth?
  let tab: String

  var body: some View {
    if tab == "log", row.role == .main {
      MachineLog()
    } else {
      Form {
        if tab == "slots" { slots } else { overview }
      }
      .formStyle(.grouped)
    }
  }

  // MARK: - Overview

  @ViewBuilder private var overview: some View {
    MachineFacts(row: row, health: health)
    if let rename = row.rename, let input = rename.inputs.first {
      Section { ApplyRow(model: model, form: rename, input: input) }
    }
    if let update = row.update {
      Section {
        LabeledContent { Text(verbatim: update.line).textSelection(.enabled) } label: { Text(verbatim: Lines.macUpdate) }
        ControlsRow(controls: update.controls, owner: row.id + "/update", model: model)
      }
    }
    if let retire = row.retire {
      Section {
        ControlsRow(controls: retire.controls, owner: row.id + "/retire", model: model).help(retire.about)
        if let preview = retire.preview {
          Text(markdown: preview.line).foregroundStyle(.secondary)
          if let control = preview.control { PressButton(action: control, model: model, source: row.id + "/preview") }
          SaidLine(model: model, source: row.id + "/preview")
        }
      }
    }
  }

  // MARK: - Working chats

  @ViewBuilder private var slots: some View {
    if let slots = row.slots {
      if let form = slots.form {
        Section { ForEach(form.inputs) { ApplyRow(model: model, form: form, input: $0) } }
      }
      Section {
        if let recommended = slots.recommended {
          LabeledContent {
            HStack {
              Text(verbatim: String(recommended)).monospacedDigit()
              if let use = slots.use { PressButton(action: use, model: model, source: row.id + "/use") }
            }
          } label: {
            Text(verbatim: Lines.macRecommended)
          }
          .help(slots.recommendedLines.joined(separator: "\n"))
        }
        LabeledContent {
          Text(verbatim: String(slots.held)).monospacedDigit()
        } label: {
          Text(verbatim: Lines.macHeldForMemory)
        }
        .help(slots.heldLine)
        if let below = slots.below { QuietLine(text: below) }
        if let anyway = slots.anyway {
          Text(markdown: anyway.line).foregroundStyle(.secondary)
          if let control = anyway.control { PressButton(action: control, model: model, source: row.id + "/anyway") }
        }
        SaidLine(model: model, source: row.id + "/use")
        SaidLine(model: model, source: row.id + "/anyway")
      }
    } else {
      NoSelection()
    }
  }
}

/// A machine's facts as values: its role, version, state and health, the whole section copied from any row (MA27).
private struct MachineFacts: View {
  @Environment(AppModel.self) private var app
  let row: MachineRow
  let health: MachineHealth?

  var body: some View {
    FactsSection(facts: facts)
  }

  private var facts: [LabeledFact] {
    var facts = [LabeledFact(label: Lines.macColRole, value: row.role == .main ? Lines.macRoleMain : Lines.macRoleAdded, help: row.roleLine)]
    if let version = row.version { facts.append(LabeledFact(label: Lines.macColVersion, value: version, help: row.older)) }
    if let health {
      facts.append(LabeledFact(label: Lines.macState, value: health.state.shown))
      for f in health.facts where f.id != "report" { facts.append(LabeledFact(label: f.label, value: f.cell.shown, help: f.cell.hint)) }
    }
    facts.append(LabeledFact(label: Lines.macColReported, value: app.formats.time(row.lastSeen), help: app.formats.full(row.lastSeen)))
    return facts
  }
}
