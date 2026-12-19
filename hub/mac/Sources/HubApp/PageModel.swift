import Foundation
import HubKit
import Observation

// One Board page in the window: its last answer, read again while it is shown (MA12), its drafts, and its presses with
// the progress and the line each shows beside the control that sent it (MA28).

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
  /// The message ids on screen in the history, and whether the reader follows the newest end (MA26).
  var visible: Set<String> = []
  var following = true
  /// The message to keep at the top after a read again, once the list has drawn it.
  var anchor: String?
  /// A press waiting for its yes (MA14).
  var asking: Asking?

  private var gate = ReadGate()
  private var everRead = false
  private unowned let app: AppModel

  init(path: String, app: AppModel) {
    self.path = path
    self.app = app
    drafts = Drafts(path: Self.page(path))
  }

  /// A form's id from the key its lines are kept under ("form:<id>").
  static func formID(_ key: String) -> String { key.hasPrefix("form:") ? String(key.dropFirst(5)) : key }

  /// A path without its query: what drafts belong to.
  static func page(_ path: String) -> String { String(path.split(separator: "?", maxSplits: 1).first ?? "") }

  /// Reads the page: the first read as an opening, every later one as a read again, which starts nothing (BD65).
  func read(again forced: Bool? = nil) async {
    guard let client = app.client, let started = gate.begin() else { return }
    let again = forced ?? everRead
    let result = again ? await Watch.again(client, path) : await client.read(path, refresh: false)
    guard gate.end(started) else { return }
    everRead = true
    switch result {
    case .ok(let answer): take(answer, from: nil)
    case .failed(let o):
      outage = o
      app.lost(o)
    }
  }

  /// Moves to another part of the same page, such as older history: what was typed stays only on the same page.
  func move(to path: String) async {
    self.path = path
    drafts.moved(to: Self.page(path))
    gate.invalidate()
    following = path.contains("before=") ? false : true
    await read()
  }

  /// A person's press: sent once, its control busy until the Board answers, its line shown beside it (MA28).
  func press(_ action: Action, source: String, form: String? = nil) async {
    guard let client = app.client, !pressing.contains(source) else { return }
    pressing.insert(source)
    said[source] = nil
    if let form { for key in said.keys where key.hasPrefix(form + "/") { said[key] = nil } }
    // An answer to a read begun before the press would show the page as it was before it.
    gate.invalidate()
    let pressed = await client.press(action)
    pressing.remove(source)
    switch pressed {
    case .answer(let answer):
      take(answer, from: source, form: form)
    case .noAnswer:
      said[source] = Notice(code: .said, said: Lines.macPressNoAnswer, stays: true)
      await read()
    case .notSent:
      if let o = app.outage { said[source] = Notice(code: .said, said: o.line(client.address), stays: true) }
    }
  }

  private func take(_ answer: Answer, from source: String?, form: String? = nil) {
    switch answer {
    case .page(let next):
      outage = nil; refused = nil; readAt = .now
      app.answered()
      if let notice = next.base.notice, let source {
        place(notice, source: source, form: form)
      }
      // A form the Board took shows the Board's values again; a refused one keeps what was typed.
      if let form, next.base.notice?.refused != true { drafts.saved(Self.formID(form)) }
      keepPlace(next)
      if case .status(let top) = next, top.topOnly, case .status(let shown) = view {
        view = .status(shown.merging(top: top))
      } else {
        view = next
      }
      if Self.page(next.base.path) != Self.page(path), !next.base.path.isEmpty {
        // A press answered with another page, as a chat's job stop answers with its chat.
        path = next.base.path
        drafts.moved(to: Self.page(path))
      }
    case .go(let to):
      app.open(to)
      Task { await read() }
    case .said(let notice):
      if let source { place(notice, source: source, form: form) }
      if let form, !notice.refused { drafts.saved(Self.formID(form)) }
      Task { await read() }
    case .error(_, let words):
      if let source { said[source] = Notice(code: .invalid, said: words, stays: true) }
      else { refused = words }
    }
  }

  /// A refusal about one field shows under that field; any other line under what sent it.
  private func place(_ notice: Notice, source: String, form: String?) {
    if let field = notice.field, let form { said["\(form)/\(field)"] = notice } else { said[source] = notice }
  }

  /// The history keeps the reader where they were: the top message they saw stays at the top (MA26).
  private func keepPlace(_ next: Page) {
    guard case .chat(let new) = next, case .chat(let old) = view else { return }
    let order = (old.history?.messages ?? []).reversed().map(\.id)
    let newOrder = (new.history?.messages ?? []).reversed().map(\.id)
    anchor = Position.anchor(visible: visible, order: order, following: following, after: newOrder)
  }

  func dismiss(_ source: String) { said[source] = nil }
}
