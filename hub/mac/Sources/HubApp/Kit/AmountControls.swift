import HubKit
import SwiftUI

// The controls of a value that is measured, counted or told by the clock (BD43). One rule: how long or how much is a
// menu of usual values ending with Custom, which opens a field under it; how many is a field with a stepper; a time of
// day is the system's time field.

/// How long or how much: the usual values in words, the value held now among them, and Custom.
struct AmountRow<Label: View>: View {
  let title: String
  let offers: [Choice]
  let worded: (String) -> String
  let unit: String?
  /// The stored value; setting it applies it.
  let value: Binding<String>
  @ViewBuilder let label: () -> Label
  @State private var custom = false
  @FocusState private var typing: Bool

  private static var customTag: String { "\u{0}custom" }

  /// The offers in order, with a value of the person's own at its place among them.
  private var values: [String] {
    let listed = offers.map(\.value)
    let now = value.wrappedValue
    return listed.contains(now) || now.isEmpty ? listed : (listed + [now]).sorted { (Double($0) ?? 0) < (Double($1) ?? 0) }
  }

  var body: some View {
    LabeledContent {
      Picker(selection: Binding(get: { custom ? Self.customTag : value.wrappedValue }, set: { picked in
        custom = picked == Self.customTag
        if !custom { value.wrappedValue = picked }
      })) {
        ForEach(values, id: \.self) { v in Text(verbatim: worded(v)).tag(v) }
        Divider()
        Text(verbatim: Lines.macCustom).tag(Self.customTag)
      } label: {
        Text(verbatim: title)
      }
      .labelsHidden()
    } label: {
      label()
    }
    if custom {
      HStack {
        Spacer()
        NumberField(label: title, prompt: nil, text: Binding(get: { value.wrappedValue }, set: { custom = false; value.wrappedValue = $0 }), grouped: true) {}
          .labelsHidden()
          .multilineTextAlignment(.trailing)
          .frame(width: 90)
          .focused($typing)
          .onAppear { typing = true }
        if let unit { Text(verbatim: unit).foregroundStyle(.secondary) }
      }
    }
  }
}

/// One of a few ways, each with at most one amount of its own, on a line under the menu (CH49).
struct ModesRow<Label: View>: View {
  let input: Input
  /// The stored value, a way and its number; setting it applies it.
  let value: Binding<String>
  @ViewBuilder let label: () -> Label

  var body: some View {
    let (mode, _) = Input.mode(of: value.wrappedValue)
    LabeledContent {
      Picker(selection: Binding(get: { mode }, set: { picked in
        guard let m = input.modes.first(where: { $0.value == picked }) else { return }
        value.wrappedValue = [m.value, m.amount.map { String($0.start) }].compactMap { $0 }.joined(separator: " ")
      })) {
        ForEach(input.modes, id: \.value) { m in
          // The way that follows a default says what the default comes to.
          Text(verbatim: m.value.isEmpty ? Lines.macDefaultChoice(value: input.worded(input.resolved ?? "")) : m.label).tag(m.value)
        }
      } label: {
        Text(verbatim: input.label)
      }
      .labelsHidden()
    } label: {
      label()
    }
    if let amount = input.modes.first(where: { $0.value == mode })?.amount {
      AmountRow(title: amount.label, offers: amount.suggestions, worded: amount.worded, unit: amount.unit,
                value: Binding(get: { Input.mode(of: value.wrappedValue).1 }, set: { value.wrappedValue = mode + " " + $0 })) {
        Text(verbatim: amount.label).foregroundStyle(.secondary)
      }
    }
  }
}

/// How many: a field with the system's stepper beside it, and what it counts.
struct CountField: View {
  let input: Input
  let text: Binding<String>
  let commit: () -> Void
  let stepped: () -> Void

  var body: some View {
    HStack {
      NumberField(label: input.label, prompt: input.placeholder, text: text, grouped: true, commit: commit)
        .multilineTextAlignment(.trailing)
        .frame(width: 60)
      Stepper(value: Binding(get: { Double(text.wrappedValue) ?? 0 }, set: { text.wrappedValue = String(Int($0)); stepped() }),
              in: (input.min ?? 0)...(input.max ?? 1_000_000)) { Text(verbatim: input.label) }
      if let unit = input.unit { Text(verbatim: unit).foregroundStyle(.secondary) }
    }
  }
}

/// A time of day in the system's own field, in 12 or 24 hours as this Mac is set. The value is "HH:MM" on the
/// household's clock, so it is read and drawn in one fixed zone with no change of hour.
struct TimeField: View {
  let label: String
  let text: Binding<String>

  private static let zone = TimeZone(secondsFromGMT: 0)!

  private var time: Binding<Date> {
    Binding(get: {
      let parts = text.wrappedValue.split(separator: ":").compactMap { Double($0) }
      return Date(timeIntervalSinceReferenceDate: parts.count == 2 ? parts[0] * 3600 + parts[1] * 60 : 0)
    }, set: { picked in
      let minutes = (Int(picked.timeIntervalSinceReferenceDate) % 86_400 + 86_400) % 86_400 / 60
      text.wrappedValue = String(format: "%02d:%02d", minutes / 60, minutes % 60)
    })
  }

  var body: some View {
    DatePicker(selection: time, displayedComponents: .hourAndMinute) { Text(verbatim: label) }
      .environment(\.timeZone, Self.zone)
  }
}

/// Why a pick cannot work now, with the press that puts it right: a key typed hidden in a sheet, then the page read again.
struct InputNote: View {
  @Environment(AppModel.self) private var app
  let model: PageModel
  let note: Input.Note
  @State private var setting = false

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      Label { Text(verbatim: note.line).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.yellow) }
        .font(.callout)
      Spacer()
      if let set = note.set, let submit = set.submit {
        Button { setting = true } label: { Text(verbatim: submit.label) }
          .controlSize(.small)
          .disabled(!app.confirmed)
          .sheet(isPresented: $setting, onDismiss: { Task { await model.read(again: true) } }) {
            SecretSheet(model: app.page("/settings/keys"), form: set)
          }
      }
    }
  }
}
