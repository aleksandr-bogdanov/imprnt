import HubKit
import SwiftUI

// Progress in chat as a short film of one reply over a track of its two parts, each with the menu that decides it. It
// opens on a still and plays only when asked: Play plays it whole, a changed menu plays its own part, and a part of the
// track jumps to its still picture. With Reduce Motion nothing plays, and a changed menu shows its part's still. The
// household's page and a chat's inspector show the same view, narrower there.
//
// Stock: the menus, Play, the track's bars and the buttons around them. Drawn by hand: the chat, as no control shows
// another app's message.

struct Timeline: View {
  /// A stretch of the film being played; a new one ends the one before.
  private struct Playing: Hashable {
    let count: Int
    let moments: [ProgressScene.Moment]
    let began: Date
  }

  let form: ProgressForm
  let platform: ProgressScene.Platform
  let narrow: Bool
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.progressStage) private var stage
  @AppStorage("hubSettings.fine") private var fine = false
  @State private var moment = ProgressScene.Moment.working
  @State private var playing: Playing?
  @State private var plays = 0

  var body: some View {
    let now = form.choices
    VStack(spacing: 12) {
      ChatPicture(scene: ProgressScene(now, on: platform, at: moment))
        .frame(maxWidth: PlayingPicture.width)
        .frame(height: narrow ? 190 : 222)
      HStack(alignment: .top, spacing: narrow ? 8 : 14) {
        if !narrow { PlayButton { play(ProgressScene.Moment.allCases) }.labelStyle(.iconOnly).help(Lines.macProgressPlay).controlSize(.regular) }
        part(.working, now) {
          WorkingMenu(form: form, offered: ProgressAnswer.offered(form.values(.detail).map(\.value), now: now, raw: fine)) { pick($0, .working) }
        }
        part(.after, now) { AfterMenu(form: form) { pick($0, .after) } }
          .frame(width: narrow ? 100 : 170)
      }
      .controlSize(narrow ? .small : .regular)
      // A side panel has no room for it before the track: the longest answer would be cut.
      if narrow { PlayButton { play(ProgressScene.Moment.allCases) } }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 4)
    .task(id: playing) {
      guard let playing else { return }
      for m in playing.moments {
        withAnimation(.easeOut(duration: 0.25)) { moment = m }
        guard (try? await Task.sleep(for: .seconds(m.hold))) != nil else { return }
      }
      self.playing = nil
    }
    .onAppear {
      if let m = stage.moment { moment = m }
      if stage.plays { play(ProgressScene.Moment.allCases) }
    }
  }

  /// A part of the track: its name and its bar, which jump to its still, over its menu.
  private func part(_ part: ProgressPart, _ now: ProgressScene.Choices, @ViewBuilder menu: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Button { playing = nil; moment = part.still } label: {
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: part.title).font(.callout).foregroundStyle(part.moments.contains(moment) ? .primary : .secondary).lineLimit(1)
          TimelineView(.animation(paused: playing == nil)) { context in
            ProgressView(value: part.filled(at: seconds(context.date)))
          }
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text(verbatim: part.title))
      .accessibilityValue(Text(verbatim: ProgressScene(now, on: platform, at: part.still).spoken))
      menu().labelsHidden().disabled(form.busy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// How far into the film the picture is: at a still, to the end of its moment.
  private func seconds(_ date: Date) -> Double {
    guard let playing, let first = playing.moments.first, let last = playing.moments.last else { return moment.end }
    return min(ProgressScene.Moment.film(until: first) + max(date.timeIntervalSince(playing.began), 0), last.end)
  }

  private func play(_ moments: [ProgressScene.Moment]) {
    plays += 1
    playing = Playing(count: plays, moments: moments, began: .now)
  }

  private func pick(_ values: [ProgressScene.Setting: String], _ part: ProgressPart) {
    form.pick(values)
    if still { moment = part.still } else { play(part.moments) }
  }
}
