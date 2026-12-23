import HubKit
import SwiftUI

// Progress in chat as rows of a form's section, in each design under trial: the household's page and a chat's side panel
// draw the same rows. Every control is the Mac's own; only the picture of the chat is drawn by hand (ChatPicture).
//
// - preview: two rows like any other, and a disclosure row under them that opens the preview.
// - popover: one row that says both choices, and a button that opens the preview with the choices under it.
// - words: two rows, each with what the chat would say as its caption.

enum ProgressDesign: String, DesignChoice {
  case preview, popover, words

  static let recommended = preview
  static let area = Lines.macSectionStatusInChat
  static let key = "design.progress"

  var title: String {
    switch self {
    case .preview: Lines.macDesignPreview
    case .popover: Lines.macDesignPopover
    case .words: Lines.macDesignWords
    }
  }
}

struct ProgressRows: View {
  let design: ProgressDesign
  let form: ProgressForm
  /// The chat's platform; on the household's page, which has chats on both, the preview offers both.
  var platform: ProgressScene.Platform?

  var body: some View {
    switch design {
    case .preview: PreviewBelow(form: form, platform: platform)
    case .popover: PreviewPopover(form: form, platform: platform)
    case .words: ForEach(ProgressPart.allCases) { ProgressRow(form: form, part: $0, example: true) }
    }
  }
}

/// One question as its row, drawn and behaving as ApplyRow does a choice: the name, the stock pop-up menu, the
/// household's value in secondary text while it is followed, and Use Household Default at the menu's end.
struct ProgressRow: View {
  let form: ProgressForm
  let part: ProgressPart
  /// Whether the row's caption says what the chat would.
  var example = false
  var picked: () -> Void = {}
  @AppStorage("hubSettings.advanced") private var advanced = false
  @AppStorage("hubSettings.fine") private var fine = false

  var body: some View {
    let follows = form.follows(part)
    VStack(alignment: .leading, spacing: example ? 0 : 4) {
      LabeledContent {
        Picker(selection: Binding(get: { follows ? ProgressForm.household : part.answer(form.choices) }, set: { form.pick(part, $0); picked() })) {
          ForEach(form.offered(part, raw: advanced && fine), id: \.self) { Text(verbatim: form.name(part, $0)).tag($0) }
          if form.canFollow {
            Divider()
            Text(verbatim: Lines.macUseHouseholdDefault).tag(ProgressForm.household)
          }
        } label: {
          Text(verbatim: part.title)
        } currentValueLabel: {
          if follows { Text(verbatim: form.name(part)).foregroundStyle(.secondary) } else { Text(verbatim: form.name(part)) }
        }
        .labelsHidden()
      } label: {
        HStack(spacing: 6) {
          Text(verbatim: part.title)
          if form.applying(part) { ProgressView().controlSize(.small) }
        }
      }
      .disabled(form.locked)
      .contextMenu {
        if form.differs(part) {
          Button { form.reset(part); picked() } label: { Text(verbatim: Lines.macResetToDefault) }.disabled(form.locked)
        }
      }
      // Under the whole row, not in its label, so a side panel does not break its lines.
      if example {
        Text(verbatim: Lines.macProgressExample(shown: ProgressScene(form.choices, on: .discord, at: part.still).lines.joined(separator: "\n")))
          .font(.caption).foregroundStyle(.secondary)
      }
      if let refused = form.refused(part) {
        if refused.code == .stale { Stale(now: form.held(part)) { form.again(part) } } else { NoticeLine(notice: refused) }
      }
    }
  }
}

/// Two rows, and Preview under them, closed until it is asked for. Opening it plays the reply once, and a choice
/// changed while it is open plays the part it changes.
private struct PreviewBelow: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform?
  @Environment(\.progressStage) private var stage
  @State private var open = false
  @State private var run: ProgressRun?

  var body: some View {
    ForEach(ProgressPart.allCases) { part in
      ProgressRow(form: form, part: part) { if open { run = .next(run, from: part.start) } }
    }
    Fold(isExpanded: Binding(get: { open }, set: { open = $0; run = $0 ? .next(run) : nil })) {
      ProgressPreview(choices: form.choices, platform: platform, run: $run)
    } label: {
      Text(verbatim: Lines.macProgressPreview)
    }
    .onAppear { if stage.open { open = true } }
  }
}

/// One row that says both choices, and Change, which opens them beside the preview.
private struct PreviewPopover: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform?
  @State private var open = false

  var body: some View {
    LabeledContent {
      Button { open = true } label: { Text(verbatim: Lines.macProgressChange) }
        // In a side panel it opens over the conversation, where there is room for it.
        .popover(isPresented: $open, arrowEdge: platform == nil ? .bottom : .leading) { ProgressPopover(form: form, platform: platform) }
    } label: {
      let working = Lines.macProgressWorkingLine(choice: form.name(.working)), after = Lines.macProgressAfterLine(choice: form.name(.after))
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: working).foregroundStyle(form.follows(.working) ? .secondary : .primary)
        Text(verbatim: after).foregroundStyle(form.follows(.after) ? .secondary : .primary)
      }
    }
  }
}

/// The preview over the two rows it shows, so a menu that opens never covers it. It plays as it opens.
struct ProgressPopover: View {
  let form: ProgressForm
  let platform: ProgressScene.Platform?
  @State private var run: ProgressRun?

  var body: some View {
    Form {
      Section { ProgressPreview(choices: form.choices, platform: platform, run: $run) }
      Section { ForEach(ProgressPart.allCases) { part in ProgressRow(form: form, part: part) { run = .next(run, from: part.start) } } }
    }
    .formStyle(.grouped)
    .scrollDisabled(true)
    .fixedSize(horizontal: false, vertical: true)
    .frame(width: 440)
    .onAppear { run = .next(nil) }
  }
}
