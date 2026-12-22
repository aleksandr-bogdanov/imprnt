import AppKit
import HubKit
import SwiftUI

// The app's own settings, kept on this Mac only, as a page in the window under This Mac (page 223's Settings,
// decision 6): the Board it uses, what it notifies, and the app's version. Each applies as it is changed.

struct AppSettingsPage: View {
  var body: some View {
    Form {
      BoardSection()
      NotifySection()
      GeneralSection()
    }
    .formStyle(.grouped)
    .navigationTitle(Place.appSettings.title)
  }
}

/// The Board's address, typed or found on this Mac and on Tailscale (MA05), whether it answers and why not (MA07).
private struct BoardSection: View {
  @Environment(AppModel.self) private var app
  @State private var typed = ""
  @FocusState private var focused: Bool

  var body: some View {
    Section {
      LabeledContent {
        HStack {
          TextField(text: $typed, prompt: Text(verbatim: "127.0.0.1:1337")) { Text(verbatim: Lines.macAddress) }
            .labelsHidden()
            .focused($focused)
            .onSubmit(use)
          Button(action: use) { Text(verbatim: Lines.macUseAddress) }
            .disabled(BoardAddress(typed) == nil || BoardAddress(typed) == app.address)
        }
      } label: {
        Text(verbatim: Lines.macAddress)
      }
      if let address = app.address {
        LabeledContent {
          if let outage = app.outage {
            Label {
              Text(markdown: outage.line(address)).textSelection(.enabled)
            } icon: {
              Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            }
          } else if app.meta != nil {
            Label {
              Text(verbatim: Lines.macConnected)
            } icon: {
              Image(systemName: "circle.fill").imageScale(.small).foregroundStyle(.green)
            }
          } else {
            ProgressView().controlSize(.small)
          }
        } label: {
          Text(verbatim: Lines.macState)
        }
      }
      if let meta = app.meta {
        LabeledContent { Text(verbatim: meta.machine).textSelection(.enabled) } label: { Text(verbatim: Lines.macMachine) }
        LabeledContent { Text(verbatim: meta.hub).textSelection(.enabled) } label: { Text(verbatim: Lines.macHubVersion) }
      }
      HStack {
        Button { Task { await app.find() } } label: { Text(verbatim: Lines.macFindBoard) }
          .disabled(app.searching)
        if app.searching {
          ProgressView().controlSize(.small)
          Text(verbatim: Lines.macLooking).foregroundStyle(.secondary)
        }
      }
      if app.found.count > 1 {
        Picker(selection: Binding(get: { app.address }, set: { picked in if let picked { Task { await app.use(picked) } } })) {
          ForEach(app.found) { found in
            HStack {
              Text(verbatim: found.machine)
              Text(verbatim: found.address.shown).foregroundStyle(.secondary)
            }
            .tag(Optional(found.address))
          }
        } label: {
          Text(verbatim: Lines.macFound)
        }
        .pickerStyle(.radioGroup)
      }
      if app.foundNone { QuietLine(text: Lines.macNoBoard) }
    } header: {
      Text(verbatim: Lines.macBoardPages)
    }
    .onAppear { typed = app.address?.shown ?? "" }
    .onChange(of: app.address) { if !focused { typed = app.address?.shown ?? "" } }
  }

  private func use() {
    guard let address = BoardAddress(typed) else { return }
    Task { await app.use(address) }
  }
}

/// What the app notifies (MA16 MA19); with the Mac's permission refused, where to give it.
private struct NotifySection: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    @Bindable var app = app
    Section {
      Toggle(isOn: $app.notifyWarnings) { Text(verbatim: Lines.macNotifyWarnings) }
      Toggle(isOn: $app.notifyQuestions) { Text(verbatim: Lines.macNotifyQuestions) }
      Toggle(isOn: $app.notifyReach) { Text(verbatim: Lines.macNotifyReach) }
      if app.notificationsAllowed == false {
        LabeledContent {
          Button {
            if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension") { NSWorkspace.shared.open(url) }
          } label: {
            Text(verbatim: Lines.macOpenSystemSettings)
          }
        } label: {
          Text(verbatim: Lines.macNotificationsOff)
        }
      }
    } header: {
      Text(verbatim: Lines.macNotifications)
    }
  }
}

/// The app's own version, as its bundle says it. Open at login joins it once the app ships with its login item (MA25).
private struct GeneralSection: View {
  private var version: String? {
    guard let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return nil }
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    return build.map { "\(short) (\($0))" } ?? short
  }

  var body: some View {
    if let version {
      Section {
        LabeledContent { Text(verbatim: version).textSelection(.enabled) } label: { Text(verbatim: Lines.macAppVersion) }
      } header: {
        Text(verbatim: Lines.macGeneral)
      }
    }
  }
}
