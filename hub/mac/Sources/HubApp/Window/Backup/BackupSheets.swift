import HubKit
import SwiftUI

// Backup's sheets: Change the destination, with the Yandex sign-in finished in the browser and the recovery file the
// setup ends with (BK18 BK39); Restore a File from a picked copy, its outcome in the sheet (BK15 BD57); Restore a
// Machine, the steps that bring a lost machine back (BK16).

/// Change: the destinations ready to use, Use, and Yandex's sign-in. The setup's answer, the recovery file, is shown
/// once in the sheet itself (MA15).
struct DestinationSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let model: PageModel
  @State private var shown: ShownOnce?
  @State private var failed: String?
  @State private var busy = false

  var body: some View {
    let view: BackupView? = if case .backup(let v)? = model.view { v } else { nil }
    VStack(alignment: .leading, spacing: 0) {
      if let shown {
        VStack(alignment: .leading, spacing: 12) {
          if let title = shown.title { Text(verbatim: title).font(.headline) }
          ShownOnceBody(shown: shown)
        }
        .padding(20)
      } else if let pick = view?.pick {
        Form {
          Section {
            if let form = pick.form { DraftFields(model: model, form: form) }
            if let empty = pick.empty { QuietLine(text: empty) }
            if let failed { NoticeLine(notice: Notice(code: .invalid, said: failed, stays: true)) }
          } header: {
            Text(verbatim: pick.title)
          } footer: {
            QuietLine(text: pick.about)
          }
          if pick.yandex != nil || pick.signin != nil || pick.signedIn != nil {
            Section {
              if let yandex = pick.yandex {
                HStack { Spacer(); PressButton(action: yandex, model: model, source: "yandex") }
                SaidLine(model: model, source: "yandex")
              }
              if let signin = pick.signin {
                if let link = signin.link {
                  Button { app.openInBrowser(link.path) } label: { Label(link.label, systemImage: "safari") }
                }
                if let form = signin.form {
                  DraftFields(model: model, form: form)
                  if let send = model.drafts.submit(form) {
                    HStack { Spacer(); PressButton(action: send, model: model, source: "form:" + form.id, form: "form:" + form.id) }
                  }
                  SaidLine(model: model, source: "form:" + form.id)
                }
              }
              if let done = pick.signedIn { QuietLine(text: done) }
            }
          }
        }
        .formStyle(.grouped)
      }
      HStack {
        Spacer()
        if let shown {
          Button { Copy.put(shown.value) } label: { Text(verbatim: Lines.macCopy) }
          Button { dismiss() } label: { Text(verbatim: Lines.macDone) }.keyboardShortcut(.defaultAction)
        } else {
          Button(role: .cancel) { dismiss() } label: { Text(verbatim: Lines.macCancel) }
            .keyboardShortcut(.cancelAction)
          if let form = view?.pick?.form, let use = model.drafts.submit(form) {
            Button { Task { await setUp(use) } } label: {
              Text(verbatim: use.label).opacity(busy ? 0 : 1).overlay { if busy { ProgressView().controlSize(.small) } }
            }
            .keyboardShortcut(.defaultAction)
            .disabled(busy || !app.confirmed || use.fields["destination"]?.first?.isEmpty != false)
          }
        }
      }
      .padding()
    }
    .frame(width: 520)
    .onDisappear { shown = nil }
  }

  /// Use: its own press, as the recovery file it ends with is held only here; the page is read again after it.
  private func setUp(_ action: Action) async {
    guard let client = app.client, app.begin(action, on: client.address) else { return }
    busy = true
    failed = nil
    let pressed = await client.press(action)
    app.end(action, on: client.address)
    busy = false
    switch pressed {
    case .answer(.page(let page)):
      if let value = ShownOnce.of(page) { shown = value } else { failed = page.base.notice?.said ?? Lines.macPressNoAnswer }
      if let notice = page.base.notice, shown != nil { app.bar.show(notice) }
    case .answer(.error(_, let words)): failed = words
    case .answer(.said(let notice)): failed = notice.said
    default: failed = Lines.macPressNoAnswer
    }
    await model.read(again: true)
  }
}

