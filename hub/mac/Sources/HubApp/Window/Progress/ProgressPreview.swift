import HubKit
import SwiftUI

// The preview of Progress in chat: one example reply as a short film, from the message sent to what stays, for the
// choices in force. It plays once when asked and then rests on what stays; Play and Pause are all there is to do. With
// Reduce Motion nothing plays: the work and what stays stand as two still pictures.

/// One play of the film, from the moment that shows what changed; a new one starts it again.
struct ProgressRun: Hashable {
  let count: Int
  let from: ProgressScene.Moment
  static func next(_ last: ProgressRun?, from: ProgressScene.Moment = .sent) -> ProgressRun { ProgressRun(count: (last?.count ?? 0) + 1, from: from) }
}

/// What the pictures of the app's views ask of a preview, which nothing else sets: to be open, and to play or to stand
/// at a moment.
struct ProgressStage {
  var open = false
  var plays = false
  var moment: ProgressScene.Moment?
}

extension EnvironmentValues {
  @Entry var progressStage = ProgressStage()
}

struct ProgressPreview: View {
  let choices: ProgressScene.Choices
  /// The chat's platform; without one the person picks which to see.
  let platform: ProgressScene.Platform?
  @Binding var run: ProgressRun?
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.progressStage) private var stage
  @AppStorage("progress.platform") private var shownIn = ProgressScene.Platform.discord
  @State private var moment = ProgressScene.Moment.after

  var body: some View {
    let platform = platform ?? shownIn
    VStack(alignment: .leading, spacing: 10) {
      if still {
        ProgressStills(choices: choices, platform: platform)
      } else {
        ChatPicture(choices: choices, platform: platform, moment: moment, plays: true)
          // Read whole at any moment, so nothing in it has to be waited for.
          .accessibilityElement(children: .ignore)
          .accessibilityAddTraits(.isImage)
          .accessibilityLabel(Text(verbatim: ProgressPart.allCases.map { $0.spoken(choices) }.joined(separator: ". ")))
      }
      if !still || self.platform == nil {
        HStack(spacing: 10) {
          if !still {
            Button(action: playOrPause) {
              // As wide as the longer of its two names, so the words beside it stay put.
              ZStack(alignment: .leading) {
                Label(Lines.macProgressPause, systemImage: "pause.fill").opacity(run == nil ? 0 : 1).accessibilityHidden(run == nil)
                Label(Lines.macProgressPlay, systemImage: "play.fill").opacity(run == nil ? 1 : 0).accessibilityHidden(run != nil)
              }
            }
            Text(verbatim: moment.part.title).font(.callout).foregroundStyle(.secondary).accessibilityHidden(true)
          }
          Spacer(minLength: 0)
          if self.platform == nil {
            Picker(selection: $shownIn) {
              ForEach(ProgressScene.Platform.allCases) { Text(verbatim: $0.title).tag($0) }
            } label: {
              Text(verbatim: Lines.macProgressShownIn)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
          }
        }
      }
    }
    .padding(.vertical, 4)
    .task(id: run) {
      guard let run, !still else { return }
      for m in ProgressScene.Moment.allCases where m >= run.from {
        // Each moment at once, as the chat itself changes.
        moment = m
        guard (try? await Task.sleep(for: .seconds(m.hold))) != nil else { return }
      }
      self.run = nil
    }
    .onAppear {
      if let m = stage.moment { moment = m; run = nil } else if stage.plays { run = .next(run) }
      // Opened to play, it starts on the first moment, not on the last.
      if let run { moment = run.from }
    }
  }

  /// Play goes on from where Pause stopped it, or from the start once it has ended.
  private func playOrPause() {
    run = run == nil ? .next(nil, from: moment == .after ? .sent : moment) : nil
  }
}

/// The work, and what stays, one under the other, each under its name.
struct ProgressStills: View {
  let choices: ProgressScene.Choices
  let platform: ProgressScene.Platform

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(ProgressPart.allCases) { part in
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: part.title).font(.callout).foregroundStyle(.secondary)
          ChatPicture(choices: choices, platform: platform, moment: part.still)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel(Text(verbatim: part.spoken(choices)))
      }
    }
  }
}
