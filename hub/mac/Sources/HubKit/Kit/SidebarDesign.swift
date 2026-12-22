import Foundation

// The sidebar's structures under trial (Design Options): which pages there are, in which groups, under which names,
// and on which page each of the household's settings stands. Today's is the app's own; the others go with the menu.

public enum SidebarDesign: String, CaseIterable, Sendable, Identifiable {
  case today, chatSetup, chatsGroup, inPlace, onePage

  public var id: String { rawValue }
  public static let key = "design.sidebar"
  /// The one in use, for what is no view: a page's name and a link's page. The window is made anew when it changes.
  public static var current: Self { UserDefaults.standard.string(forKey: key).flatMap(Self.init) ?? .today }

  /// Rows under a name that fold; the first, with no name, always shows.
  public struct Group: Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let places: [Place]
  }

  public var groups: [Group] {
    let daily = Group(id: "daily", title: nil, places: [.status, .chats, .activity])
    let mac = Group(id: "thisMac", title: Lines.macThisMac, places: [.programs, .appSettings])
    let setup = Group(id: "chatSetup", title: Lines.macGroupChatSetup, places: [.chatDefaults, .presets])
    func household(_ places: [Place]) -> Group { Group(id: "household", title: Lines.macGroupHousehold, places: places) }
    return switch self {
    case .today:
      [daily, Group(id: "hub", title: Lines.macGroupHub, places: [.machines, .accounts, .backup]),
       Group(id: "setup", title: Lines.macGroupSetup, places: [.presets, .people, .hubSettings]), mac]
    case .chatSetup: [daily, setup, household([.people, .machines, .accounts, .backup, .householdRules]), mac]
    case .chatsGroup:
      [Group(id: "daily", title: nil, places: [.status]),
       Group(id: "chats", title: Lines.navChats, places: [.chats, .activity, .chatDefaults, .presets]),
       household([.people, .machines, .accounts, .backup, .householdRules]), mac]
    case .inPlace: [daily, setup, household([.people, .machines, .accounts, .backup, .charts]), mac]
    case .onePage: [daily, household([.hubSettings, .presets, .people, .machines, .accounts, .backup]), mac]
    }
  }

  /// Every page of the window, in the sidebar's order.
  public var places: [Place] { groups.flatMap(\.places) }

  public func title(_ place: Place) -> String {
    switch place {
    case .status: Lines.navStatus
    case .chats: self == .chatsGroup ? Lines.macAllChats : Lines.navChats
    case .activity: self == .today ? Lines.macActivity : Lines.macBackgroundTasks
    case .machines: Lines.settingsGroupMachines
    case .accounts: self == .today ? Lines.macAccounts : Lines.macSignInsAndKeys
    case .backup: Lines.navBackup
    case .presets: self == .today ? Lines.tabAgents : Lines.macAiPresets
    case .people: Lines.settingsGroupPeople
    case .hubSettings: self == .today ? Lines.macHubSettings : Lines.macHouseholdDefaults
    case .programs: self == .today ? Lines.macPrograms : Lines.macHubPrograms
    case .appSettings: self == .today ? Lines.macAppSettings : Lines.macThisApp
    case .chatDefaults: Lines.macChatDefaults
    case .householdRules: Lines.macHouseholdRules
    case .charts: Lines.macCharts
    }
  }

  /// Command's digits: today the pages used most, in the other structures the first nine rows from the top.
  public func digit(_ place: Place) -> Character? {
    let numbered: [Place] = self == .today ? [.status, .chats, .activity, .machines, .accounts, .backup, .programs] : Array(places.prefix(9))
    return numbered.firstIndex(of: place).map { Character(String($0 + 1)) }
  }

  /// The page to show for one this structure may not have, as the page shown when the structure is changed.
  public func shown(_ place: Place) -> Place {
    if places.contains(place) { return place }
    return switch place {
    case .householdRules, .charts: page(group: "settings:household:permissions", key: "ownPrograms")
    default: page(group: "settings:chats:agent", key: "preset")
    }
  }

  // MARK: - Where the settings stand

  /// The page a setting stands on, by its form's id and its key.
  public func page(group: String, key: String) -> Place {
    switch self {
    case .today, .onePage: return .hubSettings
    case .chatSetup, .chatsGroup: return group.hasPrefix("settings:chats:") ? .chatDefaults : .householdRules
    case .inPlace:
      switch key {
      case "oldHistory", "chatHistoryDays", "backups": return .backup
      case "timeZone": return .people
      case "spendPeriod": return .accounts
      case "ownMessages", "finishedHelpers": return .chatDefaults
      case "overMemoryChats": return .machines
      default: break
      }
      switch group {
      case "settings:household:housekeeping", "settings:household:sync", "shared-notes": return .people
      case "settings:household:providers": return .accounts
      case "settings:household:dashboards": return .charts
      case let g where g.hasPrefix("settings:chats:"): return .chatDefaults
      default: return .machines
      }
    }
  }

  /// The section a setting shows in, by its form's id: its own, or where its subject is on the page it moved to.
  public func section(group: String, key: String) -> String {
    guard self == .inPlace else { return group }
    return switch key {
    case "finishedHelpers": "settings:chats:workers"
    case "vaultSync": "settings:household:sync"
    case "overMemoryChats": "settings:household:joining"
    default: group
    }
  }

  /// Whether any of the household's settings stand on a page.
  public func holdsSettings(_ place: Place) -> Bool {
    switch place {
    case .hubSettings, .chatDefaults, .householdRules, .charts: true
    case .people, .machines, .accounts, .backup: self == .inPlace
    default: false
    }
  }
}
