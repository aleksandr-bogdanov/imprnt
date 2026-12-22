import CoreGraphics

// How Chats shares its width between the list and the conversation (MA24): the list as wide as the person dragged it,
// or as its columns need, until the conversation would read fewer than about 60 characters a line; then the list
// gives way, down to its least, and only then the conversation. The split is plain arithmetic on the width the page
// is given, so it asks the window for no width of its own: a split that did pushed the hidden widths of the sidebar
// and the inspector, which the page lies under, into the window's least width.

public enum ChatsSplit {
  /// The list's width until it is dragged: a name of about twenty letters with its symbol, and a time beside it.
  public static let idealList: CGFloat = 300
  /// The least the list gives way to: a name of about fifteen letters and a time.
  public static let leastList: CGFloat = 220
  /// The most the list is dragged to.
  public static let mostList: CGFloat = 640
  /// What the conversation keeps before the list gives way: about 60 characters a line.
  public static let comfortable: CGFloat = 420

  /// The list's width in `room`, the page's whole width, for the width the person wants.
  public static func list(room: CGFloat, wanted: CGFloat) -> CGFloat {
    let kept = min(max(wanted, leastList), mostList)
    return max(0, min(room, max(leastList, min(kept, room - comfortable))))
  }

  /// The width a drag of the divider by `by` points asks for, from the list's width shown when the drag began.
  public static func dragged(from shown: CGFloat, by: CGFloat) -> CGFloat {
    min(max(shown + by, leastList), mostList)
  }
}
