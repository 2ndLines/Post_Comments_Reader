import SwiftUI

enum AppearanceMode: String, Codable, CaseIterable, Equatable {
  case system, light, dark

  var title: String {
    switch self {
    case .system: return String(appLocalized: "跟随系统")
    case .light: return String(appLocalized: "浅色")
    case .dark: return String(appLocalized: "深色")
    }
  }

  var colorScheme: ColorScheme? {
    switch self {
    case .system: return nil
    case .light: return .light
    case .dark: return .dark
    }
  }
}
