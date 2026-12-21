import CoreGraphics

// How Chats shares its width between the list and the conversation (MA24): the list as wide as the person dragged it,
// or as its columns need, until the conversation would read fewer than about 60 characters a line; then the list
// gives way, down to its least, and only then the conversation. The split is plain arithmetic on the width the page
// is given, so it asks the window for no width of its own: a split that did pushed the hidden widths of the sidebar
// and the inspector, which the page lies under, into the window's least width.

public enum ChatsSplit {
  /// The least the list gives way to: a name of about ten letters, a state's mark and a time.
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

  /// What the table's frame and the gaps beside its three columns take of the list's width.
  public static let tableEdges: CGFloat = 66

  /// The Chat, State and Last message columns in a list `list` points wide, for the widths their words need. Where
  /// the list is narrower than they need, the name gives way first, to about eight letters, then a state's words, down
  /// to its mark, then the Last message header, down to its times; only then the name again.
  public static let mark: CGFloat = 18
  public static func columns(list: CGFloat, state wantedState: CGFloat, last wantedLast: CGFloat, times: CGFloat)
    -> (name: CGFloat, state: CGFloat, last: CGFloat) {
    let room = list - tableEdges
    let shortName: CGFloat = 110
    if room - wantedState - wantedLast >= shortName { return (room - wantedState - wantedLast, wantedState, wantedLast) }
    if room - shortName - wantedLast >= mark { return (shortName, room - shortName - wantedLast, wantedLast) }
    let last = max(times, room - shortName - mark)
    return (max(60, room - mark - last), mark, last)
  }
}
