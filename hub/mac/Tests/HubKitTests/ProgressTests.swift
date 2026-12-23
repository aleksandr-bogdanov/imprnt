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

  @Test func whatStaysHasItsOwnLevelWhateverShowedBefore() {
    for whileWorking in ["card", "reaction"] {
      for detail in Self.details {
        let stays = { (after: String) in ProgressScene(Choices(whileWorking: whileWorking, detail: detail, afterAnswer: after), on: .discord, at: .after).card?.lines }
        #expect(stays("remove") == nil)
        #expect(stays("line")?.count == 1)
        // The done line, then every step of the example.
        #expect(stays("trail")?.count == 5)
        #expect(stays("full")?.count == 3)
        #expect((stays("everything")?.count ?? 0) > 1)
        #expect(stays("trail")?.first == stays("line")?.first)
      }
    }
    #expect(ProgressScene(Choices(afterAnswer: "remove"), on: .discord, at: .after).lines == [Lines.macProgressNothing])
  }

  @Test func afterTheReplyOffersWhatTheBoardOffers() throws {
    guard case .settings(let page) = try Fixtures.page("settings-chats") else { Issue.record(); return }
    let input = try #require(page.groups.first { $0.id == "settings:chats:card" }?.inputs.first { $0.name == "afterAnswer" })
    #expect(ProgressPart.after.offered(input.choices.map(\.value), now: Choices(), raw: false) == ["remove", "line", "trail"])
    #expect(input.value == [Choices().afterAnswer])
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
    let picked = form.inputs.filter { ["whileWorking", "detail"].contains($0.name) }
    var drafts = Drafts(path: "/settings")
    for input in picked { drafts.set(input, in: form, to: [input.name == "detail" ? "trail" : "reaction"]) }
    drafts.set(try #require(form.inputs.first { $0.name == "editPace" }), in: form, to: ["99"])
    let action = try #require(drafts.submit(form, only: picked))
    #expect(action.fields["whileWorking"] == ["reaction"])
    #expect(action.fields["detail"] == ["trail"])
    #expect(action.fields["afterAnswer"] == ["line"])
    #expect(action.fields["editPace"] == ["10"])
    #expect(action.fields["version"] == form.version.map { [$0] })
    #expect(action.fields["group"] == ["card"])
  }
}
