import HubKit
import SwiftUI

// The designs picked by picture: two questions, a tile for every choice of the three settings, and named styles.

private let tileHeight: CGFloat = 116

/// What shows while the agent works, an emoji or the card at a level, then what stays after the reply, drawn for the
/// first answer. Only answers that look different are offered.
struct TwoQuestions: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  let narrow: Bool

  var body: some View {
    let now = form.choices
    Question(title: Lines.macProgressDuring) {
      TileGrid(narrow: narrow) {
        ForEach([ProgressAnswer.emoji] + form.values(.detail).map(\.value), id: \.self) { value in
          let set = ProgressAnswer.set(working: value)
          let scene = ProgressScene(set.reduce(now) { $0.with($1.key, $1.value) }, on: platform, at: .working)
          PictureTile(title: value == ProgressAnswer.emoji ? Lines.macProgressEmoji : form.name(.detail, value),
                      picked: ProgressAnswer.working(now) == value, follows: form.follows == true, spoken: scene.spoken, action: { form.pick(set) }) {
            ChatPicture(scene: scene, tile: true).frame(height: tileHeight)
          }
        }
      }
    }
    .disabled(form.busy)
    Question(title: Lines.macProgressAfter) {
      TileGrid(narrow: narrow) {
        ForEach(AfterAnswer.offered(now), id: \.value) { answer in
          let scene = ProgressScene(now.with(.afterAnswer, answer.value), on: platform, at: .after)
          PictureTile(title: answer.title, picked: answer.is(now.afterAnswer, in: now), follows: form.follows == true, spoken: scene.spoken, action: { form.pick(.afterAnswer, answer.value) }) {
            ChatPicture(scene: scene, tile: true).frame(height: tileHeight)
          }
        }
      }
    }
    .disabled(form.busy)
  }
}

/// What may stay after the reply, by how it looks: where a kept card is one line anyway, the line is one answer, and
/// picking it keeps the card, so a richer level later keeps more.
struct AfterAnswer {
  let value: String
  let title: String

  static func offered(_ c: ProgressScene.Choices) -> [AfterAnswer] {
    let gone = AfterAnswer(value: "remove", title: Lines.macProgressNoTrace)
    return c.keepsMore ? [.init(value: "keep", title: Lines.macProgressFullCard), .init(value: "line", title: Lines.macProgressOneLine), gone]
      : [.init(value: "keep", title: Lines.macProgressOneLine), gone]
  }

  func `is`(_ kept: String, in c: ProgressScene.Choices) -> Bool { value == (kept == "line" && !c.keepsMore ? "keep" : kept) }
}

/// Every choice of the three settings as they are, each drawn with the other two as they stand.
struct AllTiles: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform

  var body: some View {
    let now = form.choices
    ForEach(ProgressScene.Setting.allCases, id: \.self) { s in
      Question(title: form.title(s)) {
        TileGrid {
          ForEach(form.values(s), id: \.value) { choice in
            // A level of detail is drawn on the card it belongs to, also while an emoji hides it.
            let shown = (s == .detail ? now.with(.whileWorking, "card") : now).with(s, choice.value)
            let scene = ProgressScene(shown, on: platform, at: s == .afterAnswer ? .after : .working)
            PictureTile(title: choice.shown, picked: now[s] == choice.value, follows: form.follows == true, spoken: scene.spoken, action: { form.pick(s, choice.value) }) {
              ChatPicture(scene: scene, tile: true).frame(height: tileHeight)
            }
          }
        }
      }
      .disabled(form.busy || (s == .detail && now.emoji))
    }
  }
}

/// Three named looks that set everything at once, each drawn working and after, with the settings under Customize.
struct Styles: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @Environment(\.progressStage) private var stage
  @State private var open = false

  var body: some View {
    let now = form.choices
    let style = ProgressStyle.of(now)
    Question(title: style == nil ? Lines.macProgressStyle + ": " + Lines.macProgressCustom : Lines.macProgressStyle) {
      TileGrid {
        ForEach(ProgressStyle.allCases) { s in
          let spoken = [ProgressScene.Moment.working, .after].map { ProgressScene(s.choices, on: platform, at: $0).spoken }.joined(separator: ". ")
          PictureTile(title: s.title, picked: s == style, follows: form.follows == true, spoken: spoken, action: { form.pick(s.choices) }) {
            VStack(spacing: 4) {
              ForEach([ProgressScene.Moment.working, .after], id: \.self) { m in
                VStack(alignment: .leading, spacing: 2) {
                  Text(verbatim: m.title).font(.caption2).foregroundStyle(.secondary)
                  ChatPicture(scene: ProgressScene(s.choices, on: platform, at: m), tile: true).frame(height: tileHeight)
                }
              }
            }
            .padding(5)
          }
        }
      }
    }
    .disabled(form.busy)
    DisclosureGroup(isExpanded: $open) {
      ForEach(ProgressScene.Setting.allCases, id: \.self) { ProgressPopUp(form: form, setting: $0) }
    } label: {
      Text(verbatim: Lines.macProgressCustomize)
    }
    .onAppear { open = style == nil || stage.open != nil }
  }
}
