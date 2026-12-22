import Foundation

// Times, durations and amounts as every page shows them: the server sends exact values (ISO times, seconds, US
// dollars), the app words them, in the household's zone, so a page never shows two forms of the same time (P5 MA11).

public struct Formats: Sendable {
  public var zone: TimeZone
  public var locale: Locale
  /// What "today" and "this year" are measured against.
  public var now: Date

  /// British English by default, as every word of the catalog is, so a date reads as the Board's own lines do
  /// whatever region this Mac is set to.
  public init(zone: TimeZone, locale: Locale = Locale(identifier: "en_GB"), now: Date = .now) {
    self.zone = zone
    self.locale = locale
    self.now = now
  }

  /// An ISO time from the API, with or without its fractional seconds.
  public static func date(_ iso: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: iso) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: iso)
  }

  private var calendar: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = zone
    c.locale = locale
    return c
  }

  /// A formatter from a template of fields, which the locale puts in its own order with its own separators.
  private func formatter(_ template: String) -> DateFormatter {
    let f = DateFormatter()
    f.locale = locale
    f.calendar = calendar
    f.timeZone = zone
    f.setLocalizedDateFormatFromTemplate(template)
    return f
  }

  /// A time as short as it can be told apart: today only the time, this year the day and time, older the date.
  public func time(_ date: Date) -> String {
    if calendar.isDate(date, inSameDayAs: now) { return formatter("jmm").string(from: date) }
    if calendar.isDate(date, equalTo: now, toGranularity: .year) { return formatter("dMMMjmm").string(from: date) }
    return formatter("dMMMy").string(from: date)
  }

  /// A time as a list's column shows it, as Mail does: today the time, this year the day and month, older the date in
  /// numbers ("19:38", "12 Dec", "12/12/2025"), the whole time in the cell's tooltip.
  public func listed(_ date: Date) -> String {
    if calendar.isDate(date, inSameDayAs: now) { return formatter("jmm").string(from: date) }
    if calendar.isDate(date, equalTo: now, toGranularity: .year) { return formatter("dMMM").string(from: date) }
    let f = formatter("")
    f.dateStyle = .short
    return f.string(from: date)
  }

  public func listed(_ iso: String) -> String { Self.date(iso).map(listed) ?? iso }

  /// A calendar day the API sends as "2026-12-12", told the way the locale tells a day ("Sat 12 Dec").
  public func day(_ ymd: String) -> String {
    let parse = DateFormatter()
    parse.calendar = calendar
    parse.timeZone = zone
    parse.locale = Locale(identifier: "en_US_POSIX")
    parse.dateFormat = "yyyy-MM-dd"
    guard let date = parse.date(from: ymd) else { return ymd }
    return formatter(calendar.isDate(date, equalTo: now, toGranularity: .year) ? "EEEdMMM" : "EEEdMMMy").string(from: date)
  }

  /// The time of day alone, for times told apart by a day shown beside them: "06:40".
  public func clock(_ iso: String) -> String { Self.date(iso).map { formatter("jmm").string(from: $0) } ?? iso }

  /// An API time worded short; a value that is no time is shown as sent.
  public func time(_ iso: String) -> String { Self.date(iso).map(time) ?? iso }

  /// The whole date and time, for a tooltip beside a short one.
  public func full(_ date: Date) -> String {
    formatter("EEEEdMMMMyjmm").string(from: date)
  }

  public func full(_ iso: String) -> String { Self.date(iso).map(full) ?? iso }

  /// A duration in whole minutes, with hours once it reaches one: "4 min", "2 h 10 min", "3 h".
  public static func duration(_ seconds: Double) -> String {
    if seconds < 30 { return Lines.macUnderMinute }
    let minutes = Int((seconds / 60).rounded())
    let (h, m) = (minutes / 60, minutes % 60)
    if h == 0 { return Lines.macMinutes(n: String(m)) }
    return m == 0 ? Lines.macHours(h: String(h)) : Lines.macHoursMinutes(h: String(h), m: String(m))
  }

  /// An amount in US dollars as the system words money, with the bare symbol ("$1.80"): every amount the Hub records
  /// is in dollars, so the country before it says nothing. Above nothing but under a cent, says so.
  public func amount(_ usd: Double) -> String {
    if usd > 0 && usd < 0.005 { return Lines.macUnderCent }
    return usd.formatted(.currency(code: "USD").presentation(.narrow).locale(locale))
  }
}
