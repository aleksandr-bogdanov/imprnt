import HubKit
import SwiftUI

// The settings of Progress in chat as its two questions: the choices as they are now, a chat's own or the household's
// it follows, and a pick that sets one or two of them at once, applied as every setting is (P3).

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
  var choices: ProgressScene.Choices {
    var c = ProgressScene.Choices()
    for s in Setting.allCases {
      guard let i = input(s) else { continue }
      let own = model.drafts.value(i, in: form).first ?? ""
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
    part.offered(input(.detail)?.choices.map(\.value).filter { $0 != input(.detail)?.followValue } ?? [], now: choices, raw: raw)
  }

  func name(_ part: ProgressPart, _ answer: String) -> String {
    switch (part, answer) {
    case (.working, "reaction"): Lines.macProgressEmoji
    case (.working, _): input(.detail)?.choices.first { $0.value == answer }?.shown ?? answer
    case (.after, "remove"): Lines.macProgressNoTrace
    case (.after, "line"): Lines.macProgressOneLine
    case (.after, _): Lines.macProgressEveryStep
    }
  }
  func name(_ part: ProgressPart) -> String { name(part, part.answer(choices)) }

  var locked: Bool { readOnly || !app.confirmed || model.pressing.contains { $0.hasPrefix(formKey) } }
  func applying(_ part: ProgressPart) -> Bool { model.pressing.contains(source(part)) }
  func refused(_ part: ProgressPart) -> Notice? { model.said[source(part)].flatMap { $0.refused ? $0 : nil } }

  /// Whether Reset to Default would change anything.
  func differs(_ part: ProgressPart) -> Bool { inputs(part).contains { $0.differs || $0.follows == false } }
  func reset(_ part: ProgressPart) { send(part, inputs(part).map { ($0, $0.defaultSent) }) }

  func pick(_ part: ProgressPart, _ answer: String) {
    if answer == Self.household { send(part, inputs(part).compactMap { i in i.followValue.map { (i, [$0]) } }) } else {
      send(part, part.set(answer).compactMap { s, v in input(s).map { ($0, [v]) } })
    }
  }

  /// Shown at once and sent as one save; a refusal puts the Board's values back and is said under the row.
  private func send(_ part: ProgressPart, _ values: [(Input, [String])]) {
    let changed = values.filter { model.drafts.value($0.0, in: form) != $0.1 }
    guard !changed.isEmpty, let action = model.drafts.submit(form, setting: Dictionary(uniqueKeysWithValues: changed.map { ($0.0.name, $0.1) })) else { return }
    let source = source(part)
    for (i, v) in changed { model.drafts.set(i, in: form, to: v) }
    Task {
      await model.press(action, source: source, form: formKey)
      for (i, _) in changed { model.drafts.discard(i, in: form) }
      if let notice = model.said[source], !notice.refused { app.bar.show(notice); model.dismiss(source) }
    }
  }
}
