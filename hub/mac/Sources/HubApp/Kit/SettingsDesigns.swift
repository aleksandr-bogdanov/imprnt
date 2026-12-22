import Foundation
import HubKit

// The designs under trial for the sidebar and the household's settings, each a submenu of Design Options, with the one
// its Recommended preset picks.

extension SidebarDesign: DesignChoice {
  static let recommended = chatSetup
  static var area: String { Lines.macDesignSidebar }
  var title: String {
    switch self {
    case .today: Lines.macDesignAsToday
    case .chatSetup: Lines.macDesignChatSetup
    case .chatsGroup: Lines.macDesignChatsGroup
    case .inPlace: Lines.macDesignInPlace
    case .onePage: Lines.macDesignOnePage
    }
  }
}

/// How an advanced row is told from the others once it shows.
enum MarkingDesign: String, DesignChoice {
  case today, quiet, caption, symbol, foot, fold
  static let recommended = today
  static let area = Lines.macDesignMarking
  static let key = "design.marking"
  var title: String {
    switch self {
    case .today: Lines.macDesignAsToday
    case .quiet: Lines.macDesignQuiet
    case .caption: Lines.macDesignCaption
    case .symbol: Lines.macDesignSymbol
    case .foot: Lines.macDesignFoot
    case .fold: Lines.macDesignFold
    }
  }
}

/// How sections and settings are explained beside their tooltips.
enum ExplainingDesign: String, DesignChoice {
  case today, intros, lines, button
  static let recommended = lines
  static let area = Lines.macDesignExplaining
  static let key = "design.explaining"
  var title: String {
    switch self {
    case .today: Lines.macDesignAsToday
    case .intros: Lines.macDesignIntros
    case .lines: Lines.macDesignLines
    case .button: Lines.macDesignHelpButton
    }
  }
}

/// Which settings show at all.
enum ListDesign: String, DesignChoice {
  case today, lean
  static let recommended = lean
  static let area = Lines.macDesignList
  static let key = "design.list"
  var title: String { self == .today ? Lines.macDesignEverything : Lines.macDesignLean }

  func shows(_ key: String) -> Bool { self == .today || SettingTrial.settings[key]?.lean != false }

  /// The pick now, for Open Quickly, which offers only a setting its page would show.
  static var current: Self { UserDefaults.standard.string(forKey: key).flatMap(Self.init) ?? .today }
}
