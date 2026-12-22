import HubKit
import SwiftUI

// The settings of Progress in chat as the pictures use them: the choices as they are now, a chat's own or the
// household's it follows, and a pick that sets one or several of them at once, applied as every setting is (P3).

@MainActor struct ProgressForm {
  typealias Setting = ProgressScene.Setting
  let app: AppModel
  let model: PageModel
  let form: BoardForm

  private var formKey: String { "form:" + form.id }
  private var source: String { formKey + "/progress" }

  func input(_ s: Setting) -> Input? { form.inputs.first { $0.name == s.rawValue } }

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

  /// Whether the chat follows the household in all three; nil on the household's own page.
  var follows: Bool? {
    let all = Setting.allCases.compactMap { input($0) }.filter { $0.followValue != nil }
    return all.isEmpty ? nil : all.allSatisfy { model.drafts.value($0, in: form).first ?? "" == $0.followValue }
  }

  /// Whether what a picture shows comes from the household: these settings, each while it decides something.
  func follows(_ settings: Setting...) -> Bool {
    settings.allSatisfy { s in
      if s == .detail, choices.emoji { return true }
      guard let i = input(s), let follow = i.followValue else { return false }
      return model.drafts.value(i, in: form).first ?? "" == follow
    }
  }

  /// A setting's values with the Board's names, the follow value left out.
  func values(_ s: Setting) -> [Choice] {
    guard let i = input(s) else { return [] }
    return i.choices.filter { $0.value != i.followValue }
  }
  func title(_ s: Setting) -> String { input(s)?.label ?? "" }
  func name(_ s: Setting, _ value: String) -> String { values(s).first { $0.value == value }?.shown ?? value }

  var busy: Bool { !app.confirmed || model.pressing.contains { $0.hasPrefix(formKey) } }
  var refused: Notice? { model.said[source].flatMap { $0.refused ? $0 : nil } }

  /// Shown at once and sent as one save; a refusal puts the Board's values back and is said under the section.
  func pick(_ values: [Setting: String]) {
    let changed = values.filter { model.drafts.value(input($0.key) ?? form.inputs[0], in: form) != [$0.value] }
    guard !changed.isEmpty, let action = model.drafts.submit(form, setting: Dictionary(uniqueKeysWithValues: changed.map { ($0.key.rawValue, [$0.value]) })) else { return }
    let inputs = changed.compactMap { s, v in input(s).map { ($0, v) } }
    for (i, v) in inputs { model.drafts.set(i, in: form, to: [v]) }
    Task {
      await model.press(action, source: source, form: formKey)
      for (i, _) in inputs { model.drafts.discard(i, in: form) }
      if let notice = model.said[source], !notice.refused { app.bar.show(notice); model.dismiss(source) }
    }
  }
  func pick(_ s: Setting, _ value: String) { pick([s: value]) }
  func pick(_ c: ProgressScene.Choices) { pick(Dictionary(uniqueKeysWithValues: Setting.allCases.map { ($0, c[$0]) })) }

  /// Follows the household in all three again, or takes the values it follows as the chat's own.
  func follow(_ on: Bool) {
    if on { pick(Dictionary(uniqueKeysWithValues: Setting.allCases.compactMap { s in input(s)?.followValue.map { (s, $0) } })) } else { pick(choices) }
  }

  /// What the choices as they are leave without effect, in a line.
  var note: String? {
    let c = choices
    if c.emoji { return Lines.macProgressNoCard }
    return c.keepsMore ? nil : Lines.macProgressSame
  }
}
