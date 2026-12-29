import Foundation
import HubKit
import Observation

// One Board page in the window: its last answer, read again while it is shown (MA12), its drafts, and its presses with
// the progress and the line each shows beside the control that sent it (MA28).

/// A message to bring into view, by its id, and the words a search found in it.
struct Reveal: Equatable {
  let message: String
  let words: String
}

@MainActor @Observable final class PageModel {
  /// The page's Board path, with its query (an older part of a chat's history is the same page).
  private(set) var path: String
  private(set) var view: Page?
  private(set) var readAt: Date?
  /// Why the last read gave nothing; the view shown stays, as of its time (MA07).
  private(set) var outage: Outage?
  /// The Board's "not found" or "unavailable", when the page itself has no answer.
  private(set) var refused: String?
  var drafts: Drafts
  /// The controls whose press waits for its answer, by source key.
  private(set) var pressing: Set<String> = []
  /// The line each source shows beside it: a control, a form, or one input of a form (MA28).
  private(set) var said: [String: Notice] = [:]
  /// A chat's older messages, fetched as the reader scrolls to the top or from the Chat menu, and whether a fetch is under way (MA26).
  private(set) var transcript = Transcript()
  private(set) var fetchingOlder = false
  /// Where the reader was in a chat's conversation when they last left it, kept while the app runs (MA26).
  var place: ConversationPlace?
  /// A search's match to bring into view in the conversation.
  var reveal: Reveal?
  /// A press waiting for its yes (MA14).
  var asking: Asking?
  /// Whether a person opened the page: only then is its first read an opening, which may start work on the Hub, as a
  /// check of Status does. A page the app shows on its own, and an older part of a history, are read again (BD65).
  var opened = false

  private var gate = ReadGate()
  /// The last of the page's settings being applied: the next waits for it.
  private var applying: Task<Void, Never>?
  private var everRead = false
  private unowned let app: AppModel

  init(path: String, app: AppModel) {
    self.path = path
    self.app = app
    drafts = Drafts(path: Self.page(path))
  }

  /// A form's id from the key its lines are kept under ("form:<id>").
  static func formID(_ key: String) -> String { key.hasPrefix("form:") ? String(key.dropFirst(5)) : key }

  /// A path without its query or its place on the page: what drafts belong to, and which page it opens.
  static func page(_ path: String) -> String { String(path.split(maxSplits: 1, whereSeparator: { $0 == "?" || $0 == "#" }).first ?? "") }

  /// Reads the page: a person's first read as an opening, every other one as a read again, which starts nothing
  /// (BD65). No read starts while a press waits for its answer, which shows the page as the press left it.
  func read(again forced: Bool? = nil) async {
    guard pressing.isEmpty, let client = app.client, let started = gate.begin() else { return }
    let again = forced ?? (everRead || !opened || path.contains("history="))
    let result = again ? await Watch.again(client, path) : await client.read(path, refresh: false)
    guard gate.end(started), app.current(client) else { return }
    // A read the app asked for on its own, such as the menu's, leaves a person's later opening an opening.
    switch result {
    case .ok(let answer):
      if forced == nil { everRead = true }
      take(answer, from: nil)
    case .failed(let o):
      if forced == nil { everRead = true }
      outage = o
      app.lost(o)
    case .cancelled:
      break
    }
  }

  /// A page a press elsewhere answered with: shown as read now.
  func show(_ next: Page) {
    view = next; readAt = .now; outage = nil; refused = nil; everRead = true
    keep(next)
  }

  /// A chat's latest messages join those loaded, by id (MA26).
  private func keep(_ next: Page) {
    if case .chat(let v) = next { transcript.read(v.history?.messages ?? []) }
  }

  /// A chat's conversation oldest first: the older pages fetched, then the latest read.
  var messages: [Message] { transcript.messages }

  /// Where the next older page of a chat starts, or nil when there is none.
  var older: String? {
    guard case .chat(let v)? = view else { return nil }
    return transcript.next(latest: v.history?.older)
  }

  /// Fetches the page of a chat's messages before those loaded, and adds it to the conversation. A read, which starts
  /// nothing on the Hub (BD65); its outage shows as any read's does.
  func fetchOlder() async {
    guard let before = older, !fetchingOlder, let client = app.client else { return }
    fetchingOlder = true
    defer { fetchingOlder = false }
    switch await Watch.again(client, path + "?before=" + before) {
    case .ok(.page(.chat(let v))):
      transcript.took(v.history?.messages ?? [], next: v.history?.older)
    case .ok:
      break
    case .failed(let o):
      outage = o
      app.lost(o)
    case .cancelled:
      break
    }
  }

  /// Brings a search's match into view: the older pages fetched down to its message, then the words marked as a found
  /// word is. A message no page holds any longer, as one moved to the backups, is left unmarked.
  func bring(message: Int, words: String) async {
    let id = "msg:\(message)"
    if view == nil { await read() }
    while transcript.kept[id] == nil, let before = older {
      await fetchOlder()
      if older == before { break }
    }
    if transcript.kept[id] != nil { reveal = Reveal(message: id, words: words) }
  }