/// Restore a File: a copy picked from every machine's, its files listed once when picked, searched here, and Restore
/// asking first. The outcome stays in the sheet; a chats copy's history opens in its own window (BD57).
struct RestoreFileSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let backup: PageModel
  @State private var copy: Int?

  var body: some View {
    let view: BackupView? = if case .backup(let v)? = backup.view { v } else { nil }
    let copies = view?.restore?.copies ?? []
    VStack(alignment: .leading, spacing: 0) {
      Form {
        Section {
          Picker(selection: $copy) {
            ForEach(copies) { Text(verbatim: $0.line).tag(Optional($0.id)) }
          } label: {
            Text(verbatim: Lines.macColCopy)
          }
        } header: {
          Text(verbatim: view?.restore?.title ?? Lines.macRestoreFile)
        } footer: {
          QuietLine(text: view?.restore?.about)
        }
      }
      .formStyle(.grouped)
      .fixedSize(horizontal: false, vertical: true)
      if let copy {
        CopyFiles(model: app.page("/backup?copy=\(copy)"), lines: view?.restore?.lines ?? [], done: { dismiss() })
          .id(copy)
      }
    }
    .frame(width: 560, height: 520)
    .onAppear { if copy == nil { copy = copies.first?.id } }
  }
}

/// One picked copy's files: read once, as opening the copy reads its archive; a read again would not list them.
private struct CopyFiles: View {
  @Environment(AppModel.self) private var app
  @Environment(\.openWindow) private var openWindow
  let model: PageModel
  let lines: [String]
  let done: () -> Void
  @State private var files: [BackupView.File]?
  @State private var search = ""
  @State private var picked: String?
  @State private var recovery: Action?

  private var source: String { "restore" }

  var body: some View {
    let view: BackupView.Picked? = if case .backup(let v)? = model.view { v.restore?.picked } else { nil }
    let shown = (files ?? []).filter { search.isEmpty || $0.shown.localizedCaseInsensitiveContains(search) }
    VStack(alignment: .leading, spacing: 8) {
      TextField(text: $search, prompt: Text(verbatim: Lines.macSearch)) { Text(verbatim: Lines.macSearch) }
        .textFieldStyle(.roundedBorder)
        .disabled(files?.isEmpty ?? true)
      List(shown, selection: $picked) { f in
        Text(verbatim: f.shown).lineLimit(1).truncationMode(.middle).help(f.shown).tag(f.file)
      }
      .listStyle(.bordered(alternatesRowBackgrounds: true))
      .overlay {
        if files == nil {
          if let refused = model.refused { ContentUnavailableView { Label(refused, systemImage: "exclamationmark.triangle") } }
          else { ProgressView() }
        } else if let empty = view?.empty, files?.isEmpty == true {
          ContentUnavailableView { Label(empty, systemImage: "doc") }
        } else if shown.isEmpty, !search.isEmpty {
          ContentUnavailableView.search(text: search)
        }
      }
      SaidLine(model: model, source: source)
      ForEach(lines, id: \.self) { QuietLine(text: $0) }
      HStack {
        if let read = view?.read, let copy = view?.copy {
          Button { openWindow(id: BackupHistoryWindow.id, value: copy) } label: { Text(verbatim: read.label) }
        }
        if let r = view?.recovery {
          Button { recovery = r } label: { Text(verbatim: r.label) }
            .disabled(!app.confirmed)
        }
        Spacer()
        Button { done() } label: { Text(verbatim: Lines.macDone) }
          .keyboardShortcut(.cancelAction)
        if let file = shown.first(where: { $0.file == picked }), let restore = file.control {
          PressButton(action: restore, model: model, source: source)
            .keyboardShortcut(.defaultAction)
        }
      }
    }
    .padding([.horizontal, .bottom], 20)
    .modifier(AskFirst(model: model))
    .task {
      model.opened = true
      await model.read()
    }
    .onChange(of: view?.files, initial: true) { _, next in if let next { files = next } }
    .sheet(item: Binding(get: { recovery.map(Shown.init) }, set: { if $0 == nil { recovery = nil } })) { ShowOnceSheet(action: $0.action).environment(app) }
  }

