import HubKit
import SwiftUI

// A chat's page, drawn natively (MA24): its state with Stop, Resume and Restart, what needs a person, and its history,
// which keeps the reader's place when messages arrive (MA26). The inspector holds its setup and the change of it,
// compaction, status in chat, between messages, Pause and Compact, and its slowest answers.

struct ChatPage: View {
  let model: PageModel
  let view: ChatView
  @SceneStorage("chat.inspector") private var inspector = true

  var body: some View {
    VStack(spacing: 0) {
      ChatHead(model: model, view: view)
      Divider()
      HistoryList(model: model, view: view)
    }
    .inspector(isPresented: $inspector) {
      ChatInspector(model: model, view: view)
        .inspectorColumnWidth(min: 320, ideal: 380, max: 520)
    }
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button { inspector.toggle() } label: {
          Label(Lines.macDetails, systemImage: "sidebar.trailing")
        }
        .help(Lines.macDetails)
        .keyboardShortcut("i", modifiers: [.command, .option])
      }
    }
  }
}

/// The chat's state, its presses, and what needs a person.
struct ChatHead: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .center, spacing: 12) {
        VStack(alignment: .leading, spacing: 3) {
          if let crumb = view.crumb {
            Button { app.open(crumb.path, browser: crumb.browser) } label: {
              Label(crumb.label, systemImage: "chevron.left")
            }
            .buttonStyle(.link)
            .font(.caption)
          }
          Text(verbatim: view.name).font(.title2.weight(.semibold)).textSelection(.enabled)
          HStack(spacing: 8) {
            StateMark(state: view.state.state, line: view.state.line).fixedSize()
            if let asOf = view.state.asOf { Text(verbatim: asOf).font(.caption).foregroundStyle(.secondary).fixedSize() }
            if let again = view.state.readAgain {
              ControlButton(control: .link(again), model: model, source: "state/" + again.id)
                .buttonStyle(.link)
                .font(.caption)
                .fixedSize()
            }
          }
          .textSelection(.enabled)
        }
        .layoutPriority(1)
        Spacer()
        VStack(alignment: .trailing, spacing: 4) {
          ControlsRow(controls: view.head, owner: "head", model: model)
          if let about = view.headAbout { Text(markdown: about).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.trailing) }
        }
      }
      ForEach(view.needs) { need in
        ItemRow(model: model, item: need, symbol: "exclamationmark.bubble")
          .padding(10)
          .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
      }
      ForEach(view.downloads) { ItemRow(model: model, item: $0, symbol: "arrow.down.circle") }
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 14)
  }
}

/// The history, oldest first and newest last as a Mac's conversation reads (the Board answers newest first). A read
/// again keeps the message at the top of what the reader sees where it was, unless they follow the newest end (MA26).
struct HistoryList: View {
  let model: PageModel
  let view: ChatView

  var body: some View {
    let history = view.history
    let messages = Array((history?.messages ?? []).reversed())
    ScrollViewReader { proxy in
      List {
        if let older = history?.older {
          Button { Task { await model.move(to: "/chats/\(view.chat)?before=\(older)") } } label: {
            Label(Lines.macOlder, systemImage: "chevron.up")
          }
          .buttonStyle(.link)
          .frame(maxWidth: .infinity)
        }
        if let moved = history?.moved {
          HStack {
            Text(markdown: moved.line).foregroundStyle(.secondary)
            ControlButton(control: .link(moved.link), model: model, source: "moved/" + moved.link.id)
          }
        }
        ForEach(Array(messages.enumerated()), id: \.element.id) { i, message in
          if i == 0 || messages[i - 1].day != message.day {
            Text(verbatim: message.day)
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.top, 6)
          }
          MessageRow(message: message)
            .id(message.id)
            .onAppear { model.visible.insert(message.id); if message.id == messages.last?.id { model.following = history?.newest ?? true } }
            .onDisappear { model.visible.remove(message.id); if message.id == messages.last?.id { model.following = false } }
        }
        if messages.isEmpty { QuietLine(text: history?.empty) }
        if history?.newest == false {
          Button { Task { await model.move(to: "/chats/\(view.chat)") } } label: {
            Label(Lines.macNewest, systemImage: "chevron.down")
          }
          .buttonStyle(.link)
          .frame(maxWidth: .infinity)
        }
      }
      .listStyle(.plain)
      .task(id: view.chat) {
        // Opened at the newest message, once the list has laid out its rows.
        try? await Task.sleep(for: .milliseconds(250))
        if let last = messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
      }
      .onChange(of: messages.last?.id) {
        if model.following, let last = messages.last { withAnimation { proxy.scrollTo(last.id, anchor: .bottom) } }
      }
      .onChange(of: model.anchor) {
        if let anchor = model.anchor { proxy.scrollTo(anchor, anchor: .top); model.anchor = nil }
      }
    }
  }
}

