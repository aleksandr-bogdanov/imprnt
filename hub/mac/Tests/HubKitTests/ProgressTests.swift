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
    let c = Choices(whileWorking: "reaction", afterAnswer: "line")
    let working = ProgressScene(c, on: .telegram, at: .third), after = ProgressScene(c, on: .telegram, at: .after)
    #expect(working.card == nil && working.emoji != nil)
    #expect(after.emoji == nil && after.card?.lines.count == 1 && after.cardBelow)
  }

  @Test func whatStaysIsTheSameWhateverShowedBefore() {
    let stays = { (c: Choices) in ProgressScene(c, on: .discord, at: .after).card?.lines.count }
    for before in [Choices(), Choices(detail: "trail"), Choices(whileWorking: "reaction")] {
      var c = before
      let counts = ["remove", "line", "keep"].map { c.afterAnswer = $0; return stays(c) }
      #expect(counts == [nil, 1, 5])
    }
    #expect(ProgressScene(Choices(afterAnswer: "remove"), on: .discord, at: .after).lines == [Lines.macProgressNothing])
  }

  @Test func eachPartSetsTheSettingsItStandsFor() {
    #expect(ProgressPart.working.set("reaction") == [.whileWorking: "reaction"])
    #expect(ProgressPart.working.set("trail") == [.whileWorking: "card", .detail: "trail"])
    #expect(ProgressPart.after.set("line") == [.afterAnswer: "line"])
    #expect(ProgressPart.working.answer(Choices(whileWorking: "reaction", detail: "full")) == "reaction")
    #expect(ProgressPart.allCases.flatMap(\.settings) == ProgressScene.Setting.allCases)
    #expect(ProgressPart.allCases.allSatisfy { $0.still.part == $0 && $0.start <= $0.still })
  }

  @Test func theWorkOffersFourAnswersAndKeepsOneAlreadyChosen() {
    let offered = { (c: Choices, raw: Bool) in ProgressPart.working.offered(Self.details, now: c, raw: raw) }
    #expect(offered(Choices(), false) == ["reaction", "actions", "full", "trail"])
    #expect(offered(Choices(), true) == ["reaction", "actions", "full", "trail", "everything"])
    #expect(offered(Choices(detail: "off"), false) == ["reaction", "off", "actions", "full", "trail"])
    #expect(offered(Choices(detail: "everything"), false) == ["reaction", "actions", "full", "trail", "everything"])
    // A level an emoji hides is not the choice in force.
    #expect(offered(Choices(whileWorking: "reaction", detail: "off"), false) == ["reaction", "actions", "full", "trail"])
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
