import SwiftUI
import UIKit

/// Applies the in-app appearance choice to every window.
///
/// SwiftUI's `preferredColorScheme(nil)` does not always hand control back to the system once a
/// light or dark scheme was set (presented covers keep the old one), so UIKit's per-window
/// override is used instead: `.unspecified` follows the system again.
@MainActor
enum AppearanceOverride {
  static func apply(_ scheme: ColorScheme?) {
    let style: UIUserInterfaceStyle
    switch scheme {
    case .light: style = .light
    case .dark: style = .dark
    default: style = .unspecified
    }
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene else { continue }
      for window in windowScene.windows { window.overrideUserInterfaceStyle = style }
    }
  }
}
