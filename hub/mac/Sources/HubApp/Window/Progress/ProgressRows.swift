import HubKit
import SwiftUI

// Progress in chat as rows of a form's section, the same on the household's page and in a chat's side panel: a row for
// each question, and a preview that opens under them. Every control is the Mac's own; only the picture of the chat is
// drawn by hand (ChatPicture).

/// Two rows, and Preview under them, as the person last left it: on the household's page it starts open, on its still
/// picture; in a chat's panel closed, where a picture would draw the eye from the other settings. Opening it plays the
/// reply once, and a choice changed while it is open plays the part it changes.
struct ProgressRows: View {
  let form: ProgressForm
  /// The chat's platform; on the household's page, which has chats on both, the preview offers both.
  let platform: ProgressScene.Platform?
  @Environment(\.progressMoment) private var stands
  @AppStorage private var kept: Bool
  @State private var run: ProgressRun?

  init(form: ProgressForm, platform: ProgressScene.Platform? = nil) {
    self.form = form
    self.platform = platform
    _kept = AppStorage(wrappedValue: platform == nil, platform == nil ? "progress.preview.household" : "progress.preview.chat")
  }

  private var open: Bool { kept || stands != nil }

  var body: some View {
    ForEach(ProgressPart.allCases) { part in
      ProgressRow(form: form, part: part) { if open { run = .next(run, from: part.start) } }
    }
    Fold(isExpanded: Binding(get: { open }, set: { kept = $0; run = $0 ? .next(run) : nil })) {
      ProgressPreview(choices: form.choices, platform: platform, run: $run)
    } label: {
      Text(verbatim: Lines.macProgressPreview)
    }
  }
}

/// One question as its row, drawn and behaving as ApplyRow does a choice: the name, the stock pop-up menu, the
/// household's value in secondary text while it is followed, and Use Household Default at the menu's end.
struct ProgressRow: View {
  let form: ProgressForm
  let part: ProgressPart
  var picked: () -> Void = {}

  var body: some View {
    let follows = form.follows(part)
    VStack(alignment: .leading, spacing: 4) {
      LabeledContent {
        Picker(selection: Binding(get: { follows ? ProgressForm.household : form.choices[part.setting] }, set: { form.pick(part, $0); picked() })) {
          ForEach(form.offered(part), id: \.self) { Text(verbatim: form.name(part, $0)).tag($0) }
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
      if let refused = form.refused(part) {
        if refused.code == .stale { Stale(now: form.held(part)) { form.again(part) } } else { NoticeLine(notice: refused) }
      }
    }
  }
}
