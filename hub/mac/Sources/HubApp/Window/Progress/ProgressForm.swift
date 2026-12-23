import HubKit
import SwiftUI

// The settings of Progress in chat as its two questions: the choices as they are now, a chat's own or the household's
// it follows, and a pick that sets one or two of them at once, applied as ApplyRow applies one (P3): shown at once,
// never disabled while a save is out, a refusal under the row.

@MainActor struct ProgressForm {
  typealias Setting = ProgressScene.Setting
  let app: AppModel
  let model: PageModel
  let form: BoardForm
  var readOnly = false

  /// The answer that follows the household's, which no value the Board sends can equal.
  static let household = "\u{0}household"

  private var formKey: String { "form:" + form.id }
  private func source(_ part: ProgressPart) -> String { formKey + "/" + part.settings[0].rawValue }
  private func input(_ s: Setting) -> Input? { form.inputs.first { $0.name == s.rawValue } }
  private func inputs(_ part: ProgressPart) -> [Input] { part.settings.compactMap(input) }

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
  var canFollow: Bool { inputs(.after).contains { $0.followValue != nil } }

  /// Whether an answer is the household's: each of its settings follows. The level an emoji hides decides nothing.
  func follows(_ part: ProgressPart) -> Bool {
    canFollow && part.settings.allSatisfy { s in
      guard let i = input(s), !(s == .detail && choices.emoji) else { return true }
      return (model.drafts.value(i, in: form).first ?? "") == i.followValue
    }
  }

  func offered(_ part: ProgressPart, raw: Bool) -> [String] {
    let levels = input(part == .working ? .detail : .afterAnswer)
    return part.offered(levels?.choices.map(\.value).filter { $0 != levels?.followValue } ?? [], now: choices, raw: raw)
  }

  func name(_ part: ProgressPart, _ answer: String) -> String {
    if part == .working, answer == "reaction" { return Lines.macProgressEmoji }
    return input(part == .working ? .detail : .afterAnswer)?.choices.first { $0.value == answer }?.shown ?? answer
  }
  func name(_ part: ProgressPart) -> String { name(part, part.answer(choices)) }

  var locked: Bool { readOnly || !app.confirmed }
  func applying(_ part: ProgressPart) -> Bool { model.pressing.contains(source(part)) }
  /// A refusal, about either setting of the part.
  func refused(_ part: ProgressPart) -> Notice? { part.settings.compactMap { model.said[formKey + "/" + $0.rawValue] }.first { $0.refused } }

  /// The Board's own answer now, beside a change someone else made first.
  func held(_ part: ProgressPart) -> String { name(part, part.answer(choices(\.value))) }

  /// Whether a search keeps a part: its name, its section's, its answer, or what its settings are for holds the words.
  func matches(_ part: ProgressPart, _ found: (String) -> Bool) -> Bool {
    found(([form.title, part.title, name(part)] + inputs(part).compactMap(\.help)).joined(separator: " "))
  }

  /// Whether Reset to Default would change anything.
  func differs(_ part: ProgressPart) -> Bool { inputs(part).contains { $0.differs || $0.follows == false } }
  func reset(_ part: ProgressPart) { send(part, inputs(part).map { ($0, $0.defaultSent) }) }

  func pick(_ part: ProgressPart, _ answer: String) {
    if answer == Self.household { send(part, inputs(part).compactMap { i in i.followValue.map { (i, [$0]) } }) } else {
      send(part, part.set(answer).compactMap { s, v in input(s).map { ($0, [v]) } })
    }
  }

  /// Shown at once and sent as one save.
  private func send(_ part: ProgressPart, _ values: [(Input, [String])]) {
    for (i, v) in values { model.drafts.set(i, in: form, to: v) }
    apply(part, values.map(\.0))
  }

  /// Save Again after a change someone else made first, against the form as the Board now has it.
  func again(_ part: ProgressPart) {
    model.drafts.rebase(form.id)
    apply(part, inputs(part))
  }

  private func apply(_ part: ProgressPart, _ inputs: [Input]) {
    let source = source(part)
    model.apply(inputs, in: form, source: source, key: formKey) {
      if let refused = refused(part) {
        // A refused pick goes back to the saved value; after a stale one it waits for Save Again.
        if refused.code == .invalid { for i in inputs { model.drafts.discard(i, in: form) } }
      } else if let notice = model.said[source] {
        app.bar.show(notice)
        model.dismiss(source)
      }
    }
  }
}
