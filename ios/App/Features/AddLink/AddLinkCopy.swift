import Foundation

enum AddLinkCopy {
  static let title = "添加链接"
  static let placeholder = "粘贴或输入帖子链接"
  static let pasteButton = "粘贴"
  static let scanButton = "扫码"
  static let submit = "获取帖子"
  static let confirmAdd = "加入听单"
  static let working = "正在获取帖子"
  static let awaitingSiteLogin = "待站点登录"
  static let awaitingForeground = "待回到前台采集"
  static let invalidLink = "这不是有效的链接，请检查后重试"
  static let blockedAddress = "这个地址不能添加"
  static let notSignedIn = "请先登录"
  static let fetchFailed = "获取失败，请稍后重试"
  static let unsupportedSource = "暂不支持这个来源"
  static let siteLoginRejected = "站点登录未通过，请重新登录"
  static let scanUnavailable = "此设备无法扫码"

  static var allStrings: [String] {
    [
      title, placeholder, pasteButton, scanButton, submit, confirmAdd, working, awaitingSiteLogin,
      awaitingForeground, invalidLink, blockedAddress, notSignedIn, fetchFailed, unsupportedSource,
      siteLoginRejected, scanUnavailable,
    ]
  }
}
