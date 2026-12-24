import HubKit
import SwiftUI

// The selected person (MA24), from their own page: Setup (their name, renamed on Return; Runs on, saved together with
// Save; harvest, applied as it changes; councils, saved with Save; and their tool logins, selected on Accounts), Quiet
// hours (applied as they change, the late warnings folded), Mail (their mailboxes with their presses, how their mail is
// read, saved with Save, and a new mailbox in a sheet), and Plugins (each with its switch for all chats and for each
// chat, Edit, and New Plugin, each in a sheet).

struct PersonInspector: View {
  static let tabs = [
    InspectorTab(id: "setup", title: Lines.macSetup),
    InspectorTab(id: "quiet", title: Lines.macQuietHours),
    InspectorTab(id: "mail", title: Lines.mailHeading),
    InspectorTab(id: "plugins", title: Lines.macPlugins),
  ]

  @Environment(AppModel.self) private var app
  let person: Int
  let tab: String
  @State private var editing: BoardForm?

  var body: some View {
    let model = app.page("/settings/people/\(person)")
    Group {
      if case .person(let view)? = model.view {
        Form {
          switch tab {
          case "quiet": quiet(view, model)
          case "mail": mail(view, model)
          case "plugins": plugins(view, model)
          default: setup(view, model)
          }
        }
        .formStyle(.grouped)
      } else {
        PageContent(model: model)
      }
    }
    .readsAgain(model)
    .modifier(AskFirst(model: model))
    .sheet(item: $editing) { FormSheet(model: model, form: $0).environment(app) }
  }

  // MARK: - Setup

  @ViewBuilder private func setup(_ view: PersonView, _ model: PageModel) -> some View {
    Section {
      if let rename = view.rename, let input = rename.inputs.first { ApplyRow(model: model, form: rename, input: input) }
      if let needs = view.needs { QuietLine(text: needs) }
    } footer: {
      QuietLine(text: view.about)
    }
    if let runs = view.runsOn, let form = runs.form { SaveSection(model: model, form: form, lines: [runs.note, runs.only].compactMap { $0 }) }
    if let login = view.runsOn?.login {
      Section {
        LabeledContent {
          if let link = login.link { Button { app.open(link.path, browser: link.browser) } label: { Text(verbatim: link.label) }.buttonStyle(.link) }
        } label: {
          Text(verbatim: login.line)
        }
      }
    }
    if let harvest = view.harvest {
      Section {
        ForEach(harvest.inputs) { ApplyRow(model: model, form: harvest, input: $0) }
      } header: {
        Text(verbatim: harvest.title)
      }
    }
    if let councils = view.councils { SaveSection(model: model, form: councils, lines: councils.lines) }
    if let tools = view.tools {
      Section {
        Button { app.account = "tools:\(person)"; app.go(.accounts) } label: {
          Text(verbatim: tools.logins.count == 1 ? Lines.macToolLoginsCountOne : Lines.macToolLoginsCount(n: String(tools.logins.count)))
        }
        .buttonStyle(.link)
        .help(tools.about)
      }
    }
  }

  // MARK: - Quiet hours

  @ViewBuilder private func quiet(_ view: PersonView, _ model: PageModel) -> some View {
    if let q = view.quiet, let form = q.form {
      let limits = Set(q.limits?.names ?? [])
      let custom = model.drafts.value(form.inputs.first { $0.name == "important-mode" } ?? form.inputs[0], in: form).first == "custom"
      Section {
        ForEach(form.inputs.filter { !limits.contains($0.name) && ($0.kind != .checks || custom) }) { ApplyRow(model: model, form: form, input: $0) }
      } header: {
        Text(verbatim: form.title)
      } footer: {
        QuietLine(text: q.hint)
      }
      if let l = q.limits {
        Section {
          Fold {
            ForEach(form.inputs.filter { limits.contains($0.name) }) { ApplyRow(model: model, form: form, input: $0) }
          } label: {
            Text(verbatim: l.title).help(l.about)
          }
        }
      }
    }
  }

