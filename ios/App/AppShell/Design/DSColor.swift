import SwiftUI

/// Semantic colours; values live in the asset catalog (light and dark), never as hex in code.
enum DSColor {
  static let background = Color("DS/background")
  static let foreground = Color("DS/foreground")
  static let card = Color("DS/card")
  static let primary = Color("DS/primary")
  static let primaryForeground = Color("DS/primaryForeground")
  static let secondary = Color("DS/secondary")
  static let mutedForeground = Color("DS/mutedForeground")
  static let destructive = Color("DS/destructive")
  static let border = Color("DS/border")
  static let switchOn = Color("DS/switchOn")
  static let statusWarningFg = Color("DS/statusWarningFg")
  static let statusWarningBg = Color("DS/statusWarningBg")
  static let appleButtonFill = Color("DS/appleButtonFill")
  static let appleButtonText = Color("DS/appleButtonText")
}

/// Corner radii from the frozen prototype's radius table.
enum DSRadius {
  static let sheet: CGFloat = 34
  static let card: CGFloat = 24
  static let inset: CGFloat = 16
  static let small: CGFloat = 12
  /// Fully round: buttons, avatars, circular icon buttons.
  static let full: CGFloat = 999
}
