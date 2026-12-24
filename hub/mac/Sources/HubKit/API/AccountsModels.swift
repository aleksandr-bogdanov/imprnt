import Foundation

// The Board API's views of Keys and logins, a provider's page, People, a person's page and Add a person (spec 218
// BD61 BD62), decoded as tolerantly as the rest: a missing field takes its empty value.

public struct SecretRow: Decodable, Sendable, Hashable, Identifiable {
  public struct Tool: Decodable, Sendable, Hashable {
    public var personId: Int; public var tool: String; public var line: String
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      personId = c.value("personId", 0); tool = c.string("tool"); line = c.string("line")
    }
  }
  public var id: String
  public var secret: String
  public var kind: String
  public var group: String
  /// The group of its kind: keys, apps, plans, tools or internal.
  public var section: String
  /// Its name as it stands alone, a row's or a sheet's title (SE12).
  public var title: String
  public var `where`: String
  public var owner: String
  public var personId: Int?
  public var holder: String
  public var holderName: String
  public var setAt: String?
  public var setBy: String?
  public var setLine: String
  public var usedBy: [String]
  public var usedLine: String
  public var server: String?
  public var controls: [Control]
  public var set: BoardForm?
  public var tool: Tool?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); secret = c.string("secret"); kind = c.string("kind"); group = c.string("group"); section = c.string("section")
    title = c.string("title"); `where` = c.string("where"); owner = c.string("owner"); personId = c.optional("personId")
    holder = c.string("holder"); holderName = c.string("holderName")
    setAt = c.optional("setAt"); setBy = c.optional("setBy"); setLine = c.string("setLine")
    usedBy = c.list("usedBy"); usedLine = c.string("usedLine"); server = c.optional("server")
    controls = c.list("controls"); set = c.optional("set"); tool = c.optional("tool")
  }
}

public struct PlanLoginRow: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var engine: String
  public var engineName: String
  public var personId: Int?
  public var person: String
  public var machines: [String]
  public var provider: String
  public var line: String
  public var remove: Action?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); engine = c.string("engine"); engineName = c.string("engineName"); personId = c.optional("personId")
    person = c.string("person"); machines = c.list("machines"); provider = c.string("provider"); line = c.string("line")
    remove = (c.optional("remove") as Control?)?.action
  }
}

/// Keys and logins: the secrets on each holder, the plan logins, and after a press, Remove's question or Show's value.
public struct KeysView: Decodable, Sendable, Hashable {
  public struct Group: Decodable, Sendable, Hashable {
    public var id: String; public var title: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); id = c.string("id"); title = c.string("title") }
  }
  public struct PlanLogins: Decodable, Sendable, Hashable {
    public var title: String; public var about: String; public var empty: String?; public var items: [PlanLoginRow]; public var add: BoardForm?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); about = c.string("about"); empty = c.optional("empty"); items = c.list("items"); add = c.optional("add")
    }
  }
  /// Remove's first answer: every user of the secret, and Remove again.
  public struct Confirm: Decodable, Sendable, Hashable {
    public var secret: String; public var line: String; public var users: [String]; public var control: Action?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      secret = c.string("secret"); line = c.string("line"); users = c.list("users"); control = (c.optional("control") as Control?)?.action
    }
  }
  /// Show's answer: the value, shown once (MA15).
  public struct Shown: Decodable, Sendable, Hashable {
    public var secret: String; public var title: String; public var value: String
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      secret = c.string("secret"); title = c.string("title"); value = c.string("value")
    }
  }
  public var base: Base
  public var unread: String?
  public var empty: String?
  public var groups: [Group]
  public var secrets: [SecretRow]
  public var planLogins: PlanLogins?
  public var confirm: Confirm?
  public var shown: Shown?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    unread = c.optional("unread"); empty = c.optional("empty"); groups = c.list("groups"); secrets = c.list("secrets")
    planLogins = c.optional("planLogins"); confirm = c.optional("confirm"); shown = c.optional("shown")
  }
}

/// One machine's login of a plan, and its sign-in while one is on its way.
public struct ProviderLogin: Decodable, Sendable, Hashable, Identifiable {
  public struct Pending: Decodable, Sendable, Hashable {
    public var id: Int; public var state: String; public var checking: Bool
    /// The sign-in page, once the machine has it.
    public var link: String?
    /// The code Codex shows, to type on its page; or the form for the code Claude's page shows, to paste here.
    public var code: String?; public var codeLine: String?; public var codeForm: BoardForm?
    public var cancel: Action?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      id = c.value("id", 0); state = c.string("state"); checking = c.value("checking", false); link = c.optional("link")
      code = c.optional("code"); codeLine = c.optional("codeLine"); codeForm = c.optional("codeForm")
      cancel = (c.optional("cancel") as Control?)?.action
    }
  }
  public var id: String
  public var machine: String
  /// household, or person-<id>.
  public var login: String
  public var personId: Int?
  public var person: String?
  public var state: BoardState?
  public var line: String
  public var failed: String?
  public var pending: Pending?
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); machine = c.string("machine"); login = c.string("login"); personId = c.optional("personId"); person = c.optional("person")
    state = c.optional("state"); line = c.string("line"); failed = c.optional("failed"); pending = c.optional("pending"); controls = c.list("controls")
  }
}

