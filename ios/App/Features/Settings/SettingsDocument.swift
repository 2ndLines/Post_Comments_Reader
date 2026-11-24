import Foundation

/// Legal and support documents opened in the in-app browser. Placeholder addresses until legal supplies the real ones.
enum SettingsDocument: CaseIterable {
  case terms, privacy, legal, feedback

  var title: String {
    switch self {
    case .terms: return String(appLocalized: "服务条款")
    case .privacy: return String(appLocalized: "隐私政策")
    case .legal: return String(appLocalized: "法律声明")
    case .feedback: return String(appLocalized: "意见反馈")
    }
  }

  var url: URL? {
    switch self {
    case .terms: return URL(string: "https://www.example.com/legal/terms")
    case .privacy: return URL(string: "https://www.example.com/legal/privacy")
    case .legal: return URL(string: "https://www.example.com/legal/notices")
    case .feedback: return URL(string: "https://www.example.com/support/feedback")
    }
  }
}
