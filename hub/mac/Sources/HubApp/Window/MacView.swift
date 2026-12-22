import AppKit
import HubKit
import SwiftUI

// Hub programs under This Mac (MA20 MA21): the Hub's programs this Mac runs as a table, each with whether it runs, and
// below it the selected program's log, followed as it grows, with a filter that keeps only the lines with its words,
// Pause and Open in Console. Start and Stop the Hub here are in the toolbar, Restart in a program's menu.

struct HubProgramsPage: View {
  @Environment(AppModel.self) private var app
  @State private var askingStop = false

  var body: some View {
    let s = app.services
    VSplitView {
      ProgramsTable()
        .frame(minHeight: 120, idealHeight: 180, maxHeight: 240)
      LogPane()
        .frame(minHeight: 160)
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      if let said = app.servicesSaid { NoticeLine(notice: Notice(code: .invalid, said: said, stays: true)).padding(8) }
    }
    .navigationTitle(Place.programs.title)
    // Which Hub this Mac runs, as the window says it: main or added, or none.
    .navigationSubtitle(s?.kindLine ?? "")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        // Start while any program is stopped, Stop while any runs: a Hub half up offers both.
        if let s, s.hub {
          if s.parts.contains(where: { !$0.running }) {
            ChangeButton(title: Lines.macStartHub, change: .start, part: nil, prominent: true)
          }
          if s.parts.contains(where: \.running) {
            ChangeButton(title: Lines.macStopHub, change: .stop, part: nil, prominent: false) { askingStop = true }
          }
        }
      }
    }
    .confirmationDialog(SidebarDesign.current == .today ? Lines.macStopAsk : Lines.macStopProgramsAsk, isPresented: $askingStop) {
      Button(role: .destructive) { Task { await app.change(.stop) } } label: { Text(verbatim: Lines.macStopHub) }
      Button(role: .cancel) {} label: { Text(verbatim: Lines.macCancel) }
    }
    .task { await app.readServices() }
  }
}

/// The programs, each with whether it runs; selecting one shows its log. A stopped program starts with the Hub, never
/// alone, so Restart is offered only while it runs.
private struct ProgramsTable: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    let parts = app.services?.hub == true ? app.services?.parts ?? [] : []
    Table(parts, selection: Binding(get: { app.logShown ?? app.services?.logs.first?.part }, set: { app.logShown = $0 })) {
      TableColumn(Lines.macColProgram) { Text(verbatim: $0.label) }
        .width(min: 100, ideal: 180)
      TableColumn(Lines.macState) { part in
        Label {
          Text(verbatim: part.running ? Lines.macRunning : Lines.macStopped)
        } icon: {
          Image(systemName: part.running ? "checkmark.circle.fill" : "stop.circle")
            .foregroundStyle(part.running ? Color.green : Color.secondary)
        }
      }
    }
    .collectionTable(selection: Set([app.logShown].compactMap { $0 }), copy: { ids in
      parts.filter { ids.contains($0.part) }.map { [$0.label, $0.running ? Lines.macRunning : Lines.macStopped] }
    }, empty: parts.isEmpty && app.services != nil ? .none(app.services?.kindLine ?? Lines.macNoHub, symbol: "desktopcomputer") : nil) { ids in
      if let part = parts.first(where: { ids.contains($0.part) }) {
        Button { Task { await app.change(.restart, part: part.part) } } label: { Text(verbatim: Lines.macRestart) }
          .disabled(!part.running || app.changing != nil)
      }
    }
  }
}

/// A change of this Mac's programs: a spinner beside it while it runs, never two at once.
struct ChangeButton: View {
  @Environment(AppModel.self) private var app
  let title: String
  let change: HubServices.Change
  let part: String?
  let prominent: Bool
  /// Asks first instead of changing at once, where the change asks a yes.
  var ask: (() -> Void)? = nil

  var body: some View {
    let busy = app.changing == change.rawValue + (part ?? "")
    let button = Button {
      if let ask { ask() } else { Task { await app.change(change, part: part) } }
    } label: {
      Text(verbatim: title)
    }
    .disabled(app.changing != nil)
    Group {
      if prominent { button.buttonStyle(.borderedProminent) } else { button.buttonStyle(.bordered) }
    }
    .busy(busy)
  }
}

/// A log's lines as one selectable text, its newest last, kept at its end as it grows unless paused, only the lines
/// with the filter's words (MA21 P7): Hub programs' logs on this Mac, and the main machine's on Machines.
struct LogText: View {
  let lines: [String]
  let filter: String
  let paused: Bool

  var body: some View {
    let needle = filter.trimmingCharacters(in: .whitespaces)
    let shown = lines.filter { needle.isEmpty || $0.localizedCaseInsensitiveContains(needle) }
    if shown.isEmpty {
      ContentUnavailableView { Label(Lines.macNoLogLines, systemImage: "doc.plaintext") }
    } else {
      ReadOnlyText(text: shown.joined(separator: "\n"), monospaced: true, follows: !paused)
    }
  }
}

/// The selected program's log, its newest lines last, followed as it grows, as one selectable text. The filter keeps
/// only the lines with its words; Pause holds the text still to read (MA21).
private struct LogPane: View {
  @Environment(AppModel.self) private var app
  @State private var tail: LogTail?
  @State private var paused = false
  @State private var query = ""

  private var current: ServicesAnswer.Log? {
    let logs = app.services?.logs ?? []
    return logs.first { $0.part == (app.logShown ?? logs.first?.part) }
  }

  var body: some View {
    LogText(lines: current == nil ? [] : tail?.lines ?? [], filter: query, paused: paused)
    .searchable(text: $query, placement: .toolbar, prompt: Text(verbatim: Lines.macFilter))
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if let current {
          Button { paused.toggle() } label: {
            if paused { Label(Lines.macFollow, systemImage: "play.fill") } else { Label(Lines.macPause, systemImage: "pause.fill") }
          }
          .help(paused ? Lines.macFollow : Lines.macPause)
          Button {
            NSWorkspace.shared.open([URL(fileURLWithPath: current.path)], withApplicationAt: URL(fileURLWithPath: "/System/Applications/Utilities/Console.app"), configuration: NSWorkspace.OpenConfiguration())
          } label: {
            Label(Lines.macOpenInConsole, systemImage: "terminal")
          }
          .help(Lines.macOpenInConsole)
        }
      }
    }
    .task(id: current?.path) {
      guard let path = current?.path else { tail = nil; return }
      var t = LogTail(path: path)
      _ = t.read()
      tail = t
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        if paused { continue }
        if t.read() { tail = t }
      }
    }
  }
}