/// A provider's page: its use, what that use means, each machine's login, and its use by day.
public struct ProviderView: Decodable, Sendable, Hashable {
  public struct Note: Decodable, Sendable, Hashable {
    public var login: String?; public var line: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); login = c.optional("login"); line = c.string("line") }
  }
  public struct Day: Decodable, Sendable, Hashable, Identifiable {
    public var day: String; public var turns: Int; public var tokens: Int; public var cost: Double?; public var plan: Bool; public var line: String
    public var id: String { day }
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      day = c.string("day"); turns = c.value("turns", 0); tokens = c.value("tokens", 0); cost = c.optional("cost"); plan = c.value("plan", false); line = c.string("line")
    }
  }
  public var base: Base
  public var id: String
  public var engine: String?
  public var key: String?
  public var name: String
  public var usage: ProviderUsage?
  public var notes: [Note]
  public var machinesTitle: String?
  public var loginsEmpty: String?
  public var logins: [ProviderLogin]
  public var usageTitle: String
  public var usageEmpty: String?
  public var days: [Day]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    id = c.string("id"); engine = c.optional("engine"); key = c.optional("key"); name = c.string("name"); usage = c.optional("usage")
    notes = c.list("notes"); machinesTitle = c.optional("machinesTitle"); loginsEmpty = c.optional("loginsEmpty"); logins = c.list("logins")
    usageTitle = c.string("usageTitle"); usageEmpty = c.optional("usageEmpty"); days = c.list("days")
  }
}

/// A person on People: what their new chats run on, and their open chats.
public struct PersonRow: Decodable, Sendable, Hashable, Identifiable {
  public var id: String
  public var personId: Int
  public var name: String
  public var app: String?
  public var appLine: String?
  public var runsOn: String
  public var pill: String?
  public var own: Bool
  public var none: Bool
  public var setup: String?
  public var machine: String?
  public var openChats: Int
  public var needs: String?
  public var controls: [Control]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); personId = c.value("personId", 0); name = c.string("name"); app = c.optional("app"); appLine = c.optional("appLine")
    runsOn = c.string("runsOn"); pill = c.optional("pill"); own = c.value("own", false); none = c.value("none", false)
    setup = c.optional("setup"); machine = c.optional("machine"); openChats = c.value("openChats", 0); needs = c.optional("needs")
    controls = c.list("controls")
  }
}

public struct PeopleView: Decodable, Sendable, Hashable {
  public var base: Base
  public var unread: String?
  public var empty: String?
  public var addLabel: String
  public var people: [PersonRow]
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    unread = c.optional("unread"); empty = c.optional("empty"); addLabel = c.string("addLabel"); people = c.list("people")
  }
}

/// A person's tool login or key: its state, its sign-in waiting with the page to open, its press, a key tool's key.
public struct ToolLogin: Decodable, Sendable, Hashable, Identifiable {
  public struct Waiting: Decodable, Sendable, Hashable {
    public var link: String?; public var linkLabel: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); link = c.optional("link"); linkLabel = c.string("linkLabel") }
  }
  public var id: String
  public var personId: Int
  public var tool: String
  public var url: String
  public var login: String
  public var state: BoardState?
  public var line: String
  public var setAt: String?
  public var waiting: Waiting?
  public var controls: [Control]
  public var key: BoardForm?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); personId = c.value("personId", 0); tool = c.string("tool"); url = c.string("url"); login = c.string("login")
    state = c.optional("state"); line = c.string("line"); setAt = c.optional("setAt"); waiting = c.optional("waiting")
    controls = c.list("controls"); key = c.optional("key")
  }
}

public struct PluginItem: Decodable, Sendable, Hashable, Identifiable {
  public struct Chat: Decodable, Sendable, Hashable, Identifiable {
    public var id: Int; public var chat: String; public var form: BoardForm?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      id = c.value("id", 0); chat = c.string("chat"); form = c.optional("form")
    }
  }
  public var id: String
  public var name: String
  public var kind: String
  public var kindLine: String
  public var `where`: String
  public var all: BoardForm?
  public var chats: [Chat]
  public var edit: BoardForm?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    id = c.string("id"); name = c.string("name"); kind = c.string("kind"); kindLine = c.string("kindLine"); `where` = c.string("where")
    all = c.optional("all"); chats = c.list("chats"); edit = c.optional("edit")
  }
}

