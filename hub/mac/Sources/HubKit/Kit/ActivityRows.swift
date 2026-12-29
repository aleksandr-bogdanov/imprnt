import Foundation

// Activity's rows (MA24): what runs now, each answer in progress, worker and council, and what ran earlier, finished
// workers and councils and Status's history, as one list of values the table shows in its columns. Three Board pages
// make it: Chats for the answers, Workers, and Status for the history.

public struct ActivityRow: Identifiable, Hashable, Sendable {
  public enum Kind: Hashable, Sendable {
    case answer, worker, council, warning, seen, cleared, event

    public var word: String {
      switch self {
      case .answer: Lines.macKindAnswer
      case .worker: Lines.macKindWorker
      case .council: Lines.macKindCouncil
      case .warning: Lines.macKindWarning
      case .seen: Lines.macKindSeen
      case .cleared: Lines.macKindCleared
      case .event: Lines.macKindEvent
      }
    }

    public var agent: Bool { [.answer, .worker, .council].contains(self) }
  }

  /// What the filter keeps.
  public enum Show: String, CaseIterable, Sendable {
    case all, agents, events
    public var word: String {
      switch self {
      case .all: Lines.macShowAll
      case .agents: Lines.macShowAgents
      case .events: Lines.macShowEvents
      }
    }
    public func keeps(_ kind: Kind) -> Bool { self == .all || (self == .agents) == kind.agent }
  }

  public var id: String
  public var kind: Kind
  /// When it started, or when the event happened; nil for a job not started yet.
  public var at: String?
  public var endedAt: String?
  public var what: String
  /// The state in words when it is not the normal one: waiting, failed or stopped.
  public var state: String?
  /// Whether that state needs a look: a failure.
  public var bad = false
  public var chat: String
  public var chatId: Int?
  public var machine: String
  public var cost: Double?
  public var running: Bool
  public var controls: [Control]
  /// A history line's whole words, for its tooltip and its copy.
  public var help: String?
  public var work: WorkRow?

  /// How long it ran, or has run until `now`; nil when it has no start.
  public func took(now: Date) -> Double? {
    guard let start = at.flatMap(Formats.date) else { return nil }
    let end = endedAt.flatMap(Formats.date) ?? (running ? now : nil)
    return end.map { $0.timeIntervalSince(start) }
  }

  /// The Stop it offers while it runs.
  public var stop: Action? { controls.compactMap(\.action).first { $0.id == "stop" } }
}

extension ActivityRow {
  init(answer r: ChatRow) {
    self.init(id: "answer:\(r.chat)", kind: .answer, at: r.status?.since, what: r.name, chat: r.name, chatId: r.chat,
              machine: r.machine, cost: nil, running: true, controls: r.controls.filter { $0.id == "stop" }, help: r.status?.line)
  }

  init(work w: WorkRow) {
    let running = w.endedAt == nil && [.waiting, .working].contains(w.state)
    // At work and done are the normal states, for a worker and a council alike.
    // A state beside a task is one word, so the task keeps its room; the inspector has the Board's whole line.
    let state = [.working, .done].contains(w.state) ? nil : w.state == .waiting ? Lines.macWaiting : w.stateLine
    self.init(id: w.id, kind: w.kind == .council ? .council : .worker, at: w.startedAt, endedAt: w.endedAt, what: w.task, state: state,
              bad: w.state == .failed, chat: w.chat, chatId: w.chatId, machine: w.machine ?? "", cost: w.cost, running: running,
              controls: w.controls, work: w)
  }

  init(history h: HistoryRow) {
    let kind: Kind = switch h.event {
    case .raised?: .warning
    case .seen?: .seen
    case .cleared?: .cleared
    case nil: .event
    }
    let what = [h.title, h.value].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ": ")
    self.init(id: h.id, kind: kind, at: h.at, what: what, chat: "", machine: "", cost: nil, running: false, controls: [],
              help: [h.kind, what, h.times].compactMap { $0 }.joined(separator: " "))
  }
}

public struct Activity: Sendable {
  public var running: [ActivityRow]
  public var earlier: [ActivityRow]

  /// The rows from the three pages, as read now: an answer is a chat whose turn runs.
  public init(chats: ChatsView?, workers: WorkersView?, history: [HistoryRow]) {
    let answers = (chats?.rows ?? []).filter { $0.status?.kind == .answering }.map(ActivityRow.init(answer:))
    running = answers + (workers?.running ?? []).map(ActivityRow.init(work:))
    earlier = ((workers?.finished ?? []).map(ActivityRow.init(work:)) + history.map(ActivityRow.init(history:)))
      .sorted { ($0.at ?? "") > ($1.at ?? "") }
  }
}
