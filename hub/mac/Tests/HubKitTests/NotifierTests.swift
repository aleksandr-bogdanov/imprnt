import Foundation
import Testing
@testable import HubKit

// What notifies, once, and what is taken out again (MA16 MA17 MA18 MA19).
@Suite("Notifier") struct NotifierTests {
  func summary(_ name: String = "summary") throws -> Summary { try JSONDecoder().decode(Summary.self, from: Fixtures.data(name)) }

  @Test func theFirstLookIsSilent() throws {
    let s = try summary()
    let first = Notifier.look(s, seen: Seen())
    #expect(first.post.isEmpty && first.remove.isEmpty)
    #expect(first.seen.looked)
    #expect(first.seen.identities.count == s.waiting)
    let again = Notifier.look(s, seen: first.seen)
    #expect(again.post.isEmpty)
  }

  // A warning is named by its title, with its state and any step below (MA16).
  @Test func aWarningIsNamedByItsTitle() throws {
    let s = try summary()
    let all = Notifier.waiting(s)
    let stranger = s.warnings.first { $0.kind == "stranger" }!
    let posted = all.first { $0.identity == "w:" + stranger.key }!
    #expect(posted.title == stranger.title && posted.title != stranger.what)
    #expect(posted.body == stranger.value! + "\n" + stranger.step!)
    let plain = s.warnings.first { $0.waits && $0.value != nil && $0.step == nil }!
    #expect(all.first { $0.identity == "w:" + plain.key }?.body == plain.value)
  }

  @Test func aNewThingNotifiesOnceAndAGoneOneIsTakenOut() throws {
    let s = try summary()
    var older = s
    older.warnings = s.warnings.filter { !$0.waits || $0.key != s.warnings.first(where: \.waits)!.key }
    let first = Notifier.look(older, seen: Seen())
    let second = Notifier.look(s, seen: first.seen)
    #expect(second.post.map(\.identity) == ["w:" + s.warnings.first(where: \.waits)!.key])
    let third = Notifier.look(older, seen: second.seen)
    #expect(third.post.isEmpty)
    #expect(third.remove == ["w:" + s.warnings.first(where: \.waits)!.key])
    // Gone and come back: it notifies again.
    #expect(Notifier.look(s, seen: third.seen).post.count == 1)
  }

  @Test func aSummaryReadInPartForgetsNothing() throws {
    let s = try summary()
    let first = Notifier.look(s, seen: Seen())
    let partial = try summary("summary-incomplete")
    let r = Notifier.look(partial, seen: first.seen)
    #expect(r.remove.isEmpty)
    #expect(r.seen.identities.isSuperset(of: first.seen.identities))
    // A partial first look is no first look.
    #expect(!Notifier.look(partial, seen: Seen()).seen.looked)
  }

  @Test func onlyWhatWaitsNotifies() throws {
    let s = try summary()
    let all = Notifier.waiting(s)
    #expect(!all.contains { n in s.warnings.contains { !$0.waits && "w:" + $0.key == n.identity } })
    #expect(all.contains { $0.identity.hasPrefix("a:join:") })
    #expect(all.allSatisfy { $0.presses.count <= 3 && $0.presses.allSatisfy { $0.confirm == nil } })
    let join = all.first { $0.identity.hasPrefix("a:join:") }!
    #expect(join.presses.contains { $0.path == "/machines/yes" && $0.fields["name"]?.isEmpty == false })
  }

  @Test func settingsChooseWhatNotifies() throws {
    let s = try summary()
    let empty = Seen.looked()
    #expect(Notifier.look(s, seen: empty, wanted: Wanted(warnings: false, questions: true)).post.allSatisfy { $0.kind == .ask })
    #expect(Notifier.look(s, seen: empty, wanted: Wanted(warnings: true, questions: false)).post.allSatisfy { $0.kind != .ask })
  }

  @Test func reachabilityNotifiesGoneAndBackOnce() {
    var r = Reachability()
    let t0 = Date(timeIntervalSince1970: 0)
    #expect(r.answered(false, at: t0) == nil)
    #expect(r.answered(false, at: t0.addingTimeInterval(9 * 60)) == nil)
    #expect(r.answered(false, at: t0.addingTimeInterval(10 * 60)) == .gone)
    #expect(r.answered(false, at: t0.addingTimeInterval(30 * 60)) == nil)
    #expect(r.answered(true, at: t0.addingTimeInterval(31 * 60)) == .back)
    #expect(r.answered(true, at: t0.addingTimeInterval(32 * 60)) == nil)
    // A short gap says nothing at all.
    #expect(r.answered(false, at: t0.addingTimeInterval(40 * 60)) == nil)
    #expect(r.answered(true, at: t0.addingTimeInterval(41 * 60)) == nil)
  }
}

extension Seen {
  static func looked() -> Seen { var s = Seen(); s.looked = true; return s }
}
