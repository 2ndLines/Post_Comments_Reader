import SwiftUI

struct IntroPage: Equatable {
  let title: String
  let body: String
  let symbol: String

  static let all = [
    IntroPage(title: "分享一个链接就能听", body: "在论坛里点分享，或在 App 里粘贴帖子链接", symbol: "link"),
    IntroPage(title: "每条评论，一个声音", body: "原帖和评论由不同的声音读出", symbol: "person.2.wave.2"),
    IntroPage(title: "外语帖子，译成中文听", body: "同语种原文一字不改", symbol: "character.bubble"),
  ]
}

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
        Button("跳过", action: onSkip).buttonStyle(.ds(.glass)).accessibilityLabel("跳过引导")
      }
      Spacer()
      Image(systemName: current.symbol)
        .font(.system(size: 64, weight: .regular)).foregroundStyle(DSColor.primary)
        .accessibilityHidden(true)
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
        Text(page == IntroPage.all.count - 1 ? "开始使用" : "继续").frame(maxWidth: .infinity)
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
