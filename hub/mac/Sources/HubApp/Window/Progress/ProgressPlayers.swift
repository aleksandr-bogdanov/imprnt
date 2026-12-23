import HubKit
import SwiftUI

// The designs around one or two larger pictures: a storyboard with its menus under it, a live preview over the rows, a
// play button on each row, a popover of a row's choices, and a sheet that compares.

/// The height that holds the longest card a level usually makes, so the page never moves as a picture changes.
private let pictureHeight: CGFloat = 222

/// Two stills, the work and what stays, each with the one stock menu that decides it under it.
struct Storyboard: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  let narrow: Bool
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    let now = form.choices
    let layout = narrow ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14)) : AnyLayout(HStackLayout(alignment: .top, spacing: 14))
    layout {
      picture(.working, now) { WorkingMenu(form: form, offered: form.values(.detail).map(\.value), pick: { form.pick($0) }) }
      picture(.after, now) { AfterMenu(form: form, pick: { form.pick($0) }) }
    }
    .padding(.vertical, 4)
    .disabled(form.busy)
  }

  private func picture(_ moment: ProgressScene.Moment, _ now: ProgressScene.Choices, @ViewBuilder menu: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      LabeledContent { menu().labelsHidden() } label: { Text(verbatim: moment.title) }
      ChatPicture(scene: ProgressScene(now, on: platform, at: moment)).frame(height: narrow ? 180 : pictureHeight)
        .animation(still ? nil : .easeOut(duration: 0.2), value: now)
    }
  }
}

/// What shows while the agent works, as one stock menu: the emoji, or the card at a level. Its value is in secondary text
/// while the chat follows the household's (BD75).
struct WorkingMenu: View {
  let form: ProgressForm
  let offered: [String]
  let pick: ([ProgressScene.Setting: String]) -> Void

  var body: some View {
    let now = form.choices
    Picker(selection: Binding(get: { ProgressAnswer.working(now) }, set: { pick(ProgressAnswer.set(working: $0)) })) {
      Text(verbatim: Lines.macProgressEmoji).tag(ProgressAnswer.emoji)
      ForEach(offered, id: \.self) { Text(verbatim: form.name(.detail, $0)).tag($0) }
    } label: {
      Text(verbatim: Lines.macProgressDuring)
    } currentValueLabel: {
      FollowedValue(name: now.emoji ? Lines.macProgressEmoji : form.name(.detail, now.detail), follows: form.follows(.whileWorking, .detail))
    }
  }
}

/// What stays after the reply, as one stock menu of the answers that look different.
struct AfterMenu: View {
  let form: ProgressForm
  let pick: ([ProgressScene.Setting: String]) -> Void

  var body: some View {
    let now = form.choices
    let offered = AfterAnswer.offered(now)
    let picked = offered.first { $0.is(now.afterAnswer, in: now) }
    Picker(selection: Binding(get: { picked?.value ?? "" }, set: { pick([.afterAnswer: $0]) })) {
      ForEach(offered, id: \.value) { Text(verbatim: $0.title).tag($0.value) }
    } label: {
      Text(verbatim: Lines.macProgressAfter)
    } currentValueLabel: {
      FollowedValue(name: picked?.title ?? "", follows: form.follows(.afterAnswer))
    }
  }
}

/// A menu's value, in the Mac's own secondary label colour while it is followed: a small menu ignores the relative style.
private struct FollowedValue: View {
  let name: String
  let follows: Bool

  var body: some View {
    if follows { Text(verbatim: name).foregroundStyle(Color(nsColor: .secondaryLabelColor)) } else { Text(verbatim: name) }
  }
}

/// One chat over the rows. A change plays it once from where the change shows; Play plays it whole.
struct LivePreview: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @State private var run = ProgressRun()

  var body: some View {
    let now = form.choices
    VStack(spacing: 10) {
      PlayingPicture(choices: now, platform: platform, run: run).frame(height: pictureHeight)
      PlayButton { run.play() }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 4)
    .onChange(of: now) { old, new in run.play(from: old.with(.afterAnswer, new.afterAnswer) == new ? ProgressRun.start(.afterAnswer) : .started) }
    ForEach(ProgressScene.Setting.allCases, id: \.self) { ProgressPopUp(form: form, setting: $0) }
  }
}

/// Play, gone with Reduce Motion, where both pictures stand already.
struct PlayButton: View {
  let action: () -> Void
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    if !still {
      Button(action: action) { Label(Lines.macProgressPlay, systemImage: "play.fill") }.controlSize(.small)
    }
  }
}

