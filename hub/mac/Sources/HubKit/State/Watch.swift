import Foundation

// What the app does on its own, without a person's press: it reads the summary for the menu bar and the notifications,
// and reads the shown view again. Both get only a `BoardReading`, which has no press, so nothing the app does by itself
// can change the Hub (MA06 BD65).

public struct Looked: Sendable {
  public var summary: Summary?
  public var outage: Outage?
  public var post: [HubNotification] = []
  public var remove: [String] = []
  public var reach: Reachability.Said?
  public var seen: Seen
}

public enum Watch {
  /// One look at the Board: its summary, what it notifies, and whether it stopped or started answering.
  public static func look(_ reader: any BoardReading, seen: Seen, reach: inout Reachability, wanted: Wanted, now: Date) async -> Looked {
    switch await reader.summary() {
    case .ok(let summary):
      let said = reach.answered(true, at: now)
      let r = Notifier.look(summary, seen: seen, wanted: wanted)
      return Looked(summary: summary, post: r.post, remove: r.remove, reach: said, seen: r.seen)
    case .failed(let outage):
      // Only a Board that does not answer at all is silent; an older Board, or an address that answers as something
      // else, answers, and the window says why (MA07).
      let said: Reachability.Said?
      if case .unreachable = outage { said = reach.answered(false, at: now) } else { said = reach.answered(true, at: now) }
      return Looked(outage: outage, reach: said, seen: seen)
    case .cancelled:
      return Looked(reach: nil, seen: seen)
    }
  }

  /// A view read again: marked so, so it starts nothing on the Hub (BD65).
  public static func again(_ reader: any BoardReading, _ path: String) async -> Read<Answer> {
    await reader.read(path, refresh: true)
  }
}
