import HubKit
import SwiftUI

// A preset's row, whose menu ends with New Preset, for a chat and for the household's default (EN03 EN08): New Preset
// opens the Agent presets page's own Add sheet, and the preset it adds is picked here.

struct PresetMenuRow: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let form: BoardForm
  let input: Input
  @State private var adding: AgentsView.Add?
  @State private var landed: String?

  var body: some View {
    ApplyRow(model: model, form: form, input: input, extra: (label: Lines.macNewPreset, action: add), landed: $landed)
      .sheet(isPresented: Binding(get: { adding != nil }, set: { if !$0 { adding = nil } })) {
        if let adding {
          AddPresetSheet(model: app.page("/settings/agents"), add: adding) { id in
            guard let id else { return }
            // A preset added is a change of the settings, so the form is read again before the pick is sent with it.
            Task { await model.read(again: true); landed = id }
          }
        }
      }
  }

  private func add() {
    Task {
      let agents = app.page("/settings/agents")
      await agents.read(again: true)
      guard case .agents(let v)? = agents.view else { return }
      adding = v.add
    }
  }
}
