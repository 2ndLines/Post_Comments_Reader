import Foundation

extension String {
  private static let englishFallbackTable: [String: String] = [
    "未设置": "Not Set",
    "未允许": "Denied",
    "精选样帖": "Featured Sample",
    "含配图": "With Images",
    "邮箱登录": "Email",
    "用户名": "Username",
    "账号邮箱": "Account Email",
    "取消收藏": "Remove from Favorites",
    "清空搜索": "Clear Search",
    "评论区讨论": "Comments",
    "正在生成播报内容…": "Generating audio script...",
    "继续即表示同意": "By continuing, you agree to the",
    "和": "and",
    "深度模式为 Pro 专属，升级后可用。": "Deep mode requires Pro. Upgrade to unlock.",
    "当前帖子语种暂不支持原文朗读，将自动翻译播报。":
      "Original-language reading is unavailable for this post; translated playback will be used.",
  ]

  /// Looks the text up in the language chosen in settings; falls back to the English table for
  /// newly introduced keys when the selected locale is English.
  init(appLocalized value: String.LocalizationValue) {
    let resolved = String(
      localized: value, bundle: AppLocalization.bundle, locale: AppLocalization.locale)
    if AppLocalization.locale.identifier.lowercased().hasPrefix("en"),
      let english = Self.englishFallbackTable[resolved]
    {
      self = english
    } else {
      self = resolved
    }
  }
}
