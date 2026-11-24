import SwiftUI

/// Rounded white group with an optional heading above and footnote below (prototype `GroupedSection`).
struct GroupedSection<Content: View>: View {
  var title: String?
  var footer: String?
  @ViewBuilder let content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let title {
        Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 16)
      }
      VStack(spacing: 0) { content() }
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      if let footer {
        Text(footer).dsText(.caption).foregroundStyle(DSColor.mutedForeground).padding(
          .horizontal, 16)
      }
    }
  }
}

/// One settings row: optional icon, label, value and chevron; 52pt minimum height.
struct ListRow: View {
  let label: String
  var value: String?
  var systemImage: String?
  var isDestructive = false
  var showsChevron = true
  /// Draws the chevron even without an action, for rows wrapped in a NavigationLink.
  var isNavigation = false
  var chevronSymbol = "chevron.right"
  var chevronRotation = 0.0
  var action: (() -> Void)?

  var body: some View {
    if let action {
      Button(action: action) { rowBody }.buttonStyle(RowPressStyle())
    } else {
      rowBody
    }
  }

  private var rowBody: some View {
    HStack(spacing: 12) {
      if let systemImage {
        Image(systemName: systemImage).font(.system(size: 17)).frame(width: 22)
          .foregroundStyle(DSColor.foreground)
      }
      Text(label).dsText(.listRow)
        .foregroundStyle(isDestructive ? DSColor.destructive : DSColor.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let value, !value.isEmpty {
        Text(value).dsText(.body).foregroundStyle(DSColor.mutedForeground).lineLimit(1)
      }
      if (action != nil || isNavigation) && showsChevron {
        Image(systemName: chevronSymbol).font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
          .rotationEffect(.degrees(chevronRotation))
      }
    }
    .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
  }
}

private struct RowPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      configuration.isPressed ? DSColor.secondary.opacity(0.7) : .clear)
  }
}

struct ToggleRow: View {
  let label: String
  @Binding var isOn: Bool

  var body: some View {
    Toggle(label, isOn: $isOn).dsText(.listRow).tint(DSColor.switchOn)
      .padding(.horizontal, 16).frame(minHeight: 52)
  }
}

struct CheckRow: View {
  let label: String
  let isChecked: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack {
        Text(label).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer()
        if isChecked { Image(systemName: "checkmark").foregroundStyle(DSColor.primary) }
      }
      .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/// Settings sub-page scaffold: glass back button, centred title, scrolling grouped content and an
/// optional group pinned to the bottom (account actions).
struct SettingsPage<Content: View, Bottom: View>: View {
  let title: String
  var onBack: (() -> Void)?
  @ViewBuilder let content: () -> Content
  @ViewBuilder let bottom: () -> Bottom
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(spacing: 0) {
      ZStack {
        Text(title).dsText(.barTitle).foregroundStyle(DSColor.foreground)
        HStack {
          DSIconButton(systemName: "chevron.left", label: "返回") { (onBack ?? { dismiss() })() }
          Spacer()
        }
      }
      .padding(.horizontal, 16).padding(.top, 4).frame(minHeight: 52)
      ScrollView {
        VStack(alignment: .leading, spacing: 20) { content() }
          .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 40)
      }
      bottom().padding(.horizontal, 16).padding(.bottom, 16)
    }
    .background(DSColor.background.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
  }
}

extension SettingsPage where Bottom == EmptyView {
  init(title: String, onBack: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content) {
    self.init(title: title, onBack: onBack, content: content, bottom: { EmptyView() })
  }
}
