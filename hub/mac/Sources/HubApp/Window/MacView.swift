import AppKit
import HubKit
import SwiftUI

// This Mac (MA20 MA21): the Hub's programs this Mac runs, each with whether it runs and Restart, Start and Stop the
// Hub here, and this Mac's Hub logs, followed as they grow.

struct ThisMacView: View {
  @Environment(AppModel.self) private var app
  @State private var askingStop = false

  var body: some View {
    let s = app.services
    Form {
      Section {
        HStack(spacing: 12) {
          Image(systemName: s?.hub == true ? "desktopcomputer" : "desktopcomputer.trianglebadge.exclamationmark")
            .font(.title)
            .foregroundStyle(.secondary)
          VStack(alignment: .leading, spacing: 2) {
            if let s { Text(verbatim: s.kindLine).font(.headline) } else { ProgressView().controlSize(.small) }
            if let machine = s?.machine { Text(verbatim: machine).foregroundStyle(.secondary) }
          }
          .textSelection(.enabled)
          Spacer()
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
        if let said = app.servicesSaid {
          NoticeLine(notice: Notice(code: .invalid, said: said, stays: true))
        }
      }
      if let s, s.hub {
        Section {
          ForEach(s.parts) { part in
            HStack {
              Image(systemName: part.running ? "checkmark.circle.fill" : "stop.circle")
                .foregroundStyle(part.running ? Color.green : Color.secondary)
              Text(verbatim: part.line).textSelection(.enabled)
              Spacer()
              // A stopped program starts with the Hub, never alone.
              ChangeButton(title: Lines.macRestart, change: .restart, part: part.part, prominent: false)
                .disabled(!part.running)
            }
            .contextMenu { CopyButton(text: part.line) }
          }
        } header: {
          Text(verbatim: Lines.macAppName)
        }
        if !s.logs.isEmpty {
          Section {
            ForEach(s.logs) { log in
              Button {
                app.logShown = log.part
                app.place = .logs
              } label: {
                HStack {
                  Label(log.part, systemImage: "doc.plaintext")
                  Spacer()
                  Text(verbatim: log.path).font(.caption).foregroundStyle(.secondary).truncationMode(.head).lineLimit(1)
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
            }
          } header: {
            Text(verbatim: Lines.macLogs)
          }
        }
      }
    }
    .formStyle(.grouped)
    .confirmationDialog(Lines.macStopAsk, isPresented: $askingStop) {
      Button(role: .destructive) { Task { await app.change(.stop) } } label: { Text(verbatim: Lines.macStopHub) }
      Button(role: .cancel) {} label: { Text(verbatim: Lines.macCancel) }
    }
    .navigationTitle(Lines.macThisMac)
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button { Task { await app.readServices() } } label: { Label(Lines.macRefresh, systemImage: "arrow.clockwise") }
          .help(Lines.macRefresh)
      }
    }
    .task { await app.readServices() }
  }
}

/// A change of this Mac's programs: its progress in place, never two at once.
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
        .opacity(busy ? 0 : 1)
        .overlay { if busy { ProgressView().controlSize(.small) } }
    }
    .disabled(app.changing != nil)
    if prominent { button.buttonStyle(.borderedProminent) } else { button.buttonStyle(.bordered) }
  }
}

/// One of this Mac's Hub logs, its newest lines last, followed as it grows, with Pause, Find and Open in Console (MA21).
struct LogView: View {
  @Environment(AppModel.self) private var app
  @State private var tail: LogTail?
  @State private var paused = false
  @State private var query = ""

  private var logs: [ServicesAnswer.Log] { app.services?.logs ?? [] }
  private var current: ServicesAnswer.Log? { logs.first { $0.part == app.logShown } ?? logs.first }

  var body: some View {
    @Bindable var app = app
    let lines = shownLines
    Group {
      if current == nil {
        ContentUnavailableView {
          Label(app.services?.hub == false ? (app.services?.kindLine ?? Lines.macNoHub) : Lines.macNoLogLines, systemImage: "doc.plaintext")
        }
      } else if lines.isEmpty {
        ContentUnavailableView { Label(Lines.macNoLogLines, systemImage: "doc.plaintext") }
      } else {
        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 1) {
              ForEach(lines, id: \.offset) { line in
                Text(highlighted(line.element))
                  .font(.system(.callout, design: .monospaced))
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .id(line.offset)
              }
            }
            .textSelection(.enabled)
            .padding(12)
          }
          .onChange(of: tail?.lines.count) {
            if !paused, query.isEmpty, let last = lines.last { proxy.scrollTo(last.offset, anchor: .bottom) }
          }
          .onAppear { if let last = lines.last { proxy.scrollTo(last.offset, anchor: .bottom) } }
          // Find marks every match where it stands and shows the first, the log kept whole around it.
          .onChange(of: query) {
            if let first = lines.first(where: { matches($0.element) }) { withAnimation { proxy.scrollTo(first.offset, anchor: .center) } }
          }
        }
      }
    }
    .navigationTitle(Lines.macLogs)
    .navigationSubtitle(current?.part ?? "")
    .searchable(text: $query, placement: .toolbar, prompt: Text(verbatim: Lines.macFind))
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        if logs.count > 1 {
          Picker(selection: Binding(get: { current?.part ?? "" }, set: { app.logShown = $0 })) {
            ForEach(logs) { Text(verbatim: $0.part).tag($0.part) }
          } label: {
            Text(verbatim: Lines.macLogs)
          }
          .pickerStyle(.menu)
        }
        if current != nil {
        Button { paused.toggle() } label: {
          if paused { Label(Lines.macFollow, systemImage: "play.fill") } else { Label(Lines.macPause, systemImage: "pause.fill") }
        }
        .help(paused ? Lines.macFollow : Lines.macPause)
        Button {
          guard let current else { return }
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

  private var shownLines: [EnumeratedSequence<[String]>.Element] { Array((tail?.lines ?? []).enumerated()) }

  private var needle: String { query.trimmingCharacters(in: .whitespaces) }

  private func matches(_ line: String) -> Bool { !needle.isEmpty && line.localizedCaseInsensitiveContains(needle) }

  /// A log line with every match of Find marked as the Mac marks a found word.
  private func highlighted(_ line: String) -> AttributedString {
    var text = AttributedString(line)
    guard matches(line) else { return text }
    var rest = text.startIndex..<text.endIndex
    while let found = text[rest].range(of: needle, options: .caseInsensitive) {
      text[found].backgroundColor = Color(nsColor: .findHighlightColor)
      text[found].foregroundColor = .black
      rest = found.upperBound..<text.endIndex
    }
    return text
  }
}
