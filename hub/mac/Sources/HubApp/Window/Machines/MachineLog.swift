import HubKit
import SwiftUI

// The main machine's Log (BD66): the Board's Logs page, one log at a time picked by its name, its newest lines last as
// one selectable text, with a filter and Pause, read again while shown.

struct MachineLog: View {
  @Environment(AppModel.self) private var app
  @AppStorage("machines.log") private var log = "hub"
  @State private var filter = ""
  @State private var paused = false
  /// The lines as they were when Pause was pressed, held still to read.
  @State private var held: [String]?

  var body: some View {
    let model = app.page("/logs?log=" + log)
    let view: LogsView? = if case .logs(let v)? = model.view { v } else { nil }
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Picker(selection: $log) {
          ForEach(view?.logs ?? []) { Text(verbatim: $0.label).tag($0.id) }
        } label: {
          Text(verbatim: Lines.macLog)
        }
        .labelsHidden()
        .fixedSize()
        TextField(text: $filter, prompt: Text(verbatim: Lines.macFilter)) { Text(verbatim: Lines.macFilter) }
          .textFieldStyle(.roundedBorder)
        Button { paused.toggle(); held = paused ? view?.entries : nil } label: {
          if paused { Label(Lines.macFollow, systemImage: "play.fill") } else { Label(Lines.macPause, systemImage: "pause.fill") }
        }
        .labelStyle(.iconOnly)
        .help(paused ? Lines.macFollow : Lines.macPause)
      }
      .padding(.horizontal, 12)
      if let view { QuietLine(text: view.empty ?? view.heading).padding(.horizontal, 12) }
      if view == nil, let refused = model.refused {
        ContentUnavailableView { Label(refused, systemImage: "doc.plaintext") }
      } else {
        LogText(lines: held ?? view?.entries ?? [], filter: filter, paused: paused)
      }
    }
    .readsAgain(model)
    .onChange(of: log) { paused = false; held = nil }
  }
}
