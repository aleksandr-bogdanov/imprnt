import Foundation

// The window's pages (MA09), each named and placed in the sidebar by the structure in use (SidebarDesign). A page is the app's own; the Board path beside it is the
// Board page it shows, or opens in the browser while the app does not draw it yet (MA24).

public enum Place: String, CaseIterable, Hashable, Sendable, Identifiable {
  case status, chats, activity
  case machines, accounts, backup
  case presets, people, hubSettings
  case programs, appSettings
  /// Hub settings divided, in the structures that divide it.
  case chatDefaults, householdRules, charts

  public var id: String { rawValue }

  public var title: String { SidebarDesign.current.title(self) }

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
    case .hubSettings, .chatDefaults: "/settings/chats"
    case .householdRules, .charts: "/settings/household"
    case .programs, .appSettings: nil
    }
  }

  /// Whether the app draws the page itself; the others show their name and Open in Browser until they are built.
  public var native: Bool {
    switch self {
    case .status, .chats, .activity, .machines, .accounts, .backup, .presets, .people, .hubSettings, .programs, .appSettings, .chatDefaults, .householdRules, .charts: true
    }
  }

  /// The digit of its Command shortcut (MA14); App settings has the Mac's own Command-comma.
  public var digit: Character? { SidebarDesign.current.digit(self) }

  /// The Board pages a page is made from: its own, and the settings tabs where it holds settings.
  public var paths: [String] {
    let own = path.map { [$0] } ?? []
    return SidebarDesign.current.holdsSettings(self) ? own + Self.settingsTabs.filter { !own.contains($0) } : own
  }
  public static let settingsTabs = ["/settings/chats", "/settings/household"]

  /// The page that shows a Board path: the page itself, for a chat's page Chats, for a worker's Activity, for a
  /// provider's Accounts, for a person's People.
  public init?(board path: String) {
    let bare = String(path.split(maxSplits: 1, whereSeparator: { $0 == "?" || $0 == "#" }).first ?? "")
    let design = SidebarDesign.current
    // The settings tabs open where the structure in use has most of them.
    if bare == Self.settingsTabs[0] { self = design.page(group: "settings:chats:agent", key: "preset"); return }
    if bare == Self.settingsTabs[1] { self = design.page(group: "settings:household:permissions", key: "ownPrograms"); return }
    if let p = design.places.first(where: { $0.path == bare }) { self = p; return }
    if bare.hasPrefix("/chats/") { self = .chats; return }
    if bare.hasPrefix("/workers/") { self = .activity; return }
    if bare.hasPrefix("/providers/") { self = .accounts; return }
    if bare.hasPrefix("/settings/people/") { self = .people; return }
    return nil
  }
}
