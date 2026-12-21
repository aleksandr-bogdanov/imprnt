import Foundation
import Testing
@testable import HubKit

// Backup and Logs from the Board API's real answers (MA24 MA15 BD66): the views decode, with each machine's archives,
// the forms that apply as they change, the copies a file is restored from, and the recovery file a press answers with.

@Suite("Backup and Logs") struct BackupTests {
  @Test func backupDecodes() throws {
    guard case .backup(let v) = try Fixtures.page("backup") else { Issue.record("not backup"); return }
    #expect(v.base.path == "/backup" && v.base.complete && v.recovery == nil)
    #expect(Set(v.archives.map(\.id)) == ["pi:notes", "pi:chats", "mac:notes", "mac:chats"])
    let mac = v.archives.first { $0.id == "mac:notes" }!
    #expect(mac.controls.map(\.path) == ["/backup/retry"] && mac.lastGood != nil && mac.kept > 0)
    #expect(v.destination?.now?.path == "/backup/now" && v.destination?.recovery?.path == "/backup/recovery")
    #expect(v.ticks?.apply == true && v.ticks?.inputs.contains { $0.name == "mac:chats" && $0.kind == .switch } == true)
    #expect(v.settings?.apply == true && v.settings?.version != nil)
    #expect(v.grid.map(\.machine).contains("mac") && v.restore?.copies.isEmpty == false)
  }

  @Test func pickedCopyReadAgainListsNothing() throws {
    guard case .backup(let v) = try Fixtures.page("backup-copy") else { Issue.record("not backup"); return }
    let picked = try #require(v.restore?.picked)
    #expect(picked.archive == "chats" && picked.files == nil && picked.read?.path.hasSuffix("&history=1") == true)
  }

  @Test func recoveryAnswer() throws {
    guard case .backup(let v) = try Fixtures.page("press-backup-recovery") else { Issue.record("not backup"); return }
    let r = try #require(v.recovery)
    #expect(!r.text.isEmpty && r.keys.map(\.archive) == ["notes", "chats"])
    guard case .backup(let retried) = try Fixtures.page("press-backup-retried") else { Issue.record("not backup"); return }
    #expect(retried.base.notice?.code == .done && retried.recovery == nil)
  }

  @Test func logsDecode() throws {
    guard case .logs(let v) = try Fixtures.page("logs") else { Issue.record("not logs"); return }
    #expect(v.log == "hub" && v.logs.first?.id == "hub" && !v.heading.isEmpty && !v.readAt.isEmpty)
  }
}
