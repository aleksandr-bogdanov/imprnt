import AppKit
import HubKit
@preconcurrency import UserNotifications

// The Mac's own notifications (MA16 MA18 MA19). The app asks once for permission; without it, it works the same and
// its settings say notifications are off. A notification carries its Board and its presses, whole, in its user info,
// and each gets a category of its own, since every warning offers other presses. The Mac keeps categories only as one
// set the app hands it, so the set is rebuilt from the notifications still shown when the app starts.

@MainActor final class Alerts: NSObject, UNUserNotificationCenterDelegate {
  /// nil until the Mac answers; false when this app may not notify.
  private(set) var allowed: Bool?
  private weak var app: AppModel?
  private var categories: [String: UNNotificationCategory] = [:]
  private var settling: Task<Void, Never>?
  private var center: UNUserNotificationCenter? {
    // The notification centre needs the app's bundle: a bare build and a test have none.
    Bundle.main.bundleURL.pathExtension == "app" ? UNUserNotificationCenter.current() : nil
  }

  func start(app: AppModel) {
    self.app = app
    guard let center else { allowed = false; return }
    center.delegate = self
    settling = Task {
      _ = try? await center.requestAuthorization(options: [.alert, .sound])
      await check()
      for n in await center.deliveredNotifications() {
        let content = n.request.content
        if !content.categoryIdentifier.isEmpty { categories[content.categoryIdentifier] = Self.category(content.categoryIdentifier, Self.presses(content.userInfo)) }
      }
      center.setNotificationCategories(Set(categories.values))
    }
    // Permission can be given or taken in System Settings while the app runs.
    NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
      Task { @MainActor in await self.check() }
    }
  }

  /// Waits for the Mac's first answer about notifications.
  func ready() async { await settling?.value }

  private func check() async {
    guard let center else { return }
    let status = await center.notificationSettings().authorizationStatus
    allowed = status == .authorized || status == .provisional
    app?.notificationsChanged()
  }

  /// A notification's id on the Mac: its Board and its cause, so two Boards' warnings never take each other's place.
  private static func id(_ identity: String, _ board: BoardAddress) -> String { board.shown + " " + identity }

  func post(_ list: [HubNotification], board: BoardAddress) {
    guard let center, allowed == true else { return }
    for n in list {
      let content = UNMutableNotificationContent()
      content.title = n.title
      content.body = n.body
      content.userInfo = [
        "board": board.shown,
        "path": n.path,
        "presses": n.presses.compactMap { try? JSONEncoder().encode($0) },
      ]
      if !n.presses.isEmpty {
        let category = "presses." + Self.id(n.identity, board)
        categories[category] = Self.category(category, n.presses)
        content.categoryIdentifier = category
        center.setNotificationCategories(Set(categories.values))
      }
      center.add(UNNotificationRequest(identifier: Self.id(n.identity, board), content: content, trigger: nil))
    }
  }

  private static func category(_ id: String, _ presses: [Action]) -> UNNotificationCategory {
    UNNotificationCategory(
      identifier: id,
      actions: presses.enumerated().map { i, a in
        UNNotificationAction(identifier: "press.\(i)", title: a.label, options: a.style == .danger ? [.destructive] : [])
      },
      intentIdentifiers: [])
  }

  /// The presses a notification carries, each as the Board offered it, its time to answer included.
  nonisolated private static func presses(_ info: [AnyHashable: Any]) -> [Action] {
    (info["presses"] as? [Data] ?? []).compactMap { try? JSONDecoder().decode(Action.self, from: $0) }
  }

  /// A cause that is gone takes its notification out of Notification Centre (MA17).
  func remove(_ identities: [String], board: BoardAddress) {
    guard let center, !identities.isEmpty else { return }
    let ids = identities.map { Self.id($0, board) }
    center.removeDeliveredNotifications(withIdentifiers: ids)
    center.removePendingNotificationRequests(withIdentifiers: ids)
    for id in ids { categories["presses." + id] = nil }
  }

  /// A line of the app's own: the Board gone or back, or a press from a notification or the menu refused, titled with
  /// the thing it was for.
  func say(_ line: String, about thing: String? = nil) {
    guard let center, allowed == true else { return }
    let content = UNMutableNotificationContent()
    if let thing { content.title = thing; content.body = line } else { content.title = line }
    center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .list]
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let info = response.notification.request.content.userInfo
    let path = info["path"] as? String ?? "/"
    let board = info["board"] as? String ?? ""
    let presses = Self.presses(info)
    let thing = response.notification.request.content.title
    let chosen = response.actionIdentifier.hasPrefix("press.") ? Int(response.actionIdentifier.dropFirst(6)) : nil
    await MainActor.run {
      guard let app = self.app else { return }
      if let chosen, chosen < presses.count {
        Task { await app.pressFromNotification(presses[chosen], board: board, about: thing) }
      } else {
        app.open(path)
      }
    }
  }
}
