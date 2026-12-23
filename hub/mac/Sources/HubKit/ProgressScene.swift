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
    /// The step of the example a still picture of the work shows.
    public static let working = Moment.third
    /// How long a playing picture stays on it, in seconds: about eight for a whole reply.
    public var hold: Double {
      switch self {
      case .sent, .started, .writing: 0.7
      case .first, .second, .third: 1.1
      case .replied: 0.9
      case .after: 1.6
      }
    }
    public var title: String {
      switch self {
      case .sent: Lines.macProgressBefore
      case .started, .first, .second, .third, .writing: Lines.macProgressDuring
      case .replied: Lines.macProgressReply
      case .after: Lines.macProgressAfter
      }
    }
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
    public func with(_ s: Setting, _ value: String) -> Choices { var c = self; c[s] = value; return c }

    public var emoji: Bool { whileWorking == "reaction" }
    /// Whether keeping the card leaves more than its one line.
    public var keepsMore: Bool { ProgressScene.card(with(.afterAnswer, "keep"), .after) != ProgressScene.card(with(.afterAnswer, "line"), .after) }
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

  static func card(_ c: Choices, _ m: Moment) -> Card? {
    said[[c.whileWorking, c.detail, m.key].joined(separator: "/") + (m == .after ? "/" + c.afterAnswer : "")]
  }

  public var card: Card? { Self.card(choices, moment) }
  /// With an emoji the first line the Hub posts comes once the reply has landed, so it stands under it.
  public var cardBelow: Bool { choices.emoji }
  /// The emoji while the Hub works: a reaction on Discord, a message of its own on Telegram (PC11).
  public var emoji: String? { choices.emoji && moment >= .started && moment < .after ? Self.hourglass : nil }
  public var typing: Bool { moment < .replied }
  public var replied: Bool { moment >= .replied }
  public var stopTitle: String { Self.stop }

  /// The picture in words, for VoiceOver.
  public var spoken: String {
    let shown = [emoji, card.map { $0.lines.joined(separator: ", ") }].compactMap { $0 }
    return moment.title + ": " + (shown.isEmpty ? (moment == .after ? Lines.macProgressNothing : Lines.macSampleTyping) : shown.joined(separator: ", "))
  }
}

/// The three choices as two questions: what shows while the agent works, an emoji or the card at one of its levels of
/// detail, and what stays after the reply. A level means nothing without the card, so it is no question of its own.
public enum ProgressAnswer {
  public static let emoji = "reaction"
  public static func working(_ c: ProgressScene.Choices) -> String { c.emoji ? emoji : c.detail }
  /// The answers worth offering among those the Board has: not the time alone, and the engine's raw events only where
  /// they are asked for. One already chosen is offered whatever it is, so it is seen and kept.
  public static func offered(_ details: [String], now: ProgressScene.Choices, raw: Bool) -> [String] {
    details.filter { ($0 != "off" && ($0 != "everything" || raw)) || $0 == working(now) }
  }
  /// What picking it sets: an emoji leaves the level as it was, for the day the card comes back.
  public static func set(working value: String) -> [ProgressScene.Setting: String] {
    value == emoji ? [.whileWorking: "reaction"] : [.whileWorking: "card", .detail: value]
  }
}

/// The example reply as a short film in two parts, each decided by one question and with one moment that shows its
/// answer standing still.
public enum ProgressPart: CaseIterable, Sendable, Identifiable {
  case working, after
  public var id: Self { self }
  public var title: String { self == .working ? Lines.macProgressDuring : Lines.macProgressAfter }
  public var still: ProgressScene.Moment { self == .working ? .working : .after }
  public var moments: [ProgressScene.Moment] { ProgressScene.Moment.allCases.filter { ($0 >= .replied) == (self == .after) } }
  /// How much of the part has passed, from 0 to 1, that many seconds into the film.
  public func filled(at seconds: Double) -> Double {
    let start = ProgressScene.Moment.film(until: moments[0])
    return min(max((seconds - start) / (moments.reduce(0) { $0 + $1.hold }), 0), 1)
  }
}

extension ProgressScene.Moment {
  /// The seconds of film before it.
  public static func film(until m: Self) -> Double { allCases.filter { $0 < m }.reduce(0) { $0 + $1.hold } }
  /// The seconds of film once it has passed.
  public var end: Double { Self.film(until: self) + hold }
}

/// A named look, all three choices at once.
public enum ProgressStyle: String, CaseIterable, Sendable, Identifiable {
  case quiet, standard, detailed
  public var id: String { rawValue }
  public var choices: ProgressScene.Choices {
    switch self {
    case .quiet: .init(whileWorking: "reaction", afterAnswer: "remove")
    case .standard: .init()
    case .detailed: .init(detail: "trail")
    }
  }
  public var title: String {
    switch self {
    case .quiet: Lines.macProgressQuiet
    case .standard: Lines.macProgressStandard
    case .detailed: Lines.macProgressDetailed
    }
  }
  /// The style the choices are, whatever a level an emoji hides, or a kept card's one line called one line.
  public static func of(_ c: ProgressScene.Choices) -> ProgressStyle? {
    allCases.first { s in
      ProgressAnswer.working(s.choices) == ProgressAnswer.working(c)
        && ProgressScene.card(s.choices, .after) == ProgressScene.card(c, .after)
    }
  }
}
