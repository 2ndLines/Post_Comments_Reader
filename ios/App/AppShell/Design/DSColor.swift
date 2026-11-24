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
