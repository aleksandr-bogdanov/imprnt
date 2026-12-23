import Testing
@testable import HubKit

@Suite("Progress") struct ProgressTests {
  typealias Choices = ProgressScene.Choices
  static let details = ["off", "actions", "full", "trail", "everything"]

  @Test func everyCardHasWordsAndTheWorkingOneAStop() {
    for detail in Self.details {
      for moment in ProgressScene.Moment.allCases where moment >= .started {
        let card = ProgressScene(Choices(detail: detail), on: .discord, at: moment).card
        #expect(card?.lines.isEmpty == false)
        #expect(card?.stop == (moment < .replied))
      }
    }
  }

  @Test func anEmojiShowsNoCardUntilTheReplyAndTheLineStandsUnderIt() {
    for detail in Self.details {
      let c = Choices(whileWorking: "reaction", detail: detail)
      let working = ProgressScene(c, on: .telegram, at: .working), after = ProgressScene(c, on: .telegram, at: .after)
      #expect(working.card == nil && working.emoji != nil)
      #expect(after.emoji == nil && after.card?.lines.count == 1 && after.cardBelow)
      #expect(ProgressScene(c.with(.afterAnswer, "remove"), on: .telegram, at: .after).card == nil)
    }
  }

  @Test func aKeptCardIsMoreThanOneLineOnlyWhereItHasMoreToKeep() {
    #expect(Self.details.map { Choices(detail: $0).keepsMore } == [false, false, true, true, true])
    #expect(Self.details.allSatisfy { !Choices(whileWorking: "reaction", detail: $0).keepsMore })
  }

  @Test func twoQuestionsSetTheSettingsTheyStandFor() {
    #expect(ProgressAnswer.set(working: "reaction") == [.whileWorking: "reaction"])
    #expect(ProgressAnswer.set(working: "trail") == [.whileWorking: "card", .detail: "trail"])
    #expect(ProgressAnswer.working(Choices(whileWorking: "reaction", detail: "full")) == "reaction")
  }

  @Test func theWorkOffersFourAnswersAndKeepsOneAlreadyChosen() {
    let offered = { (c: Choices, raw: Bool) in ProgressAnswer.offered(Self.details, now: c, raw: raw) }
    #expect(offered(Choices(), false) == ["actions", "full", "trail"])
    #expect(offered(Choices(), true) == ["actions", "full", "trail", "everything"])
    #expect(offered(Choices(detail: "off"), false) == ["off", "actions", "full", "trail"])
    #expect(offered(Choices(detail: "everything"), false) == ["actions", "full", "trail", "everything"])
    // A level an emoji hides is not the choice in force.
    #expect(offered(Choices(whileWorking: "reaction", detail: "off"), false) == ["actions", "full", "trail"])
  }

  @Test func theTrackFillsOnePartAfterTheOther() {
    let film = ProgressScene.Moment.after.end, reply = ProgressScene.Moment.film(until: .replied)
    #expect(ProgressPart.working.moments + ProgressPart.after.moments == ProgressScene.Moment.allCases)
    #expect(ProgressPart.allCases.map { $0.filled(at: 0) } == [0, 0])
    #expect(ProgressPart.allCases.map { $0.filled(at: reply) } == [1, 0])
    #expect(ProgressPart.allCases.map { $0.filled(at: film) } == [1, 1])
    #expect(ProgressPart.allCases.allSatisfy { $0.moments.contains($0.still) })
  }

  @Test func aStyleIsKnownByItsLook() {
    for s in ProgressStyle.allCases { #expect(ProgressStyle.of(s.choices) == s) }
    #expect(ProgressStyle.of(Choices(afterAnswer: "line")) == .standard)
    #expect(ProgressStyle.of(Choices(detail: "full")) == nil)
  }

  @Test func onePickSendsSeveralSettingsAndTheRestAsTheBoardHasThem() throws {
    guard case .settings(let page) = try Fixtures.page("settings-chats") else { Issue.record(); return }
    let form = try #require(page.groups.first { $0.id == "settings:chats:card" })
    let action = try #require(Drafts(path: "/settings").submit(form, setting: ["whileWorking": ["card"], "detail": ["trail"]]))
    #expect(action.fields["detail"] == ["trail"])
    #expect(action.fields["afterAnswer"] == ["keep"])
    #expect(action.fields["editPace"] == ["10"])
    #expect(action.fields["version"] == form.version.map { [$0] })
    #expect(action.fields["group"] == ["card"])
  }
}
