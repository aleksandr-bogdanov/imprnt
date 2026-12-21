import Foundation

// The Board API's views of Backup and Logs (spec 218 BD61 BD62 BD66; page 214), decoded as tolerantly as the rest: a
// missing field takes its empty value.

/// One machine's archive at the active destination: its last good copy, of which kind, how many copies are kept, and
/// its state only when it is not the normal one, with the Retry of that machine's failed copy.
public struct BackupArchiveRow: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var machine: String
  public var machineName: String
  public var archive: String
  public var lastGood: String?
  public var kind: String?
  public var kept: Int
  public var state: BoardState
  public var line: String?
  public var controls: [Action]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); machine = c.string("machine"); machineName = c.string("machineName"); archive = c.string("archive")
    lastGood = c.optional("lastGood"); kind = c.optional("kind"); kept = c.value("kept", 0)
    state = c.value("state", .ok); line = c.optional("line")
    controls = (c.list("controls") as [Control]).compactMap(\.action)
  }
}

/// A failed action as the Board words it, with its Retry.
public struct BackupFailure: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var machine: String
  public var work: String
  public var line: String
  public var control: Action?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); machine = c.string("machine"); work = c.string("work"); line = c.string("line")
    control = (c.optional("control") as Control?)?.action
  }
}

/// A copy a file is restored from, named as the Board's picker names it.
public struct BackupCopy: Decodable, Sendable, Hashable, Identifiable {
  public var id: Int
  public var line: String
  public var machine: String
  public var machineName: String
  public var archive: String
  public var kind: String
  public var at: String
  public var destination: String
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.value("id", 0); line = c.string("line"); machine = c.string("machine"); machineName = c.string("machineName")
    archive = c.string("archive"); kind = c.string("kind"); at = c.string("at"); destination = c.string("destination")
  }
}

/// The Backup page (page 214): its destination, each machine's archives, what failed, what each machine copies, its
/// settings, the copies a file is restored from with the one picked, and the recovery file a press showed, once (MA15).
public struct BackupView: Decodable, Sendable, Hashable {
  public struct None: Decodable, Sendable, Hashable {
    public var line: String; public var about: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); line = c.string("line"); about = c.string("about") }
  }
  public struct Destination: Decodable, Sendable, Hashable {
    public var name: String; public var line: String; public var switching: String?; public var bothOff: String?
    public var keeps: String; public var kept: String; public var controls: [Action]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      name = c.string("name"); line = c.string("line"); switching = c.optional("switching"); bothOff = c.optional("bothOff")
      keeps = c.string("keeps"); kept = c.string("kept"); controls = (c.list("controls") as [Control]).compactMap(\.action)
    }
    /// Back Up Now, and Show recovery file.
    public var now: Action? { controls.first { $0.id == "now" } }
    public var recovery: Action? { controls.first { $0.id == "recovery" } }
  }
  public struct Pick: Decodable, Sendable, Hashable {
    public struct SignIn: Decodable, Sendable, Hashable {
      public var link: BoardLink?; public var form: BoardForm?
      public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); link = c.optional("link"); form = c.optional("form") }
    }
    public var title: String; public var about: String; public var form: BoardForm?; public var empty: String?
    public var yandex: Action?; public var signin: SignIn?; public var signedIn: String?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); about = c.string("about"); form = c.optional("form"); empty = c.optional("empty")
      yandex = (c.optional("yandex") as Control?)?.action; signin = c.optional("signin"); signedIn = c.optional("signedIn")
    }
  }
  public struct Machine: Decodable, Sendable, Hashable, Identifiable {
    public var machine: String; public var name: String
    public var id: String { machine }
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); machine = c.string("machine"); name = c.string("name") }
  }
  public struct File: Decodable, Sendable, Hashable, Identifiable {
    public var file: String; public var shown: String; public var control: Action?
    public var id: String { file }
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      file = c.string("file"); shown = c.string("shown"); control = (c.optional("control") as Control?)?.action
    }
  }
  public struct History: Decodable, Sendable, Hashable {
    public struct Row: Decodable, Sendable, Hashable {
      public var name: String; public var at: When?; public var text: String; public var answer: String?
      public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        name = c.string("name"); at = c.optional("at"); text = c.string("text"); answer = c.optional("answer")
      }
    }
    public var title: String; public var unavailable: String?; public var rows: [Row]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); unavailable = c.optional("unavailable"); rows = c.list("rows")
    }
  }
  public struct Picked: Decodable, Sendable, Hashable {
    public var copy: Int; public var machine: String?; public var archive: String?
    /// nil when a read again did not read the archive.
    public var files: [File]?
    public var empty: String?; public var read: BoardLink?; public var recovery: Action?; public var history: History?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      copy = c.value("copy", 0); machine = c.optional("machine"); archive = c.optional("archive"); files = c.optional("files")
      empty = c.optional("empty"); read = c.optional("read"); recovery = (c.optional("recovery") as Control?)?.action; history = c.optional("history")
    }
  }
  public struct Restore: Decodable, Sendable, Hashable {
    public var title: String; public var about: String; public var lines: [String]; public var copies: [BackupCopy]; public var picked: Picked?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); about = c.string("about"); lines = c.list("lines"); copies = c.list("copies"); picked = c.optional("picked")
    }
  }
  public struct Recovery: Decodable, Sendable, Hashable {
    public struct Key: Decodable, Sendable, Hashable {
      public var archive: String; public var value: String
      public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); archive = c.string("archive"); value = c.string("value") }
    }
    public var title: String; public var line: String; public var text: String; public var keys: [Key]
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); line = c.string("line"); text = c.string("text"); keys = c.list("keys")
    }
  }
  public var base: Base
  public var failures: [BackupFailure]
  public var none: None?
  public var destination: Destination?
  public var archives: [BackupArchiveRow]
  public var pick: Pick?
  public var ticks: BoardForm?
  public var grid: [Machine]
  public var settings: BoardForm?
  public var restore: Restore?
  public var recovery: Recovery?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    failures = c.list("failures"); none = c.optional("none"); destination = c.optional("destination"); archives = c.list("archives")
    pick = c.optional("pick"); ticks = c.optional("ticks"); grid = c.list("grid"); settings = c.optional("settings")
    restore = c.optional("restore"); recovery = c.optional("recovery")
  }
}

/// The Logs page (BD66): the logs it offers by name, the one shown, and its newest lines.
public struct LogsView: Decodable, Sendable, Hashable {
  public struct Log: Decodable, Sendable, Hashable, Identifiable {
    public var id: String; public var label: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); id = c.string("id"); label = c.string("label") }
  }
  public var base: Base
  public var logs: [Log]
  public var log: String
  public var heading: String
  public var empty: String?
  public var entries: [String]
  public var readAt: String
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    logs = c.list("logs"); log = c.string("log"); heading = c.string("heading"); empty = c.optional("empty"); entries = c.list("entries"); readAt = c.string("readAt")
  }
}
