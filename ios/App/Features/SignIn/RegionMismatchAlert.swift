import SharedKit
import SwiftUI

/// Fixed copy and actions for the regional storefront mismatch dialog (PRD IOS-AUTH-04).
enum RegionMismatchAlertCopy {
  static let title = "账号区域不匹配"
  static let message =
    "您的账号注册于其他国家/地区，当前版本仅支持本区账号，请立即注册新账号或确认返回。"
  static let registerNowButtonTitle = "立即注册"
  static let confirmButtonTitle = "确认"
  static let buttonTitles = [registerNowButtonTitle, confirmButtonTitle]
}

struct RegionMismatchAlertModifier: ViewModifier {
  @Binding var isPresented: Bool
  let onRegisterNow: () -> Void
  let onConfirm: () -> Void

  func body(content: Content) -> some View {
    content.alert(
      String(appLocalized: String.LocalizationValue(RegionMismatchAlertCopy.title)),
      isPresented: $isPresented
    ) {
      Button(
        String(
          appLocalized: String.LocalizationValue(RegionMismatchAlertCopy.registerNowButtonTitle))
      ) {
        onRegisterNow()
      }
      Button(
        String(appLocalized: String.LocalizationValue(RegionMismatchAlertCopy.confirmButtonTitle)),
        role: .cancel
      ) {
        onConfirm()
      }
    } message: {
      Text(String(appLocalized: String.LocalizationValue(RegionMismatchAlertCopy.message)))
    }
  }
}

extension View {
  func regionMismatchAlert(
    isPresented: Binding<Bool>,
    onRegisterNow: @escaping () -> Void,
    onConfirm: @escaping () -> Void
  ) -> some View {
    modifier(
      RegionMismatchAlertModifier(
        isPresented: isPresented, onRegisterNow: onRegisterNow, onConfirm: onConfirm))
  }
}