  /// A person's press: sent once, its control busy until the Board answers, its line shown beside it (MA28). With
  /// `inputs`, the press applies those settings of the form (P3), and only their drafts go once the Board takes it.
  func press(_ action: Action, source: String, form: String? = nil, inputs: [String] = []) async {
    guard let client = app.client, !pressing.contains(source), app.begin(action, on: client.address) else { return }
    pressing.insert(source)
    said[source] = nil
    if let form { for key in said.keys where key.hasPrefix(form + "/") { said[key] = nil } }
    let revision = form.map { drafts.revision(Self.formID($0)) }
    let applied = inputs.map { (name: $0, sent: action.fields[$0]) }
    // An answer to a read begun before the press would show the page as it was before it.
    gate.invalidate()
    let pressed = await client.press(action)
    app.end(action, on: client.address)
    pressing.remove(source)
    guard app.current(client) else { return }
    // A read begun while the press was out answers from before its answer.
    gate.invalidate()
    switch pressed {
    case .answer(let answer):
      take(answer, from: source, form: form, revision: revision, applied: applied)
    case .noAnswer:
      said[source] = Notice(code: .said, said: Lines.macPressNoAnswer, stays: true)
      await read()
    case .notSent:
      said[source] = Notice(code: .said, said: (app.outage ?? .notABoard).line(client.address), stays: true)
    }
    // What waits for a person may have changed: the menu bar and notifications follow at once.
    await app.look()
  }

  /// Applies a setting as the person left it, or the few that one pick changes, as one press. A page's settings share one
  /// version, so they go one after another, each with the form as the last answer left it. A value the Board already
  /// holds sends nothing: a stepper moved up and back, or a second change taken with the first.
  func apply(_ inputs: [Input], in form: BoardForm, source: String, key: String, then: @escaping @MainActor () -> Void) {
    let before = applying
    applying = Task {
      await before?.value
      let form = view?.form(form.id) ?? form
      let inputs = inputs.map { input in form.inputs.first { $0.name == input.name } ?? input }
      let changed = inputs.filter { drafts.changed($0, in: form) }
      for input in inputs where !changed.contains(input) { drafts.discard(input, in: form) }
      guard !changed.isEmpty else {
        said[source] = nil
        return
      }
      guard let action = drafts.submit(form, only: changed) else { return }
      await press(action, source: source, form: key, inputs: changed.map(\.name))
      then()
    }
  }

  /// Waits until every setting applied so far is answered.
  func settled() async { await applying?.value }

  private func take(_ answer: Answer, from source: String?, form: String? = nil, revision: Int? = nil, applied: [(name: String, sent: [String]?)] = []) {
    switch answer {
    case .page(let next):
      outage = nil; refused = nil; readAt = .now
      app.answered()
      if let notice = next.base.notice, let source {
        place(notice, source: source, form: form)
      }
      // A form the Board took shows the Board's values again; a refused one keeps what was typed.
      if let form, let revision, next.base.notice?.refused != true { took(form, at: revision, applied: applied) }
      if Self.page(next.base.path) != Self.page(path), !next.base.path.isEmpty {
        // A press answered with another page, as Reconnect on Chats answers with its chat: that page's own model
        // takes it, and this one, its line beside the row, is read again.
        app.page(next.base.path).show(next)
        Task { await read(again: true) }
        return
      }
      keep(next)
      if case .status(let top) = next, top.topOnly, case .status(let shown) = view {
        view = .status(shown.merging(top: top))
      } else {
        view = next
      }
    case .go(let to):
      app.open(to)
      Task { await read() }
    case .said(let notice):
      if let source { place(notice, source: source, form: form) }
      if let form, let revision, !notice.refused { took(form, at: revision, applied: applied) }
      Task { await read() }
    case .error(_, let words):
      if let source { said[source] = Notice(code: .invalid, said: words, stays: true) }
      else { refused = words }
    }
  }

  /// A form the Board took: the whole form saved, or the settings applied.
  private func took(_ form: String, at revision: Int, applied: [(name: String, sent: [String]?)]) {
    if applied.isEmpty { drafts.saved(Self.formID(form), at: revision) }
    for (name, sent) in applied { drafts.applied(name, in: Self.formID(form), sent: sent) }
  }

  /// A refusal about one field shows under that field; any other line under what sent it.
  private func place(_ notice: Notice, source: String, form: String?) {
    if let field = notice.field, let form { said["\(form)/\(field)"] = notice } else { said[source] = notice }
  }

  func dismiss(_ source: String) { said[source] = nil }

  /// What a press said, under the name its form has once the Board renamed what it is about.
  func carry(from old: String, to new: String) {
    if let notice = said[old] { said[new] = notice; said[old] = nil }
  }

  /// A press from the toolbar, a context menu or a menu: the same press, its line in the press bar rather than beside
  /// a control that is no longer on screen (P4).
  func pressToBar(_ action: Action, source: String) async {
    await press(action, source: source)
    if let notice = said[source] {
      app.bar.show(notice)
      said[source] = nil
    }
  }
}