/// The rows as they are, each with a button that opens a picture under it and plays what that row decides.
struct PlayRows: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @Environment(\.progressStage) private var stage
  @State private var open: ProgressScene.Setting?
  @State private var run = ProgressRun()

  var body: some View {
    let now = form.choices
    ForEach(ProgressScene.Setting.allCases, id: \.self) { s in
      VStack(spacing: 10) {
        HStack {
          ProgressPopUp(form: form, setting: s)
          Button {
            if open == s { open = nil } else { open = s; run.play(from: ProgressRun.start(s)) }
          } label: {
            Label(Lines.macProgressShowPicture, systemImage: open == s ? "chevron.up.circle" : "play.circle").labelStyle(.iconOnly).imageScale(.large)
          }
          .buttonStyle(.borderless)
          .help(Lines.macProgressShowPicture)
        }
        if open == s { PlayingPicture(choices: now, platform: platform, run: run).frame(height: pictureHeight) }
      }
    }
    .onChange(of: now) { if let open { run.play(from: ProgressRun.start(open)) } }
    .onAppear { open = stage.open }
  }
}

/// The rows as they are, each with a button that opens its choices as pictures, picked there.
struct PopoverRows: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @State private var open: ProgressScene.Setting?

  var body: some View {
    ForEach(ProgressScene.Setting.allCases, id: \.self) { s in
      HStack {
        ProgressPopUp(form: form, setting: s)
        Button { open = s } label: {
          Label(Lines.macProgressShowPicture, systemImage: "eye").labelStyle(.iconOnly)
        }
        .buttonStyle(.borderless)
        .help(Lines.macProgressShowPicture)
        .disabled(s == .detail && form.choices.emoji)
        .popover(isPresented: Binding(get: { open == s }, set: { if !$0, open == s { open = nil } }), arrowEdge: .trailing) {
          ChoicesPopover(form: form, setting: s, platform: platform)
        }
      }
    }
  }
}

struct ChoicesPopover: View {
  let form: ProgressForm
  let setting: ProgressScene.Setting
  let platform: ProgressScene.Platform

  var body: some View {
    let now = form.choices
    let values = form.values(setting)
    LazyVGrid(columns: Array(repeating: GridItem(.fixed(230), spacing: 10, alignment: .top), count: min(values.count, 3)), spacing: 12) {
      ForEach(values, id: \.value) { choice in
        let scene = ProgressScene(now.with(setting, choice.value), on: platform, at: setting == .afterAnswer ? .after : .working)
        PictureTile(title: choice.shown, picked: now[setting] == choice.value, spoken: scene.spoken, action: { form.pick(setting, choice.value) }) {
          ChatPicture(scene: scene).frame(height: pictureHeight + 20)
        }
      }
    }
    .padding(16)
    .disabled(form.busy)
  }
}

/// The rows as they are, and Compare, which opens the sheet.
struct Compare: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @State private var open = false

  var body: some View {
    ForEach(ProgressScene.Setting.allCases, id: \.self) { ProgressPopUp(form: form, setting: $0) }
    HStack {
      Spacer()
      Button { open = true } label: { Text(verbatim: Lines.macProgressCompare) }
    }
    .sheet(isPresented: $open) { CompareSheet(form: form, platform: platform) }
  }
}

/// The choices as they are beside others to try, both played in step; nothing applies until Use This.
struct CompareSheet: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform
  @Environment(\.dismiss) private var dismiss
  @State private var other = ProgressScene.Choices()
  @State private var run = ProgressRun()

  var body: some View {
    let now = form.choices
    VStack(spacing: 16) {
      HStack(alignment: .top, spacing: 20) {
        side(Lines.macProgressNow, now) { menu($0, .constant(now[$0])).disabled(true) }
        side(Lines.macProgressInstead, other) { s in
          menu(s, Binding(get: { other[s] }, set: { other[s] = $0; run.play(from: ProgressRun.start(s)) }))
        }
      }
      HStack {
        PlayButton { run.play() }.controlSize(.regular)
        Spacer()
        Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }.keyboardShortcut(.cancelAction)
        Button { form.pick(other); dismiss() } label: { Text(verbatim: Lines.macProgressUse) }
          .keyboardShortcut(.defaultAction)
          .disabled(other == now || form.busy)
      }
    }
    .padding(20)
    .frame(width: 780)
    // The other side opens on a different look, so the sheet compares from the start.
    .onAppear { other = now.detail == "trail" && !now.emoji ? ProgressScene.Choices() : ProgressStyle.detailed.choices }
  }

  private func menu(_ s: ProgressScene.Setting, _ value: Binding<String>) -> some View {
    Picker(selection: value) {
      ForEach(form.values(s), id: \.value) { Text(verbatim: $0.shown).tag($0.value) }
    } label: {
      Text(verbatim: form.title(s))
    }
  }

  private func side(_ title: String, _ choices: ProgressScene.Choices, @ViewBuilder row: @escaping (ProgressScene.Setting) -> some View) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(verbatim: title).font(.headline)
      PlayingPicture(choices: choices, platform: platform, run: run).frame(height: pictureHeight)
      Form {
        ForEach(ProgressScene.Setting.allCases, id: \.self) { s in row(s).disabled(s == .detail && choices.emoji) }
      }
      .formStyle(.columns)
    }
    .frame(maxWidth: .infinity)
  }
}
