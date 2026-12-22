import HubKit
import SwiftUI

// A drawing of a chat at one moment (PC10 PC11 PC12 PC17 PC26): the person's message, the status card or the emoji, and
// the reply, as Discord or Telegram shows them. Full, it reads as the chat does. As a tile, both messages are bars and
// only what the choice changes is in words, so it reads at a glance. One element for VoiceOver, which reads the card.

struct ChatPicture: View {
  let scene: ProgressScene
  var tile = false

  var body: some View {
    // A chat longer than its picture is cut off at the bottom, never moved.
    Color.clear.overlay(alignment: .topLeading) {
      Group {
        switch scene.platform {
        case .discord: Discord(scene: scene, tile: tile)
        case .telegram: Telegram(scene: scene, tile: tile)
        }
      }
      .padding(tile ? 9 : 12)
    }
    .background(scene.platform == .telegram ? AnyShapeStyle(Color.accentColor.opacity(0.08)) : AnyShapeStyle(.clear))
    .background(Color(nsColor: .textBackgroundColor))
    .clipShape(.rect(cornerRadius: 8))
    .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.separator) }
    .accessibilityElement(children: .ignore)
    .accessibilityAddTraits(.isImage)
    .accessibilityLabel(Text(verbatim: scene.spoken))
  }
}

/// A message left as bars in a tile, where its words are not the point.
private struct Bars: View {
  let widths: [CGFloat]

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(widths.enumerated()), id: \.offset) { _, w in Capsule().fill(.quaternary).frame(width: w, height: 5) }
    }
    .padding(.vertical, 2)
  }
}

private struct CardLines: View {
  let card: ProgressScene.Card
  let size: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      ForEach(Array(card.lines.enumerated()), id: \.offset) { _, l in
        Text(verbatim: l).font(.system(size: size)).monospacedDigit().lineLimit(1).truncationMode(.tail)
      }
    }
  }
}

/// Discord: a flat list, the agent's posts under one name, the card in small grey type with a red Stop under it.
private struct Discord: View {
  let scene: ProgressScene
  let tile: Bool

  var body: some View {
    let card = scene.card
    VStack(alignment: .leading, spacing: tile ? 6 : 10) {
      post(name: Lines.macSampleYou, symbol: "person.fill", tint: .indigo) {
        if tile { Bars(widths: [84]) } else { words(Lines.macSampleAsk) }
        if let emoji = scene.emoji {
          HStack(spacing: 4) {
            Text(verbatim: emoji)
            Text(verbatim: "1").foregroundStyle(.secondary)
          }
          .font(.system(size: tile ? 9 : 11))
          .padding(.horizontal, 6).padding(.vertical, 2)
          .background(Color.accentColor.opacity(0.14), in: .rect(cornerRadius: 6))
          .transition(.opacity)
        }
      }
      if card != nil || scene.replied {
        post(name: Lines.macSampleAgent, symbol: "sparkle", tint: .teal) {
          if let card, !scene.cardBelow { small(card) }
          if scene.replied {
            if tile { Bars(widths: [118, 70]) } else { words(Lines.macSampleReply) }
          }
          if let card, scene.cardBelow { small(card) }
        }
        .transition(.opacity)
      }
      if !tile {
        Spacer(minLength: 0)
        Text(verbatim: Lines.macSampleTyping).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
          .opacity(scene.typing ? 1 : 0)
      }
    }
  }

  @ViewBuilder private func small(_ card: ProgressScene.Card) -> some View {
    CardLines(card: card, size: tile ? 9 : 11).foregroundStyle(.secondary)
    if card.stop {
      Text(verbatim: scene.stopTitle)
        .font(.system(size: tile ? 8 : 11, weight: .medium)).foregroundStyle(.white)
        .padding(.horizontal, tile ? 6 : 10).padding(.vertical, tile ? 1.5 : 3)
        .background(Color(red: 0.82, green: 0.22, blue: 0.24), in: .rect(cornerRadius: tile ? 3 : 5))
        .padding(.top, 1)
    }
  }

  private func words(_ text: String) -> some View {
    Text(verbatim: text).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private func post(name: String, symbol: String, tint: Color, @ViewBuilder _ inner: () -> some View) -> some View {
    if tile {
      VStack(alignment: .leading, spacing: 4) { inner() }
    } else {
      HStack(alignment: .top, spacing: 8) {
        Image(systemName: symbol).font(.system(size: 12)).foregroundStyle(.white)
          .frame(width: 26, height: 26).background(tint.gradient, in: .circle)
        VStack(alignment: .leading, spacing: 3) {
          Text(verbatim: name).font(.system(size: 12, weight: .semibold))
          inner()
        }
      }
    }
  }
}

/// Telegram: bubbles, the person's on the trailing side, the card in italics with Stop as a button under its bubble,
/// the emoji a message of its own.
private struct Telegram: View {
  let scene: ProgressScene
  let tile: Bool

