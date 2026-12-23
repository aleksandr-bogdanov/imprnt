import HubKit
import SwiftUI

// Progress in chat, in each of the designs under trial. A page draws the section with the design as a value; each is
// a set of rows in the page's own form section, over the same settings.

enum ProgressDesign: String, DesignChoice {
  case today, twoQuestions, storyboard, preview, tiles, styles, rows, popover, timeline, compare

  static let recommended = timeline
  static let area = Lines.macSectionStatusInChat
  static let key = "design.progress"

  var title: String {
    switch self {
    case .today: Lines.macDesignToday
    case .twoQuestions: Lines.macDesignTwoQuestions
    case .storyboard: Lines.macDesignStoryboard
    case .preview: Lines.macDesignPreview
    case .tiles: Lines.macDesignTiles
    case .styles: Lines.macDesignStyles
    case .rows: Lines.macDesignRows
    case .popover: Lines.macDesignPopover
    case .timeline: Lines.macDesignTimeline
    case .compare: Lines.macDesignCompare
    }
  }

  /// A line under the section where the choices leave one without effect; the two questions, however drawn, never do.
  @MainActor func note(_ form: ProgressForm) -> String? {
    [.today, .twoQuestions, .storyboard, .styles, .timeline].contains(self) ? nil : form.note
  }
}

/// The same in a chat's inspector, 340 points wide, where only these keep their pictures readable.
enum ChatProgressDesign: String, DesignChoice {
  case today, twoQuestions, storyboard, timeline

  static let recommended = timeline
  static let area = Lines.macDesignChatProgress
  static let key = "design.chatProgress"

  var design: ProgressDesign {
    switch self {
    case .today: .today
    case .twoQuestions: .twoQuestions
    case .storyboard: .storyboard
    case .timeline: .timeline
    }
  }
  var title: String { design.title }
}

struct ProgressRows: View {
  let design: ProgressDesign
  let form: ProgressForm
  /// The chat's platform; on the household's page, which has chats on both, the person picks which to see.
  var chatPlatform: ProgressScene.Platform?
  var narrow = false
  @AppStorage("progress.platform") private var shownIn = ProgressScene.Platform.discord

  var body: some View {
    let platform = chatPlatform ?? shownIn
    Group {
      switch design {
      case .today: ForEach(ProgressScene.Setting.allCases, id: \.self) { ProgressPopUp(form: form, setting: $0) }
      case .twoQuestions: TwoQuestions(form: form, platform: platform, narrow: narrow)
      case .storyboard: Storyboard(form: form, platform: platform, narrow: narrow)
      case .preview: LivePreview(form: form, platform: platform)
      case .tiles: AllTiles(form: form, platform: platform)
      case .styles: Styles(form: form, platform: platform)
      case .rows: PlayRows(form: form, platform: platform)
      case .popover: PopoverRows(form: form, platform: platform)
      case .timeline: Timeline(form: form, platform: platform, narrow: narrow)
      case .compare: Compare(form: form, platform: platform)
      }
      if design != .today {
        if let follows = form.follows {
          Toggle(isOn: Binding(get: { follows }, set: { form.follow($0) })) { Text(verbatim: Lines.macUseHouseholdDefault) }
            .disabled(form.busy)
        }
        if chatPlatform == nil {
          Picker(selection: $shownIn) {
            ForEach(ProgressScene.Platform.allCases) { Text(verbatim: $0.title).tag($0) }
          } label: {
            Text(verbatim: Lines.macProgressShownIn)
          }
          .pickerStyle(.segmented)
        }
        if let refused = form.refused { NoticeLine(notice: refused) }
      }
    }
  }
}

/// One of the three settings as its stock pop-up menu row; the card's detail is dimmed while an emoji shows no card.
struct ProgressPopUp: View {
  let form: ProgressForm
  let setting: ProgressScene.Setting

  var body: some View {
    if let input = form.input(setting) {
      ApplyRow(model: form.model, form: form.form, input: input)
        .disabled(setting == .detail && form.choices.emoji)
    }
  }
}

/// A picture to pick, as Appearance's in System Settings: a stock button whose label is the picture and its name, the
/// picked one ringed in the accent colour, in grey while a chat only follows it.
struct PictureTile<Picture: View>: View {
  let title: String
  let picked: Bool
  var follows = false
  /// The picture in words, read by VoiceOver after the name.
  let spoken: String
  let action: () -> Void
  @ViewBuilder let picture: Picture

  var body: some View {
    Button(action: action) {
      VStack(spacing: 5) {
        picture
          .padding(3)
          .overlay { RoundedRectangle(cornerRadius: 11).strokeBorder(picked ? (follows ? AnyShapeStyle(.tertiary) : AnyShapeStyle(.tint)) : AnyShapeStyle(.clear), lineWidth: 3) }
        Text(verbatim: title).font(.callout).fontWeight(picked ? .semibold : .regular).multilineTextAlignment(.center)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: title))
    .accessibilityValue(Text(verbatim: spoken))
    .accessibilityAddTraits(picked ? [.isSelected] : [])
  }
}

/// Tiles of one size, three to a row, two in the inspector.
struct TileGrid<Inner: View>: View {
  var narrow = false
  @ViewBuilder let inner: Inner

  var body: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: narrow ? 2 : 3), spacing: 12) { inner }
  }
}

/// A question over its answers in pictures.
struct Question<Inner: View>: View {
  let title: String
  @ViewBuilder let inner: Inner

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: title)
      inner
    }
    .padding(.vertical, 4)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: title))
  }
}
