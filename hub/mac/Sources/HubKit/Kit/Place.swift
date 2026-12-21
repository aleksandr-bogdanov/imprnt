import Foundation

// The window's pages, ordered by what a person does with them rather than by the Board's menu (MA09): the daily three
// at the top, then the rarely used ones in three groups. A page is the app's own; the Board path beside it is the
// Board page it shows, or opens in the browser while the app does not draw it yet (MA24).

public enum Place: String, CaseIterable, Hashable, Sendable, Identifiable {
  case status, chats, activity
  case machines, accounts, backup
  case presets, people, hubSettings
  case programs, appSettings

  public enum Group: CaseIterable, Sendable { case daily, hub, setup, thisMac }

  public var id: String { rawValue }

  public var group: Group {
    switch self {
    case .status, .chats, .activity: .daily
    case .machines, .accounts, .backup: .hub
    case .presets, .people, .hubSettings: .setup
    case .programs, .appSettings: .thisMac
    }
  }

  public var title: String {
    switch self {
    case .status: Lines.navStatus
    case .chats: Lines.navChats
    case .activity: Lines.macActivity
    case .machines: Lines.settingsGroupMachines
    case .accounts: Lines.macAccounts
    case .backup: Lines.navBackup
    case .presets: Lines.tabAgents
    case .people: Lines.settingsGroupPeople
    case .hubSettings: Lines.macHubSettings
    case .programs: Lines.macPrograms
    case .appSettings: Lines.macAppSettings
    }
  }

  /// The Board page this page is made from; nil for this Mac's own pages.
  public var path: String? {
    switch self {
    case .status: "/"
    case .chats: "/chats"
    case .activity: "/workers"
    case .machines: "/settings/machines"
    case .accounts: "/settings/keys"
    case .backup: "/backup"
    case .presets: "/settings/agents"
    case .people: "/settings/people"
    case .hubSettings: "/settings/chats"
    case .programs, .appSettings: nil
    }
  }

  /// Whether the app draws the page itself; the others show their name and Open in Browser until they are built.
  public var native: Bool {
    switch self {
    case .status, .chats, .activity, .machines, .accounts, .presets, .people, .hubSettings, .programs, .appSettings: true
    default: false
    }
  }

  /// The digit of its Command shortcut (MA14); App settings has the Mac's own Command-comma.
  public var digit: Character? {
    switch self {
    case .status: "1"
    case .chats: "2"
    case .activity: "3"
    case .machines: "4"
    case .accounts: "5"
    case .backup: "6"
    case .programs: "7"
    default: nil
    }
  }

  /// The Board pages a page is made from: Hub settings is the Board's Chats, Household and Advanced tabs.
  public var paths: [String] {
    self == .hubSettings ? Self.settingsTabs : path.map { [$0] } ?? []
  }
  public static let settingsTabs = ["/settings/chats", "/settings/household", "/settings/advanced"]

  /// The page that shows a Board path: the page itself, for a chat's page Chats, for a worker's Activity, for a
  /// provider's Accounts, for a person's People.
  public init?(board path: String) {
    let bare = String(path.split(maxSplits: 1, whereSeparator: { $0 == "?" || $0 == "#" }).first ?? "")
    if let p = Place.allCases.first(where: { $0.paths.contains(bare) }) { self = p; return }
    if bare.hasPrefix("/chats/") { self = .chats; return }
    if bare.hasPrefix("/workers/") { self = .activity; return }
    if bare.hasPrefix("/providers/") { self = .accounts; return }
    if bare.hasPrefix("/settings/people/") { self = .people; return }
    return nil
  }
}
