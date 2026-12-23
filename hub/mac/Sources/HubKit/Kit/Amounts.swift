import Foundation

// How long and how much, in words: a time in the units a person says it in (60 minutes is 1 hour), a share in percent,
// anything else as a number in this Mac's own format with the Board's unit after it (200,000 tokens).

public enum Amounts {
  public static func words(_ value: String, measure: String?, unit: String?, locale: Locale = .autoupdatingCurrent) -> String {
    guard let n = Double(value) else { return value }
    let seconds: [String: Double] = ["seconds": 1, "minutes": 60, "hours": 3600, "days": 86_400]
    if let each = seconds[measure ?? ""] { return duration { $0.string(from: n * each) } ?? value }
    if measure == "years" { return duration { $0.allowedUnits = .year; return $0.string(from: DateComponents(year: Int(n))) } ?? value }
    if measure == "percent" { return (n / 100).formatted(.percent.locale(locale)) }
    return [n.formatted(.number.locale(locale)), unit].compactMap { $0 }.joined(separator: " ")
  }

  /// A length of time, worded in British English as every line of the catalog is.
  private static func duration(_ string: (DateComponentsFormatter) -> String?) -> String? {
    let f = DateComponentsFormatter()
    f.unitsStyle = .full
    f.allowedUnits = [.day, .hour, .minute, .second]
    f.zeroFormattingBehavior = .dropAll
    var c = Calendar(identifier: .gregorian)
    c.locale = Locale(identifier: "en_GB")
    // In a zone whose clocks change, 90 days would come to an hour more or less.
    c.timeZone = TimeZone(secondsFromGMT: 0)!
    f.calendar = c
    return string(f)
  }
}

extension Input {
  /// A value of this input as its row shows it.
  public func worded(_ value: String) -> String {
    if kind == .modes {
      let (mode, number) = Self.mode(of: value)
      guard let m = modes.first(where: { $0.value == mode }) else { return value }
      return [m.label, m.amount.map { $0.worded(number) }].compactMap { $0 }.joined(separator: ", ")
    }
    if let label = (choices + suggestions).first(where: { $0.value == value })?.label { return label }
    return kind == .number && !value.isEmpty ? Amounts.words(value, measure: measure, unit: unit(beside: value)) : value
  }

  /// The unit beside a value, singular beside 1.
  public func unit(beside value: String) -> String? { value == "1" ? unitOne ?? unit : unit }

  /// A `modes` value in its two parts: which of its ways, and that way's number.
  public static func mode(of value: String) -> (String, String) {
    let parts = value.split(separator: " ", maxSplits: 1).map(String.init)
    return (parts.first ?? "", parts.count > 1 ? parts[1] : "")
  }
}

extension Input.Amount {
  public func worded(_ value: String) -> String { Amounts.words(value, measure: measure, unit: unit(beside: value)) }
  public func unit(beside value: String) -> String { value == "1" ? unitOne ?? unit : unit }
}

extension BoardForm {
  /// Whether an input does something now: always, or only while another of the form holds one of its values. `now` is
  /// what that other input shows.
  public func asks(_ input: Input, now: (Input) -> [String] = { $0.value }) -> Bool {
    guard let when = input.when, let other = inputs.first(where: { $0.name == when.input }) else { return true }
    return now(other).contains { when.values.contains($0) }
  }
}
