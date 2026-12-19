import AppKit
import HubKit
@preconcurrency import UserNotifications

// The Mac's own notifications (MA16 MA18 MA19). The app asks once for permission; without it, it works the same and
// its settings say notifications are off. A notification carries its presses in its user info, and each gets a
// category of its own, since every warning offers other presses.

@MainActor final class Alerts: NSObject, UNUserNotificationCenterDelegate {
  /// nil until the Mac answers; false when this app may not notify.
  private(set) var allowed: Bool?
  private weak var app: AppModel?
  private var categories: [String: UNNotificationCategory] = [:]
  private var center: UNUserNotificationCenter? {
    // The notification centre needs the app's bundle: a bare build has none.
    Bundle.main.bundleIdentifier == nil ? nil : UNUserNotificationCenter.current()
  }

  func start(app: AppModel) {
    self.app = app
    guard let center else { allowed = false; return }
    center.delegate = self
    center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
      Task { @MainActor in self.allowed = granted; app.notificationsChanged() }
    }
  }

  func post(_ list: [HubNotification]) {
    guard let center, allowed == true else { return }
    for n in list {
      let content = UNMutableNotificationContent()
      content.title = n.title
      content.body = n.body
      content.userInfo = [
        "path": n.path,
        "presses": n.presses.map { ["path": $0.path, "label": $0.label, "id": $0.id, "fields": $0.fields] },
      ]
      if !n.presses.isEmpty {
        let category = "presses." + n.identity
        categories[category] = UNNotificationCategory(
          identifier: category,
          actions: n.presses.enumerated().map { i, a in
            UNNotificationAction(identifier: "press.\(i)", title: a.label, options: a.style == .danger ? [.destructive] : [])
          },
          intentIdentifiers: [])
        content.categoryIdentifier = category
      }
      center.setNotificationCategories(Set(categories.values))
      center.add(UNNotificationRequest(identifier: n.identity, content: content, trigger: nil))
    }
  }

  /// A cause that is gone takes its notification out of Notification Centre (MA17).
  func remove(_ identities: [String]) {
    guard let center, !identities.isEmpty else { return }
    center.removeDeliveredNotifications(withIdentifiers: identities)
    center.removePendingNotificationRequests(withIdentifiers: identities)
    for id in identities { categories["presses." + id] = nil }
  }

  /// A line of the app's own: the Board gone or back, a press from a notification refused.
  func say(_ line: String) {
    guard let center, allowed == true else { return }
    let content = UNMutableNotificationContent()
    content.title = line
    center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    [.banner, .list]
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    let info = response.notification.request.content.userInfo
    let path = info["path"] as? String ?? "/"
    let presses = (info["presses"] as? [[String: Any]] ?? []).map { p in
      Action(id: p["id"] as? String ?? "", label: p["label"] as? String ?? "", path: p["path"] as? String ?? "", fields: p["fields"] as? [String: [String]] ?? [:])
    }
    let chosen = response.actionIdentifier.hasPrefix("press.") ? Int(response.actionIdentifier.dropFirst(6)) : nil
    await MainActor.run {
      guard let app = self.app else { return }
      if let chosen, chosen < presses.count {
        Task { await app.pressFromNotification(presses[chosen]) }
      } else {
        app.open(path)
        app.showWindow()
      }
    }
  }
}
