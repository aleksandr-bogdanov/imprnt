import HubKit
import SwiftUI

// Open Quickly (MA14), as in Xcode: a few letters of a chat's, a page's or a Hub setting's name, then Return goes there;
// a setting opens Household settings at its row. It only goes
// somewhere; every press stays in the pages and the menus. Up and Down move through the matches, Escape closes it.

struct OpenQuickly: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  @State private var query: String
  @State private var picked: String?
  @FocusState private var typing: Bool

  /// A place to go: a page of the window, or a chat.
  struct Target: Identifiable, Hashable {
    let id: String
    let title: String
    let detail: String
    let symbol: String
    let place: Place
    var chat: Int? = nil
    var setting: String? = nil
  }

  init(query: String = "") { _query = State(initialValue: query) }

  var body: some View {
    let matches = matches
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField(text: $query, prompt: Text(verbatim: Lines.macOpenQuicklyPrompt)) { Text(verbatim: Lines.macOpenQuickly) }
          .textFieldStyle(.plain)
          .font(.title3)
          .focused($typing)
          .onSubmit { go(matches.first { $0.id == picked } ?? matches.first) }
          .onKeyPress(.downArrow) { move(1, in: matches); return .handled }
          .onKeyPress(.upArrow) { move(-1, in: matches); return .handled }
      }
      .padding(12)
      Divider()
      if matches.isEmpty {
        Text(verbatim: Lines.macNoMatch).foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        List(matches, selection: $picked) { target in
          Label {
            HStack {
              Text(verbatim: target.title)
              Spacer()
              Text(verbatim: target.detail).foregroundStyle(.secondary)
            }
          } icon: {
            Image(systemName: target.symbol)
          }
          .tag(target.id)
        }
        .listStyle(.plain)
        .contextMenu(forSelectionType: String.self) { _ in } primaryAction: { ids in go(matches.first { ids.contains($0.id) }) }
      }
    }
    .frame(width: 520, height: 340)
    .onAppear { typing = true; picked = matches.first?.id }
    // The settings' rows come from Household settings' two views, read again here if that page was not shown yet (BD65).
    .task { for path in Place.settingsTabs where app.page(path).view == nil { await app.page(path).read(again: true) } }
    .onChange(of: query) { picked = matches.first?.id }
    .onExitCommand { dismiss() }
  }

  /// Pages first, then chats, then Household settings once something is typed, each kept whose name or detail holds every
  /// word typed.
  private var matches: [Target] {
    let pages = Place.allCases.map { Target(id: "page:" + $0.rawValue, title: $0.title, detail: "", symbol: $0.symbol, place: $0) }
    let rows: [ChatRow] = if case .chats(let v)? = app.page(Place.chats.path!).view { v.rows } else { [] }
    let chats = rows.map { r in
      Target(id: r.id, title: r.name, detail: r.person, symbol: r.channel == "telegram" ? "paperplane" : "number", place: .chats, chat: r.chat)
    }
    let settings: [Target] = query.isEmpty ? [] : Place.settingsTabs.flatMap { path -> [Target] in
      guard case .settings(let v)? = app.page(path).view else { return [] }
      return v.groups.flatMap { g in g.inputs.filter { g.asks($0) && $0.name != ProgressScene.Setting.detail.rawValue }.map { i in
        // The settings of Progress in chat go by the names of its two rows, the level of detail being one of them.
        Target(id: "setting:" + (i.key ?? i.name), title: ProgressPart.allCases.first { $0.settings.contains { $0.rawValue == i.name } }?.title ?? i.label, detail: g.title, symbol: Place.hubSettings.symbol, place: .hubSettings, setting: i.key ?? i.name)
      } }
    }
    let words = query.split(separator: " ").map(String.init)
    return (pages + chats + settings).filter { t in words.allSatisfy { FoundWords.found($0, in: t.title) || FoundWords.found($0, in: t.detail) } }
  }

  private func move(_ by: Int, in matches: [Target]) {
    guard !matches.isEmpty else { return }
    let at = matches.firstIndex { $0.id == picked } ?? -1
    picked = matches[min(max(at + by, 0), matches.count - 1)].id
  }

  private func go(_ target: Target?) {
    guard let target else { return }
    if let chat = target.chat { app.open("/chats/\(chat)") }
    else {
      app.setting = target.setting
      app.go(target.place)
    }
    dismiss()
  }
}
