import HubKit
import SwiftUI

// The settings of Progress in chat as its two questions: the choices as they are now, a chat's own or the household's
// it follows, and a pick applied as ApplyRow applies one (P3): shown at once, never disabled while a save is out, a
// refusal under the row.

@MainActor struct ProgressForm {
  typealias Setting = ProgressScene.Setting
  let app: AppModel
  let model: PageModel
  let form: BoardForm
  var readOnly = false

  /// The answer that follows the household's, which no value the Board sends can equal.
  static let household = "\u{0}household"

  private var formKey: String { "form:" + form.id }
  private func source(_ part: ProgressPart) -> String { formKey + "/" + part.setting.rawValue }
  private func input(_ s: Setting) -> Input? { form.inputs.first { $0.name == s.rawValue } }

  /// The choices in force: a value that follows the household is the household's.
  var choices: ProgressScene.Choices { choices { model.drafts.value($0, in: form) } }
  private func choices(_ value: (Input) -> [String]) -> ProgressScene.Choices {
    var c = ProgressScene.Choices()
    for s in Setting.allCases {
      guard let i = input(s) else { continue }
      let own = value(i).first ?? ""
      c[s] = own.isEmpty || own == i.followValue ? i.resolved ?? c[s] : own
    }
    return c
  }

  /// Whether these settings stand in a chat, which may follow the household's.
  var canFollow: Bool { input(.afterAnswer)?.followValue != nil }

  /// Whether an answer is the household's.
  func follows(_ part: ProgressPart) -> Bool {
    guard canFollow, let i = input(part.setting) else { return false }
    return (model.drafts.value(i, in: form).first ?? "") == i.followValue
  }

  /// The answers, as the Board offers them.
  func offered(_ part: ProgressPart) -> [String] {
    guard let i = input(part.setting) else { return [] }
    return i.choices.map(\.value).filter { $0 != i.followValue }
  }

  func name(_ part: ProgressPart, _ answer: String) -> String { input(part.setting)?.choices.first { $0.value == answer }?.shown ?? answer }
  func name(_ part: ProgressPart) -> String { name(part, choices[part.setting]) }

  var locked: Bool { readOnly || !app.confirmed }
  func applying(_ part: ProgressPart) -> Bool { model.pressing.contains(source(part)) }
  func refused(_ part: ProgressPart) -> Notice? { model.said[source(part)].flatMap { $0.refused ? $0 : nil } }

  /// The Board's own answer now, beside a change someone else made first.
  func held(_ part: ProgressPart) -> String { name(part, choices(\.value)[part.setting]) }

  /// Whether a search keeps a part: its name, its section's, its answer, or what it is for holds the words.
  func matches(_ part: ProgressPart, _ found: (String) -> Bool) -> Bool {
    found(([form.title, part.title, name(part), input(part.setting)?.help ?? ""]).joined(separator: " "))
  }

  /// Whether Reset to Default would change anything.
  func differs(_ part: ProgressPart) -> Bool { input(part.setting).map { $0.differs || $0.follows == false } ?? false }
  func reset(_ part: ProgressPart) { if let i = input(part.setting) { send(part, i, i.defaultSent) } }

  func pick(_ part: ProgressPart, _ answer: String) {
    guard let i = input(part.setting) else { return }
    send(part, i, [answer == Self.household ? i.followValue ?? "" : answer])
  }

  /// Shown at once and sent as one save.
  private func send(_ part: ProgressPart, _ i: Input, _ value: [String]) {
    model.drafts.set(i, in: form, to: value)
    apply(part, i)
  }

  /// Save Again after a change someone else made first, against the form as the Board now has it.
  func again(_ part: ProgressPart) {
    model.drafts.rebase(form.id)
    if let i = input(part.setting) { apply(part, i) }
  }

  private func apply(_ part: ProgressPart, _ i: Input) {
    let source = source(part)
    model.apply([i], in: form, source: source, key: formKey) {
      if let refused = refused(part) {
        // A refused pick goes back to the saved value; after a stale one it waits for Save Again.
        if refused.code == .invalid { model.drafts.discard(i, in: form) }
      } else if let notice = model.said[source] {
        app.bar.show(notice)
        model.dismiss(source)
      }
    }
  }
}
