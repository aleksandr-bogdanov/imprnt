import Foundation

// What Copy puts on the pasteboard (P7 MA27): a table's selected rows as tab-separated lines, so they paste into a
// spreadsheet as cells, and a section of facts as "Label: value" lines, so they paste into a message as read.

public enum CopyText {
  /// Rows of cells as tab-separated lines. A tab or a line break inside a cell would split it, so it becomes a space.
  public static func tsv(_ rows: [[String]]) -> String {
    rows.map { $0.map(cell).joined(separator: "\t") }.joined(separator: "\n")
  }

  /// Facts as one "Label: value" line each; a fact with no value is left out.
  public static func facts(_ facts: [(label: String, value: String)]) -> String {
    facts.filter { !$0.value.isEmpty }.map { "\($0.label): \($0.value)" }.joined(separator: "\n")
  }

  private static func cell(_ s: String) -> String {
    s.replacingOccurrences(of: "\r\n", with: " ").map { $0 == "\t" || $0 == "\n" || $0 == "\r" ? " " : String($0) }.joined()
  }
}

/// Sorts optional values with the empty ones last whichever way the column is sorted: a chat with no message yet is
/// at the end both newest first and oldest first (decision 9).
public struct EmptyLast<Value: Comparable & Sendable>: SortComparator, Sendable {
  public var order: SortOrder = .forward
  public init(order: SortOrder = .forward) { self.order = order }

  public func compare(_ a: Value?, _ b: Value?) -> ComparisonResult {
    switch (a, b) {
    case (nil, nil): return .orderedSame
    case (nil, _): return .orderedDescending
    case (_, nil): return .orderedAscending
    case let (a?, b?):
      if a == b { return .orderedSame }
      return (a < b) == (order == .forward) ? .orderedAscending : .orderedDescending
    }
  }
}
