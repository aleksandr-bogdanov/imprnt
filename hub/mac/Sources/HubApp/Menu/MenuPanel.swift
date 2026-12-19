import AppKit
import HubKit
import SwiftUI

// The menu bar item (MA08): the Hub's state as an icon, and a small panel with the last check and Check again, the
// things waiting with each one's first press, this Mac's Hub programs, and Open window, Open in browser, Settings and
// Quit.

struct MenuIcon: View {
  let app: AppModel
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Group {
      switch app.mood {
      case .fine:
        Image(systemName: "circle.hexagongrid")
      case .needs(let n):
        HStack(spacing: 3) {
          Image(systemName: "circle.hexagongrid.fill")
          Text(verbatim: String(n))
        }
      case .checking:
        Image(systemName: "circle.hexagongrid").symbolEffect(.pulse, options: .repeating)
      case .unreachable:
        Image(systemName: "circle.dashed")
      case .problem:
        Image(systemName: "exclamationmark.circle")
      }
    }
    .onAppear { if app.openMain == nil { app.openMain = { openWindow(id: "main") } } }
  }
}

struct MenuPanel: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    let status = app.page("/")
    VStack(alignment: .leading, spacing: 0) {
      header(status)
        .padding(14)
      if !waiting.isEmpty {
        Divider()
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            // A row whose press is done leaves at once, before the summary read again says so.
            ForEach(waiting.filter { w in w.press.map { status.said["menu:" + w.id + "/" + $0.id]?.code != .done } ?? true }, id: \.id) { w in
              WaitingRow(model: status, title: w.title, detail: w.detail, press: w.press, owner: "menu:" + w.id)
            }
          }
          .padding(14)
        }
        .frame(maxHeight: 300)
      }
      if let s = app.services, s.hub {
        Divider()
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: s.kindLine).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
          ForEach(s.parts) { part in
            Label {
              Text(verbatim: part.line)
            } icon: {
              Image(systemName: part.running ? "checkmark.circle.fill" : "stop.circle").foregroundStyle(part.running ? Color.green : Color.secondary)
            }
            .font(.callout)
          }
        }
        .padding(14)
      }
      Divider()
      VStack(spacing: 2) {
        MenuLine(title: Lines.macOpenWindow, symbol: "macwindow", key: "0") { app.openMain = { openWindow(id: "main") }; app.showWindow() }
        MenuLine(title: Lines.macOpenInBrowser, symbol: "safari", key: "o") { app.openInBrowser("/") }
          .disabled(app.address == nil)
        SettingsLink {
          MenuLineLabel(title: Lines.macSettings, symbol: "gearshape", key: ",")
        }
        .buttonStyle(MenuLineStyle())
        Divider().padding(.vertical, 3)
        MenuLine(title: Lines.macQuit, symbol: "power", key: "q") { NSApp.terminate(nil) }
      }
      .padding(6)
    }
    .frame(width: 340)
    .tint(.board)
    .onAppear { app.panelOpen = true }
    .onDisappear { app.panelOpen = false }
    .task {
      // The panel shows Status's own Check again: read again, which starts nothing (BD65).
      if status.view == nil { await status.read(again: true) }
      await app.look()
    }
  }

  @ViewBuilder private func header(_ status: PageModel) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: symbol).font(.title2).foregroundStyle(tint).frame(width: 26)
      VStack(alignment: .leading, spacing: 3) {
        Text(markdown: headline).font(.headline)
        if case .unreachable = app.mood, let address = app.address, let outage = app.outage {
          Text(markdown: outage.line(address)).font(.caption).foregroundStyle(.secondary)
        } else if let s = app.summary, case .needs = app.mood {
          Text(markdown: s.checkedLine).font(.caption).foregroundStyle(.secondary)
        }
        if let failed = app.summary?.failed { Text(markdown: failed).font(.caption).foregroundStyle(.red) }
        if let check = app.checkAgain {
          PressButton(action: check, model: status, source: "status/" + check.id)
            .controlSize(.small)
            .padding(.top, 4)
          SaidLine(model: status, source: "status/" + check.id).font(.caption)
        }
      }
      .textSelection(.enabled)
      Spacer(minLength: 0)
    }
  }

  private var headline: String {
    switch app.mood {
    case .fine: Lines.macFine(time: app.summary?.checked?.line ?? "")
    case .checking: app.summary?.checkedLine ?? Lines.macLooking
    case .needs(let n): Lines.macNeedsYou(n: String(n))
    case .unreachable: Lines.macCannotReach
    case .problem(let line): line
    }
  }

  private var symbol: String {
    switch app.mood {
    case .fine: "checkmark.seal.fill"
    case .checking: "circle.hexagongrid"
    case .needs: "exclamationmark.triangle.fill"
    case .unreachable: "circle.dashed"
    case .problem: "exclamationmark.circle"
    }
  }

  private var tint: Color {
    switch app.mood {
    case .fine: .green
    case .checking: Color.board
    case .needs: .orange
    case .unreachable, .problem: .secondary
    }
  }

  /// The things waiting, as Status counts them: warnings that offer a press or a step, questions, cut-off turns.
  private var waiting: [(id: String, title: String, detail: String?, press: Control?)] {
    guard let s = app.summary else { return [] }
    let warnings = s.warnings.filter(\.waits).map { (id: $0.id, title: $0.what, detail: Optional($0.todo), press: $0.controls.first) }
    let items = (s.asks + s.cutOff).map { (id: $0.id, title: $0.title, detail: $0.subtitle, press: $0.controls.first) }
    return warnings + items
  }
}

struct WaitingRow: View {
  let model: PageModel
  let title: String
  let detail: String?
  let press: Control?
  let owner: String

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(markdown: title).font(.callout.weight(.medium))
      if let detail, !detail.isEmpty { Text(markdown: detail).font(.caption).foregroundStyle(.secondary).lineLimit(3) }
      if let press {
        ControlButton(control: press, model: model, source: owner + "/" + press.id)
          .controlSize(.small)
        SaidLine(model: model, source: owner + "/" + press.id).font(.caption)
      }
    }
    .textSelection(.enabled)
    .modifier(AskFirst(model: model))
  }
}

struct MenuLine: View {
  let title: String
  let symbol: String
  let key: Character
  let action: () -> Void

  var body: some View {
    Button(action: action) { MenuLineLabel(title: title, symbol: symbol, key: key) }
      .buttonStyle(MenuLineStyle())
      .keyboardShortcut(KeyEquivalent(key))
  }
}

struct MenuLineLabel: View {
  let title: String
  let symbol: String
  let key: Character

  var body: some View {
    HStack {
      Label(title, systemImage: symbol)
      Spacer()
      Text(verbatim: "⌘" + String(key).uppercased()).foregroundStyle(.tertiary).font(.callout)
    }
  }
}

/// A line of the panel's menu, highlighted under the pointer as the Mac highlights a menu's item.
struct MenuLineStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View { Drawn(configuration: configuration) }

  private struct Drawn: View {
    let configuration: ButtonStyleConfiguration
    @State private var hovering = false
    var body: some View {
      configuration.label
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 5).fill(hovering ? Color(nsColor: .selectedContentBackgroundColor) : .clear))
        .foregroundStyle(hovering ? Color(nsColor: .alternateSelectedControlTextColor) : Color.primary)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
  }
}
