import Foundation

// One moment of an example message in a chat, under one set of the choices of Progress in chat (PC10 PC12 PC17): what
// the picture of a chat draws. The card's words are the Hub's own, generated into ProgressSaid.swift; here is only
// what stands around the card on each platform, and when.

public struct ProgressScene: Hashable, Sendable {
  public enum Platform: String, CaseIterable, Sendable, Identifiable {
    case discord, telegram
    public var id: String { rawValue }
    public var title: String { self == .discord ? Lines.macDiscord : Lines.macTelegram }
  }

  /// The moments a chat changes, in their order; `after` is how it stays.
  public enum Moment: Int, CaseIterable, Sendable, Comparable {
    case sent, started, first, second, third, writing, replied, after
    public static func < (a: Moment, b: Moment) -> Bool { a.rawValue < b.rawValue }
    /// How long a playing picture stays on it, in seconds: about seven until the last, where it stops.
    public var hold: Double {
      switch self {
      case .sent, .started, .writing: 0.7
      case .first, .second, .third: 1.2
      case .replied: 0.9
      case .after: 0
      }
    }
    public var part: ProgressPart { self < .replied ? .working : .after }
    fileprivate var key: String { String(describing: self) }
  }

  /// The three settings, by the names the Board's forms give them.
  public enum Setting: String, CaseIterable, Sendable { case whileWorking, detail, afterAnswer }

  public struct Choices: Hashable, Sendable {
    public var whileWorking, detail, afterAnswer: String
    public init(whileWorking: String = "card", detail: String = "actions", afterAnswer: String = "keep") {
      self.whileWorking = whileWorking; self.detail = detail; self.afterAnswer = afterAnswer
    }
    public subscript(_ s: Setting) -> String {
      get { switch s { case .whileWorking: whileWorking; case .detail: detail; case .afterAnswer: afterAnswer } }
      set { switch s { case .whileWorking: whileWorking = newValue; case .detail: detail = newValue; case .afterAnswer: afterAnswer = newValue } }
    }
    public var emoji: Bool { whileWorking == "reaction" }
  }

  public struct Card: Hashable, Sendable {
    public let lines: [String]
    public let stop: Bool
  }

  public var choices: Choices
  public var platform: Platform
  public var moment: Moment
  public init(_ choices: Choices, on platform: Platform, at moment: Moment) {
    self.choices = choices; self.platform = platform; self.moment = moment
  }

  /// What stays is a choice of its own, whatever showed while the agent worked: nothing, the done line, or every step.
  public var card: Card? {
    moment == .after ? Self.said["card/trail/after/" + choices.afterAnswer] : Self.said[[choices.whileWorking, choices.detail, moment.key].joined(separator: "/")]
  }
  /// With an emoji the first line the Hub posts comes once the reply has landed, so it stands under it.
  public var cardBelow: Bool { choices.emoji }
  /// The emoji while the Hub works: a reaction on Discord, a message of its own on Telegram (PC11).
  public var emoji: String? { choices.emoji && moment >= .started && moment < .after ? Self.hourglass : nil }
  public var typing: Bool { moment < .replied }
  public var replied: Bool { moment >= .replied }
  public var stopTitle: String { Self.stop }

  /// What the choice in force shows at this moment, in the chat's own words, a line each.
  public var lines: [String] {
    let shown = (emoji.map { [$0] } ?? []) + (card?.lines ?? [])
    return shown.isEmpty ? [Lines.macProgressNothing] : shown
  }
}

/// The two questions of Progress in chat, each a stretch of the example reply: what shows while the agent works, an
/// emoji or the card at one of its levels of detail, and what stays after the reply. A level means nothing without the
/// card, so it is no question of its own.
public enum ProgressPart: CaseIterable, Sendable, Identifiable {
  case working, after
  public var id: Self { self }
  public var title: String { self == .working ? Lines.macProgressDuring : Lines.macProgressAfter }
  /// The moment that shows its answer standing still.
  public var still: ProgressScene.Moment { self == .working ? .third : .after }
  /// The moment from which a changed answer shows.
  public var start: ProgressScene.Moment { self == .working ? .started : .writing }
  public var settings: [ProgressScene.Setting] { self == .working ? [.whileWorking, .detail] : [.afterAnswer] }

  public func answer(_ c: ProgressScene.Choices) -> String { self == .after ? c.afterAnswer : c.emoji ? "reaction" : c.detail }

  /// The answers worth offering, given the levels the Board has: not the time alone, and the engine's raw events only
  /// where they are asked for. One already chosen is offered whatever it is, so it is seen and kept.
  public func offered(_ details: [String], now: ProgressScene.Choices, raw: Bool) -> [String] {
    switch self {
    case .working: ["reaction"] + details.filter { ($0 != "off" && ($0 != "everything" || raw)) || $0 == answer(now) }
    case .after: ["remove", "line", "keep"]
    }
  }

  /// What picking it sets: an emoji leaves the level as it was, for the day the card comes back.
  public func set(_ value: String) -> [ProgressScene.Setting: String] {
    switch self {
    case .working: value == "reaction" ? [.whileWorking: value] : [.whileWorking: "card", .detail: value]
    case .after: [.afterAnswer: value]
    }
  }

  /// The part in words, for VoiceOver.
  public func spoken(_ c: ProgressScene.Choices) -> String {
    title + ": " + ProgressScene(c, on: .discord, at: still).lines.joined(separator: ", ")
  }
}