/// A person's mailboxes: each as an item with its password form, how their mail is read, the copies kept of a mailbox,
/// and a new one's form.
public struct MailView: Decodable, Sendable, Hashable {
  public struct Box: Decodable, Sendable, Hashable, Identifiable {
    public var item: Item
    public var password: BoardForm?
    public var id: String { item.id }
    public init(from decoder: Decoder) throws {
      item = try Item(from: decoder)
      password = try decoder.container(keyedBy: AnyKey.self).optional("password")
    }
  }
  public var title: String
  public var about: String
  public var empty: String?
  public var boxes: [Box]
  public var choose: BoardForm?
  public var saves: [Item]
  public var connect: BoardForm?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    title = c.string("title"); about = c.string("about"); empty = c.optional("empty")
    boxes = c.list("boxes"); choose = c.optional("choose"); saves = c.list("saves"); connect = c.optional("connect")
  }
}

/// A person's own page: their name, Runs on, quiet hours, harvest, mailboxes, councils, tools and plugins.
public struct PersonView: Decodable, Sendable, Hashable {
  public struct RunsOn: Decodable, Sendable, Hashable {
    public struct Login: Decodable, Sendable, Hashable {
      public var line: String; public var link: BoardLink?
      public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); line = c.string("line"); link = c.optional("link") }
    }
    public var form: BoardForm?; public var note: String?; public var only: String?; public var login: Login?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      form = c.optional("form"); note = c.optional("note"); only = c.optional("only"); login = c.optional("login")
    }
  }
  public struct Quiet: Decodable, Sendable, Hashable {
    public struct Limits: Decodable, Sendable, Hashable {
      public var title: String; public var about: String; public var names: [String]
      public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); title = c.string("title"); about = c.string("about"); names = c.list("names") }
    }
    public var form: BoardForm?; public var hint: String; public var limits: Limits?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      form = c.optional("form"); hint = c.string("hint"); limits = c.optional("limits")
    }
  }
  public struct Tools: Decodable, Sendable, Hashable {
    public struct Entry: Decodable, Sendable, Hashable, Identifiable {
      public var id: String; public var tool: String; public var url: String; public var how: String; public var line: String; public var remove: Action?
      public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        id = c.string("id"); tool = c.string("tool"); url = c.string("url"); how = c.string("how"); line = c.string("line")
        remove = (c.optional("remove") as Control?)?.action
      }
    }
    public var title: String; public var about: String; public var https: String?; public var logins: [ToolLogin]; public var entries: [Entry]; public var add: BoardForm?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); about = c.string("about"); https = c.optional("https"); logins = c.list("logins"); entries = c.list("entries"); add = c.optional("add")
    }
  }
  public struct Plugins: Decodable, Sendable, Hashable {
    public var title: String; public var about: String; public var over: String?; public var old: String?; public var empty: String?; public var unread: String?
    public var items: [PluginItem]; public var add: BoardForm?
    public init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: AnyKey.self)
      title = c.string("title"); about = c.string("about"); over = c.optional("over"); old = c.optional("old"); empty = c.optional("empty")
      unread = c.optional("unread"); items = c.list("items"); add = c.optional("add")
    }
  }
  public var base: Base
  public var personId: Int
  public var name: String
  public var about: String
  public var needs: String?
  public var rename: BoardForm?
  public var runsOn: RunsOn?
  public var quiet: Quiet?
  public var harvest: BoardForm?
  /// Absent when the Board could not read the store.
  public var mail: MailView?
  public var councils: BoardForm?
  public var tools: Tools?
  public var plugins: Plugins?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    personId = c.value("personId", 0); name = c.string("name"); about = c.string("about"); needs = c.optional("needs")
    rename = c.optional("rename"); runsOn = c.optional("runsOn"); quiet = c.optional("quiet"); harvest = c.optional("harvest"); mail = c.optional("mail")
    councils = c.optional("councils"); tools = c.optional("tools"); plugins = c.optional("plugins")
  }
}

/// Add a person: its form, and the bot's invite link once Add gives one.
public struct PersonAddView: Decodable, Sendable, Hashable {
  public struct Invite: Decodable, Sendable, Hashable {
    public var label: String; public var url: String
    public init(from decoder: Decoder) throws { let c = try decoder.container(keyedBy: AnyKey.self); label = c.string("label"); url = c.string("url") }
  }
  public var base: Base
  public var about: String
  public var form: BoardForm?
  public var invite: Invite?
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    base = try Base(from: decoder)
    about = c.string("about"); form = c.optional("form"); invite = c.optional("invite")
  }
}
