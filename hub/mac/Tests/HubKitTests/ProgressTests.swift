import Testing
@testable import HubKit

@Suite("Progress") struct ProgressTests {
  typealias Choices = ProgressScene.Choices
  static let details = ["actions", "full", "trail"]

  @Test func everyCardHasWordsAndTheWorkingOneAStop() {
    for detail in Self.details {
      for moment in ProgressScene.Moment.allCases where moment >= .started {
        let card = ProgressScene(Choices(detail: detail), on: .discord, at: moment).card
        #expect(card?.lines.isEmpty == false)
        #expect(card?.stop == (moment < .replied))
      }
    }
  }

  @Test func whatStaysHasItsOwnLevelWhateverShowedBefore() {
    for detail in Self.details {
      let stays = { (after: String) in ProgressScene(Choices(detail: detail, afterAnswer: after), on: .discord, at: .after).card?.lines }
      #expect(stays("remove") == nil)
      #expect(stays("line")?.count == 1)
      // The done line, then every step of the example.
      #expect(stays("trail")?.count == 5)
      #expect(stays("trail")?.first == stays("line")?.first)
    }
    #expect(ProgressScene(Choices(afterAnswer: "remove"), on: .discord, at: .after).lines == [Lines.macProgressNothing])
  }

  @Test func theHouseholdAndAChatOfferTheSameAnswers() throws {
    guard case .settings(let page) = try Fixtures.page("settings-chats"), case .chat(let chat) = try Fixtures.page("chat-open") else { Issue.record(); return }
    let household = try #require(page.groups.first { $0.id == "settings:chats:card" }).inputs, own = try #require(chat.progress).inputs
    for (part, answers) in [(ProgressPart.working, Self.details), (.after, ["remove", "line", "trail"])] {
      let asked = try [household, own].map { inputs in try #require(inputs.first { $0.name == part.setting.rawValue }) }
      for input in asked { #expect(input.choices.map(\.value).filter { $0 != input.followValue } == answers) }
      #expect(asked[0].value == [Choices()[part.setting]])
      #expect(part.still.part == part && part.start <= part.still)
    }
  }

  @Test func aPickSendsItsSettingAndTheRestAsTheBoardHasThem() throws {
    guard case .settings(let page) = try Fixtures.page("settings-chats") else { Issue.record(); return }
    let form = try #require(page.groups.first { $0.id == "settings:chats:card" })
    let detail = try #require(form.inputs.first { $0.name == "detail" })
    var drafts = Drafts(path: "/settings")
    drafts.set(detail, in: form, to: ["trail"])
    drafts.set(try #require(form.inputs.first { $0.name == "editPace" }), in: form, to: ["99"])
    let action = try #require(drafts.submit(form, only: [detail]))
    #expect(action.fields["detail"] == ["trail"])
    #expect(action.fields["afterAnswer"] == ["line"])
    #expect(action.fields["editPace"] == ["10"])
    #expect(action.fields["version"] == form.version.map { [$0] })
    #expect(action.fields["group"] == ["card"])
  }
}
