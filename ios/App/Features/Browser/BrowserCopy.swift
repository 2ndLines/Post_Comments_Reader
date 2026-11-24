import Foundation
import UIKit

enum BrowserCopy {
  static var loading: String { String(appLocalized: "正在打开页面") }
  static var loadFailed: String { String(appLocalized: "页面加载失败，请稍后重试") }
  static var close: String { String(appLocalized: "关闭") }
  static var finishSiteLogin: String { String(appLocalized: "我已登录") }
  static var noCookies: String { String(appLocalized: "还没有检测到登录状态，请先在页面里登录") }
  static var storeFailed: String { String(appLocalized: "保存登录状态失败，请稍后重试") }
  static var titleOriginal: String { String(appLocalized: "原文") }
  static var titleHelp: String { String(appLocalized: "帮助") }
  static var titleSiteLogin: String { String(appLocalized: "站点登录") }
  static var retry: String { String(appLocalized: "重试") }

  static var allStrings: [String] {
    [
      loading, loadFailed, close, finishSiteLogin, noCookies, storeFailed, titleOriginal,
      titleHelp, titleSiteLogin, retry,
    ]
  }
}
