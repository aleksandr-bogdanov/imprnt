import Foundation
import HubKit

// The designs under trial for the sidebar, a submenu of Design Options, with the one its Recommended preset picks.

extension SidebarDesign: DesignChoice {
  static let recommended = onePage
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