  private struct Shown: Identifiable {
    let action: Action
    var id: String { action.path }
  }
}

/// Restore a Machine: how a lost machine comes back from the backup with the recovery file (BK16), and the file itself.
struct RestoreMachineSheet: View {
  @Environment(AppModel.self) private var app
  @Environment(\.dismiss) private var dismiss
  let recovery: Action?
  @State private var showing = false

  var body: some View {
    let command = Lines.macRestoreMachineCommand(file: Lines.macRecoveryFileName)
    VStack(alignment: .leading, spacing: 12) {
      Text(verbatim: Lines.macRestoreMachine).font(.headline)
      Text(verbatim: Lines.macRestoreMachineAbout).foregroundStyle(.secondary)
      Text(verbatim: Lines.macRestoreMachineSave)
      Text(verbatim: Lines.macRestoreMachineRun).fixedSize(horizontal: false, vertical: true)
      HStack {
        Text(verbatim: command)
          .font(.body.monospaced())
          .textSelection(.enabled)
          .padding(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(.background.secondary, in: .rect(cornerRadius: 6))
        CopyButton(text: command).labelStyle(.iconOnly).buttonStyle(.borderless)
      }
      Text(verbatim: Lines.macRestoreMachineAfter)
      HStack {
        if recovery != nil {
          Button { showing = true } label: { Text(verbatim: Lines.macShowRecovery) }
            .disabled(!app.confirmed)
        }
        Spacer()
        Button { dismiss() } label: { Text(verbatim: Lines.macDone) }
          .keyboardShortcut(.defaultAction)
      }
    }
    .padding(20)
    .frame(width: 520)
    .sheet(isPresented: $showing) { if let recovery { ShowOnceSheet(action: recovery).environment(app) } }
  }
}

/// A chats copy's history in its own window: read once when opened, as one selectable text (BD57 P7).
struct BackupHistoryWindow: View {
  static let id = "backup-history"
  @Environment(AppModel.self) private var app
  let copy: Int?
  @State private var history: BackupView.History?
  @State private var failed: String?

  var body: some View {
    Group {
      if let history {
        if let unavailable = history.unavailable {
          ContentUnavailableView { Label(unavailable, systemImage: "clock") }
        } else {
          ReadOnlyText(text: Self.text(history))
        }
      } else if let failed {
        ContentUnavailableView { Label(failed, systemImage: "exclamationmark.triangle") }
      } else {
        ProgressView()
      }
    }
    .frame(minWidth: 480, minHeight: 360)
    .navigationTitle(history?.title ?? "")
    .task { await read() }
  }

  /// Each message as the Board gives it: who and when, the message, and its answer.
  static func text(_ h: BackupView.History) -> String {
    h.rows.map { r in
      [[r.name, r.at?.line].compactMap { $0 }.joined(separator: ", "), r.text, r.answer].compactMap { $0 }.joined(separator: "\n")
    }.joined(separator: "\n\n")
  }

  private func read() async {
    guard let copy, let client = app.client else { return }
    switch await client.read("/backup?copy=\(copy)&history=1", refresh: false) {
    case .ok(.page(.backup(let v))):
      if let h = v.restore?.picked?.history { history = h } else { failed = v.base.notice?.said ?? Lines.macPressNoAnswer }
    case .ok(.error(_, let words)): failed = words
    case .failed(let o): failed = o.line(client.address)
    default: failed = Lines.macPressNoAnswer
    }
  }
}
