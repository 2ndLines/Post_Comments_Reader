import SwiftUI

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
          DSIconButton(systemName: "chevron.left", label: String(appLocalized: "返回")) {
            (onBack ?? { dismiss() })()
          }
          Spacer()
        }
      }
      .padding(.horizontal, 16).padding(.top, -6).frame(minHeight: 44)
      ScrollView {
        VStack(alignment: .leading, spacing: 20) { content() }
          .padding(.horizontal, 16).padding(.top, 22).padding(.bottom, 40)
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
