import SwiftUI

struct LanguageOption: Identifiable, Equatable {
  let code: String
  let title: String
  var id: String { code }

  private static let supportedCodes: [(code: String, fallbackZh: String)] = [
    ("zh-CN", "简体中文"), ("zh-TW", "繁体中文"), ("en-US", "英语 美国"), ("en-GB", "英语 英国"),
    ("ja-JP", "日语"), ("ko-KR", "韩语"), ("es-ES", "西班牙语"), ("fr-FR", "法语"),
    ("de-DE", "德语"), ("pt-BR", "葡萄牙语"), ("it-IT", "意大利语"), ("ru-RU", "俄语"),
    ("id-ID", "印尼语"), ("th-TH", "泰语"), ("vi-VN", "越南语"), ("ar-SA", "阿拉伯语"),
  ]

  static var all: [LanguageOption] {
    let locale = AppLocalization.locale
    let isChinese = locale.identifier.lowercased().hasPrefix("zh")
    return supportedCodes.map { item in
      let localized: String
      if isChinese {
        localized = item.fallbackZh
      } else {
        localized = locale.localizedString(forIdentifier: item.code) ?? item.fallbackZh
      }
      return LanguageOption(code: item.code, title: localized)
    }
  }
}