struct MessageRow: View {
  let message: Message

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: message.hub ? "circle.hexagongrid.fill" : "person.crop.circle.fill")
        .font(.title2)
        .foregroundStyle(message.hub ? Color.accentColor : Color.secondary)
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(verbatim: message.who).font(.body.weight(.semibold))
          Text(verbatim: message.time).font(.caption).foregroundStyle(.secondary).monospacedDigit()
          if message.cut, let mark = message.cutMark {
            Label(mark, systemImage: "scissors").font(.caption).foregroundStyle(.orange)
          }
        }
        MessageText(text: message.text)
        if let answer = message.answer {
          // The answer the Hub gave to this message, under it.
          HStack(alignment: .top, spacing: 8) {
            Image(systemName: "arrowshape.turn.up.left.fill").foregroundStyle(.tint).imageScale(.small)
            VStack(alignment: .leading, spacing: 2) {
              Text(verbatim: answer.who).font(.callout.weight(.semibold))
              MessageText(text: answer.text)
            }
          }
          .padding(10)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 8))
        }
      }
      .textSelection(.enabled)
      Spacer(minLength: 0)
    }
    .padding(.vertical, 5)
    .contextMenu { CopyButton(text: [message.text, message.answer?.text].compactMap { $0 }.joined(separator: "\n\n")) }
  }
}

/// A message's markdown-lite: its paragraphs with bold, code, strike and links, and its ``` blocks in a fixed font.
struct MessageText: View {
  let text: String

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(Self.blocks(text).enumerated()), id: \.offset) { _, block in
        if block.code {
          Text(verbatim: block.text)
            .font(.system(.callout, design: .monospaced))
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 6))
        } else {
          Text(markdown: block.text).fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  static func blocks(_ text: String) -> [(text: String, code: Bool)] {
    let fence = String(repeating: "`", count: 3)
    var out: [(String, Bool)] = []
    for (i, part) in text.components(separatedBy: fence).enumerated() {
      var piece = part
      if i % 2 == 1, let nl = piece.firstIndex(of: "\n"), !piece[..<nl].contains(" ") { piece = String(piece[piece.index(after: nl)...]) }
      piece = piece.trimmingCharacters(in: .newlines)
      if !piece.isEmpty { out.append((piece, i % 2 == 1)) }
    }
    return out
  }
}

/// The chat's own controls beside its history: setup, the change of it, compaction, status in chat, between
/// messages, and the slowest answers.
struct ChatInspector: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let view: ChatView

  var body: some View {
    Form {
      if let setup = view.setup {
        Section {
          ForEach(setup.facts) { fact in
            LabeledContent {
              HStack(spacing: 5) {
                if let state = fact.state { Image(systemName: StateMark.symbol(state)).foregroundStyle(StateMark.tint(state)) }
                Text(markdown: fact.value).textSelection(.enabled)
              }
            } label: {
              Text(verbatim: fact.label)
            }
          }
          if let p = setup.permissions { ListedRow(listed: p) }
          if let s = setup.servers { ListedRow(listed: s) }
          if let tools = view.tools { ControlButton(control: .link(tools), model: model, source: "tools") }
        } header: {
          Text(verbatim: setup.title)
        }
      }
      if let change = view.change { FormSection(model: model, form: change) }
      if let agent = view.agent {
        Section {
          Text(markdown: agent.now).textSelection(.enabled)
          if let about = agent.about { QuietLine(text: about).font(.callout) }
          ControlsRow(controls: agent.presses, owner: "agent", model: model)
        }
        if let form = agent.form { FormSection(model: model, form: form) }
      }
      if let compaction = view.compaction { FormSection(model: model, form: compaction) }
      if let progress = view.progress { FormSection(model: model, form: progress) }
      if let slowest = view.slowest {
        Section {
          ForEach(slowest.items) { answer in
            VStack(alignment: .leading, spacing: 3) {
              HStack {
                Text(verbatim: answer.took).font(.body.weight(.semibold)).monospacedDigit()
                Spacer()
                Text(verbatim: answer.times).font(.caption).foregroundStyle(.secondary)
              }
              Text(markdown: answer.text).lineLimit(3)
              ForEach(Array(answer.said.enumerated()), id: \.offset) { Text(markdown: $0.element).font(.caption).foregroundStyle(.secondary) }
              if let nothing = answer.nothing { QuietLine(text: nothing).font(.caption) }
            }
            .textSelection(.enabled)
            .contextMenu { CopyButton(text: answer.text) }
          }
          if slowest.items.isEmpty { QuietLine(text: slowest.empty) }
        } header: {
          Text(verbatim: slowest.title)
        }
      }
    }
    .formStyle(.grouped)
  }
}

/// A list of the setup, such as its permissions: folded under its label, which says how many it holds.
struct ListedRow: View {
  let listed: ChatView.Setup.Listed
  @State private var open = false

  var body: some View {
    DisclosureGroup(isExpanded: $open) {
      VStack(alignment: .leading, spacing: 3) {
        ForEach(listed.list, id: \.self) { Text(verbatim: $0).font(.system(.callout, design: .monospaced)) }
      }
      .textSelection(.enabled)
      .frame(maxWidth: .infinity, alignment: .leading)
    } label: {
      Text(verbatim: listed.label)
    }
    .contextMenu { CopyButton(text: listed.list.joined(separator: "\n")) }
  }
}
