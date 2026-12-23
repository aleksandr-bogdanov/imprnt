import Foundation

// One moment of an example message in a chat, under one set of the choices of Progress in chat (PC12 PC17): what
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

  /// The two settings, by the names the Board's forms give them.
  public enum Setting: String, CaseIterable, Sendable { case detail, afterAnswer }

  public struct Choices: Hashable, Sendable {
    public var detail, afterAnswer: String
    public init(detail: String = "actions", afterAnswer: String = "line") { self.detail = detail; self.afterAnswer = afterAnswer }
    public subscript(_ s: Setting) -> String {
      get { s == .detail ? detail : afterAnswer }
      set { if s == .detail { detail = newValue } else { afterAnswer = newValue } }
    }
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

  public var card: Card? {
    Self.said[([choices.detail, moment.key] + (moment == .after ? [choices.afterAnswer] : [])).joined(separator: "/")]
  }
  public var typing: Bool { moment < .replied }
  public var replied: Bool { moment >= .replied }
  public var stopTitle: String { Self.stop }

  /// What the choice in force shows at this moment, in the chat's own words, a line each.
  public var lines: [String] { card?.lines ?? [Lines.macProgressNothing] }
}

/// The two questions of Progress in chat, each a stretch of the example reply: what shows while the agent works, and
/// what stays after the reply.
public enum ProgressPart: CaseIterable, Sendable, Identifiable {
  case working, after
  public var id: Self { self }
  public var title: String { self == .working ? Lines.macProgressDuring : Lines.macProgressAfter }
  /// The moment that shows its answer standing still.
  public var still: ProgressScene.Moment { self == .working ? .third : .after }
  /// The moment from which a changed answer shows.
  public var start: ProgressScene.Moment { self == .working ? .started : .writing }
  public var setting: ProgressScene.Setting { self == .working ? .detail : .afterAnswer }

  /// The part in words, for VoiceOver.
  public func spoken(_ c: ProgressScene.Choices) -> String {
    title + ": " + ProgressScene(c, on: .discord, at: still).lines.joined(separator: ", ")
  }
}