  // MARK: - Mail

  @ViewBuilder private func mail(_ view: PersonView, _ model: PageModel) -> some View {
    if let mail = view.mail {
      ForEach(mail.boxes) { box in
        MailItem(item: box.item, model: model) {
          if let form = box.password { Button { editing = form } label: { Text(verbatim: form.title) } }
        }
      }
      if let choose = mail.choose { SaveSection(model: model, form: choose) }
      ForEach(mail.saves) { MailItem(item: $0, model: model) { EmptyView() } }
      Section {
        if let empty = mail.empty { QuietLine(text: empty) }
        if let connect = mail.connect { Button { editing = connect } label: { Text(verbatim: connect.title) } }
      } footer: {
        QuietLine(text: mail.about)
      }
    }
  }

  // MARK: - Plugins

  @ViewBuilder private func plugins(_ view: PersonView, _ model: PageModel) -> some View {
    if let p = view.plugins {
      Section {
        if let over = p.over { NoticeLine(notice: Notice(code: .invalid, said: over, stays: true)) }
        QuietLine(text: p.unread ?? p.empty)
        if let add = p.add { Button { editing = add } label: { Text(verbatim: Lines.macNewPlugin) } }
      } header: {
        Text(verbatim: p.title)
      } footer: {
        VStack(alignment: .leading, spacing: 4) {
          QuietLine(text: p.about)
          if let old = p.old { QuietLine(text: old) }
        }
      }
      ForEach(p.items) { item in
        Section {
          if let all = item.all, let input = all.inputs.first { switchRow(model, all, input, label: Lines.macAllChats) }
          if !item.chats.isEmpty {
            Fold {
              ForEach(item.chats) { c in
                if let form = c.form, let input = form.inputs.first { switchRow(model, form, input, label: c.chat) }
              }
            } label: {
              Text(verbatim: Lines.macEachChat)
            }
          }
          if let edit = item.edit { Button { editing = edit } label: { Text(verbatim: edit.title) } }
        } header: {
          LabeledContent { Text(verbatim: item.kindLine).foregroundStyle(.secondary) } label: { Text(verbatim: item.name) }
        } footer: {
          QuietLine(text: item.where)
        }
      }
    }
  }

  /// A plugin's switch: its choices as segments, each sent once picked.
  private func switchRow(_ model: PageModel, _ form: BoardForm, _ input: Input, label: String) -> some View {
    var shown = input
    shown.label = label
    return ApplyRow(model: model, form: form, input: shown)
  }
}

/// A mailbox, or a copy of one: its state with its first line, its other lines, and its presses.
private struct MailItem<Extra: View>: View {
  let item: Item
  let model: PageModel
  @ViewBuilder var extra: () -> Extra

  var body: some View {
    Section {
      StateMark(state: item.state, line: item.lines.first).textSelection(.enabled)
      ForEach(item.lines.dropFirst(), id: \.self) { QuietLine(text: $0) }
      ControlsRow(controls: item.controls, owner: item.id, model: model)
      extra()
    } header: {
      Text(verbatim: item.title)
    } footer: {
      if let subtitle = item.subtitle { QuietLine(text: subtitle) }
    }
  }
}

/// A group of settings saved together with Save, its lines under it.
private struct SaveSection: View {
  let model: PageModel
  let form: BoardForm
  var lines: [String] = []

  var body: some View {
    Section {
      DraftFields(model: model, form: form)
      HStack {
        Spacer()
        if let submit = model.drafts.submit(form) {
          PressButton(action: submit, model: model, source: "form:" + form.id, form: "form:" + form.id)
            .disabled(!model.drafts.editing(form))
        }
      }
      SaidLine(model: model, source: "form:" + form.id)
    } header: {
      Text(verbatim: form.title)
    } footer: {
      VStack(alignment: .leading, spacing: 4) {
        if let about = form.about { QuietLine(text: about) }
        ForEach(lines, id: \.self) { QuietLine(text: $0) }
      }
    }
  }
}
