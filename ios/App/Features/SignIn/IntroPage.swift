import SwiftUI

struct IntroPage: Equatable {
  let title: String
  let body: String

  static let all = [
    IntroPage(
      title: String(localized: "分享一个链接就能听"), body: String(localized: "在论坛里点分享，或在 App 里粘贴帖子链接")),
    IntroPage(title: String(localized: "每条评论，一个声音"), body: String(localized: "原帖和评论由不同的声音读出")),
    IntroPage(title: String(localized: "外语帖子，译成中文听"), body: String(localized: "同语种原文一字不改")),
  ]
}