  var body: some View {
    let card = scene.card
    VStack(alignment: .leading, spacing: tile ? 4 : 6) {
      if !tile {
        VStack(spacing: 0) {
          Text(verbatim: Lines.macSampleAgent).font(.system(size: 12, weight: .semibold))
          Text(verbatim: Lines.macSampleTypingShort).font(.system(size: 10)).foregroundStyle(.tint).opacity(scene.typing ? 1 : 0)
        }
        .frame(maxWidth: .infinity)
      }
      bubble(mine: true) {
        if tile { Bars(widths: [70]) } else { words(Lines.macSampleAsk) }
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
      if let emoji = scene.emoji {
        bubble { Text(verbatim: emoji).font(.system(size: tile ? 10 : 13)) }.transition(.opacity)
      }
      if let card, !scene.cardBelow { italic(card) }
      if scene.replied {
        bubble { if tile { Bars(widths: [104, 62]) } else { words(Lines.macSampleReply) } }.transition(.opacity)
      }
      if let card, scene.cardBelow { italic(card) }
      if !tile { Spacer(minLength: 0) }
    }
  }

  @ViewBuilder private func italic(_ card: ProgressScene.Card) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      bubble { CardLines(card: card, size: tile ? 9 : 11.5).italic() }
      if card.stop {
        Text(verbatim: scene.stopTitle).font(.system(size: tile ? 8 : 11, weight: .medium))
          .frame(width: tile ? 60 : 130).padding(.vertical, tile ? 1.5 : 4)
          .background(Color(red: 0.45, green: 0.55, blue: 0.68).opacity(0.35), in: .rect(cornerRadius: tile ? 4 : 7))
      }
    }
    .transition(.opacity)
  }

  private func words(_ text: String) -> some View {
    Text(verbatim: text).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
  }

  private func bubble(mine: Bool = false, @ViewBuilder _ inner: () -> some View) -> some View {
    inner()
      .padding(.horizontal, tile ? 6 : 9).padding(.vertical, tile ? 3 : 5)
      .background(mine ? AnyShapeStyle(Color.green.opacity(0.22)) : AnyShapeStyle(Color(nsColor: .controlBackgroundColor)), in: .rect(cornerRadius: tile ? 6 : 10))
      .overlay { if !mine { RoundedRectangle(cornerRadius: tile ? 6 : 10).strokeBorder(.separator.opacity(0.6)) } }
  }
}

// MARK: - Playing

/// What pictures of the views ask of a playing picture, which nothing else sets: to play as it appears, or to stand at
/// a moment, and to show what a press would open.
struct ProgressStage {
  var plays = false
  var moment: ProgressScene.Moment?
  var open: ProgressScene.Setting?
}

extension EnvironmentValues {
  @Entry var progressStage = ProgressStage()
}

/// One play of the picture: a new one starts it again, from the moment that shows what changed.
struct ProgressRun: Hashable {
  var count = 0
  var from = ProgressScene.Moment.sent
  mutating func play(from: ProgressScene.Moment = .sent) { count += 1; self.from = from }
  /// The moment from which a changed setting shows.
  static func start(_ s: ProgressScene.Setting) -> ProgressScene.Moment { s == .afterAnswer ? .writing : .started }
}

/// The chat played through once, about six seconds, then still at how it stays. At rest it shows the work. With Reduce
/// Motion it never plays: the work and what stays stand side by side. Its task ends with the view, so nothing runs
/// while it is off screen.
struct PlayingPicture: View {
  /// One chat on its own is as wide as a chat window's column, in the middle of its row.
  static let width: CGFloat = 400
  let choices: ProgressScene.Choices
  let platform: ProgressScene.Platform
  let run: ProgressRun
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.progressStage) private var stage
  @State private var moment = ProgressScene.Moment.working

  var body: some View {
    if still {
      StillPair(choices: choices, platform: platform)
    } else {
      ChatPicture(scene: ProgressScene(choices, on: platform, at: moment))
        .frame(maxWidth: Self.width)
        .task(id: run) {
          if let at = stage.moment { moment = at; return }
          guard run.count > 0 || stage.plays else { return }
          for m in ProgressScene.Moment.allCases where m >= run.from {
            withAnimation(.easeOut(duration: 0.25)) { moment = m }
            guard (try? await Task.sleep(for: .seconds(m.hold))) != nil else { return }
          }
        }
    }
  }
}

/// The work, and what stays, side by side, each under its name.
struct StillPair: View {
  let choices: ProgressScene.Choices
  let platform: ProgressScene.Platform
  var tile = false

  var body: some View {
    HStack(spacing: 10) {
      ForEach([ProgressScene.Moment.working, .after], id: \.self) { m in
        VStack(alignment: .leading, spacing: 4) {
          Text(verbatim: m.title).font(.caption).foregroundStyle(.secondary)
          ChatPicture(scene: ProgressScene(choices, on: platform, at: m), tile: tile)
        }
      }
    }
  }
}
