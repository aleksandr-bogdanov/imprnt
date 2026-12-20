import Foundation

// Which notifications a summary brings (MA16 MA17 MA18 MA19), decided apart from the Mac's notification centre so it
// can be tested. Each thing that waits has one identity: `w:<key>` a warning that offers a press or a step for a person,
// `a:<id>` a question waiting for a yes, `c:<id>` a cut-off turn. An identity notifies the first time it is seen, and
// again only after it has gone and come back.

public struct HubNotification: Sendable, Hashable {
  public enum Kind: String, Sendable, Codable { case warning, ask, cutOff }
  public var identity: String
  public var kind: Kind
  public var title: String
  public var body: String
  /// The presses it carries: those that need no field and no yes, at most three (MA18).
  public var presses: [Action]
  /// The Board page the notification opens at.
  public var path: String
}

/// What the app remembers of one Board between restarts (MA17).
public struct Seen: Codable, Sendable, Hashable {
  public var identities: Set<String> = []
  /// Whether the app has had its first whole look at this Board, which notifies nothing.
  public var looked = false
  public init() {}
}

public struct Wanted: Sendable, Hashable {
  public var warnings = true
  public var questions = true
  public init(warnings: Bool = true, questions: Bool = true) { self.warnings = warnings; self.questions = questions }
}

public enum Notifier {
  /// Everything in a summary that waits for someone, as notifications.
  public static func waiting(_ s: Summary) -> [HubNotification] {
    var out: [HubNotification] = []
    for w in s.warnings where w.waits {
      // Named by its title, its state and any step below; a warning without a short state keeps its todo (MA16).
      let body = w.value.map { ([$0] + [w.step].compactMap { $0 }).joined(separator: "\n") } ?? w.todo
      out.append(HubNotification(identity: "w:\(w.key)", kind: .warning, title: w.title, body: body, presses: presses(w.controls), path: "/"))
    }
    for a in s.asks {
      out.append(HubNotification(identity: "a:\(a.id)", kind: .ask, title: a.title, body: ([a.subtitle].compactMap { $0 } + a.lines).joined(separator: "\n"), presses: presses(a.controls), path: "/"))
    }
    for c in s.cutOff {
      let link = c.controls.compactMap { if case .link(let l) = $0 { l } else { nil } }.first
      out.append(HubNotification(identity: "c:\(c.id)", kind: .cutOff, title: c.title, body: ([c.subtitle].compactMap { $0 } + c.lines).joined(separator: "\n"), presses: presses(c.controls), path: link?.path ?? "/"))
    }
    return out
  }

  /// The presses a notification may carry: no field to fill, no yes to ask (MA18).
  static func presses(_ controls: [Control]) -> [Action] {
    Array(controls.compactMap(\.action).filter { $0.confirm == nil }.prefix(3))
  }

  /// One look at a summary: what to post, which identities to take out of HubNotification Centre, and what to remember.
  /// The first whole look posts nothing. A summary the Board could not read whole forgets nothing (MA17).
  public static func look(_ s: Summary, seen: Seen, wanted: Wanted = Wanted()) -> (post: [HubNotification], remove: [String], seen: Seen) {
    let now = waiting(s)
    let ids = Set(now.map(\.identity))
    var next = seen
    var post: [HubNotification] = []
    var remove: [String] = []
    if seen.looked {
      post = now.filter { !seen.identities.contains($0.identity) && (($0.kind == .ask) ? wanted.questions : wanted.warnings) }
    }
    if s.complete {
      remove = seen.identities.subtracting(ids).sorted()
      next.identities = ids
      next.looked = true
    } else {
      next.identities.formUnion(ids)
    }
    return (post, remove, next)
  }
}

/// The Board's reachability over time (MA19): notified once after ten minutes without an answer, and once when it
/// answers again after that.
public struct Reachability: Sendable, Hashable {
  public enum Said: Sendable, Hashable { case gone, back }
  public static let after: TimeInterval = 10 * 60
  public var silentSince: Date?
  public var saidGone = false
  public init() {}

  public mutating func answered(_ ok: Bool, at now: Date) -> Said? {
    if ok {
      defer { silentSince = nil; saidGone = false }
      return saidGone ? .back : nil
    }
    if silentSince == nil { silentSince = now }
    if !saidGone, let since = silentSince, now.timeIntervalSince(since) >= Self.after {
      saidGone = true
      return .gone
    }
    return nil
  }
}
