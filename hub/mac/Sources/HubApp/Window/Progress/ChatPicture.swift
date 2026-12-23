import HubKit
import SwiftUI

// A drawing of a chat at one moment (PC10 PC11 PC12 PC17 PC26): the person's message, the status card or the emoji, and
// the reply, as Discord or Telegram shows them. Drawn by hand, as no control of the Mac shows another app's messages.

struct ChatPicture: View {
  let choices: ProgressScene.Choices
  let platform: ProgressScene.Platform
  let moment: ProgressScene.Moment
  /// Whether it is one of a film's moments, all as tall as the tallest, so nothing around it moves while it plays.
  var plays = false

  var body: some View {
    ZStack { ForEach(plays ? ProgressScene.Moment.allCases : [moment], id: \.self) { chat($0) } }
      .hidden()
      .overlay(alignment: .topLeading) { chat(moment) }
      .padding(12)
      .background(platform == .telegram ? AnyShapeStyle(Color.accentColor.opacity(0.08)) : AnyShapeStyle(.clear))
      .background(Color(nsColor: .textBackgroundColor))
      .clipShape(.rect(cornerRadius: 8))
      .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.separator) }
  }

  @ViewBuilder private func chat(_ m: ProgressScene.Moment) -> some View {
    let scene = ProgressScene(choices, on: platform, at: m)
    Group {
      switch platform {
      case .discord: Discord(scene: scene)
      case .telegram: Telegram(scene: scene)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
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

  var body: some View {
    let card = scene.card
    VStack(alignment: .leading, spacing: 10) {
      post(name: Lines.macSampleYou, symbol: "person.fill", tint: .indigo) {
        words(Lines.macSampleAsk)
        if let emoji = scene.emoji {
          HStack(spacing: 4) {
            Text(verbatim: emoji)
            Text(verbatim: "1").foregroundStyle(.secondary)
          }
          .font(.system(size: 11))
          .padding(.horizontal, 6).padding(.vertical, 2)
          .background(Color.accentColor.opacity(0.14), in: .rect(cornerRadius: 6))
        }
      }
      if card != nil || scene.replied {
        post(name: Lines.macSampleAgent, symbol: "sparkle", tint: .teal) {
          if let card, !scene.cardBelow { small(card) }
          if scene.replied { words(Lines.macSampleReply) }
          if let card, scene.cardBelow { small(card) }
        }
      }
      Spacer(minLength: 0)
      Text(verbatim: Lines.macSampleTyping).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
        .opacity(scene.typing ? 1 : 0)
    }
  }

  @ViewBuilder private func small(_ card: ProgressScene.Card) -> some View {
    CardLines(card: card, size: 11).foregroundStyle(.secondary)
    if card.stop {
      Text(verbatim: scene.stopTitle)
        .font(.system(size: 11, weight: .medium)).foregroundStyle(.white)
        .padding(.horizontal, 10).padding(.vertical, 3)
        .background(Color(red: 0.82, green: 0.22, blue: 0.24), in: .rect(cornerRadius: 5))
        .padding(.top, 1)
    }
  }

  private func words(_ text: String) -> some View {
    Text(verbatim: text).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
  }

  private func post(name: String, symbol: String, tint: Color, @ViewBuilder _ inner: () -> some View) -> some View {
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

/// Telegram: bubbles, the person's on the trailing side, the card in italics with Stop as a button under its bubble,
/// the emoji a message of its own.
private struct Telegram: View {
  let scene: ProgressScene

  var body: some View {
    let card = scene.card
    VStack(alignment: .leading, spacing: 6) {
      VStack(spacing: 0) {
        Text(verbatim: Lines.macSampleAgent).font(.system(size: 12, weight: .semibold))
        Text(verbatim: Lines.macSampleTypingShort).font(.system(size: 10)).foregroundStyle(.tint).opacity(scene.typing ? 1 : 0)
      }
      .frame(maxWidth: .infinity)
      bubble(mine: true) { words(Lines.macSampleAsk) }.frame(maxWidth: .infinity, alignment: .trailing)
      if let emoji = scene.emoji {
        bubble { Text(verbatim: emoji).font(.system(size: 13)) }
      }
      if let card, !scene.cardBelow { italic(card) }
      if scene.replied {
        bubble { words(Lines.macSampleReply) }
      }
      if let card, scene.cardBelow { italic(card) }
    }
  }

  @ViewBuilder private func italic(_ card: ProgressScene.Card) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      bubble { CardLines(card: card, size: 11.5).italic() }
      if card.stop {
        Text(verbatim: scene.stopTitle).font(.system(size: 11, weight: .medium))
          .frame(width: 130).padding(.vertical, 4)
          .background(Color(red: 0.45, green: 0.55, blue: 0.68).opacity(0.35), in: .rect(cornerRadius: 7))
      }
    }
  }

  private func words(_ text: String) -> some View {
    Text(verbatim: text).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true)
  }

  private func bubble(mine: Bool = false, @ViewBuilder _ inner: () -> some View) -> some View {
    inner()
      .padding(.horizontal, 9).padding(.vertical, 5)
      .background(mine ? AnyShapeStyle(Color.green.opacity(0.22)) : AnyShapeStyle(Color(nsColor: .controlBackgroundColor)), in: .rect(cornerRadius: 10))
      .overlay { if !mine { RoundedRectangle(cornerRadius: 10).strokeBorder(.separator.opacity(0.6)) } }
  }
}
