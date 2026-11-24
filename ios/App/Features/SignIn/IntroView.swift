import SwiftUI

struct IntroView: View {
  let page: Int
  let onNext: () -> Void
  let onPrev: () -> Void
  let onSkip: () -> Void

  private var current: IntroPage { IntroPage.all[page] }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Spacer()
        Button("跳过", action: onSkip).dsText(.listRow).foregroundStyle(DSColor.mutedForeground)
          .frame(minHeight: 44).accessibilityLabel("跳过引导")
      }
      Spacer()
      IntroArt.view(for: page)
      Spacer()
      VStack(spacing: 8) {
        Text(current.title).dsText(.marketingTitle).foregroundStyle(DSColor.foreground)
          .multilineTextAlignment(.center)
        Text(current.body).dsText(.listRow).foregroundStyle(DSColor.mutedForeground)
          .multilineTextAlignment(.center)
      }
      HStack(spacing: 6) {
        ForEach(0..<IntroPage.all.count, id: \.self) { index in
          Capsule().fill(index == page ? DSColor.foreground : DSColor.border)
            .frame(width: index == page ? 20 : 6, height: 6)
        }
      }
      .padding(.vertical, 24).accessibilityHidden(true)
      Button(action: onNext) {
        Text(
          page == IntroPage.all.count - 1
            ? String(appLocalized: "开始使用") : String(appLocalized: "继续")
        )
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.ds(.primary))
    }
    .padding(.horizontal, 24).padding(.bottom, 20)
    .gesture(
      DragGesture(minimumDistance: 40).onEnded { drag in
        if drag.translation.width < 0 { onNext() } else { onPrev() }
      })
  }
}
