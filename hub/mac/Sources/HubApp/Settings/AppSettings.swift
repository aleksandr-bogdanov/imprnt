import AppKit
import HubKit
import SwiftUI

// The app's own settings, kept on this Mac only: the Board's address and what it notifies (page 223's Settings).

struct AppSettings: View {
  var body: some View {
    TabView {
      BoardSettings()
        .tabItem { Label(Lines.macBoardAddress, systemImage: "network") }
      NotifySettings()
        .tabItem { Label(Lines.macNotifications, systemImage: "bell.badge") }
    }
    .frame(width: 520)
    .fixedSize(horizontal: false, vertical: true)
    // Opened from the menu while the app has no window, Settings comes forward as the Mac's own settings windows do.
    .onAppear { NSApp.activate(ignoringOtherApps: true) }
  }
}

struct BoardSettings: View {
  var body: some View {
    Form {
      AddressForm()
    }
    .formStyle(.grouped)
  }
}

/// The Board's address: typed, or found on this Mac and on Tailscale (MA05), with why it does not answer (MA07).
struct AddressForm: View {
  @Environment(AppModel.self) private var app
  @State private var typed = ""
  @FocusState private var focused: Bool

  var body: some View {
    Section {
      HStack {
        TextField(text: $typed, prompt: Text(verbatim: "127.0.0.1:1337")) { Text(verbatim: Lines.macBoardAddress) }
          .focused($focused)
          .onSubmit(use)
        Button(action: use) { Text(verbatim: Lines.macUseAddress) }
          .disabled(BoardAddress(typed) == nil || BoardAddress(typed) == app.address)
      }
      if let address = app.address {
        if let outage = app.outage {
          NoticeLine(notice: Notice(code: .invalid, said: outage.line(address), stays: true))
        } else if let meta = app.meta {
          LabeledContent { Text(verbatim: meta.hub).textSelection(.enabled) } label: {
            Label { Text(verbatim: meta.machine) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
          }
        }
      }
    }
    Section {
      HStack {
        Button { Task { await app.find() } } label: { Text(verbatim: Lines.macFindBoard) }
          .disabled(app.searching)
        if app.searching {
          ProgressView().controlSize(.small)
          Text(verbatim: Lines.macLooking).foregroundStyle(.secondary)
        }
      }
      if app.found.count > 1 {
        Text(verbatim: Lines.macPickBoard(machines: app.found.map(\.machine).joined(separator: ", ")))
        ForEach(app.found) { found in
          Button { Task { await app.use(found.address) } } label: {
            LabeledContent { Text(verbatim: found.address.shown) } label: { Text(verbatim: found.machine) }
          }
          .buttonStyle(.plain)
        }
      }
      if app.foundNone { QuietLine(text: Lines.macNoBoard) }
    }
    .onAppear { typed = app.address?.shown ?? "" }
    .onChange(of: app.address) { if !focused { typed = app.address?.shown ?? "" } }
  }

  private func use() {
    guard let address = BoardAddress(typed) else { return }
    Task { await app.use(address) }
  }
}

struct NotifySettings: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var app = app
    Form {
      Section {
        Toggle(isOn: $app.notifyWarnings) { Text(verbatim: Lines.macNotifyWarnings) }
        Toggle(isOn: $app.notifyQuestions) { Text(verbatim: Lines.macNotifyQuestions) }
        Toggle(isOn: $app.notifyReach) { Text(verbatim: Lines.macNotifyReach) }
      }
      if app.notificationsAllowed == false {
        Section { NoticeLine(notice: Notice(code: .said, said: Lines.macNotificationsOff)) }
      }
    }
    .formStyle(.grouped)
  }
}

/// The window before any Board answers: find it, or type its address (MA05).
struct FindBoard: View {
  var body: some View {
    Form { AddressForm() }
      .formStyle(.grouped)
      .frame(maxWidth: 560)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
