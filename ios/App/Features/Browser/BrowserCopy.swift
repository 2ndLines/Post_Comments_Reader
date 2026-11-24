import Foundation
import UIKit

enum BrowserCopy {
  static let loading = String(localized: "正在打开页面")
  static let loadFailed = String(localized: "页面加载失败，请稍后重试")
  static let close = String(localized: "关闭")
  static let finishSiteLogin = String(localized: "我已登录")
  static let noCookies = String(localized: "还没有检测到登录状态，请先在页面里登录")
  static let storeFailed = String(localized: "保存登录状态失败，请稍后重试")
  static let titleOriginal = String(localized: "原文")
  static let titleHelp = String(localized: "帮助")
  static let titleSiteLogin = String(localized: "站点登录")

  static var allStrings: [String] {
    [
      loading, loadFailed, close, finishSiteLogin, noCookies, storeFailed, titleOriginal,
      titleHelp, titleSiteLogin,
    ]
  }
}
