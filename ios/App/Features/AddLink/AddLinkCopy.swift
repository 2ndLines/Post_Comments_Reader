import Foundation

enum AddLinkCopy {
  static let title = String(localized: "添加帖子")
  static let confirmTitle = String(localized: "确认添加")
  static let add = String(localized: "添加")
  static let scanQR = String(localized: "扫描二维码")
  static let addToPlaylist = String(localized: "加入播放列表")
  static let playNow = String(localized: "立即播放")
  static let invalidPostLink = String(localized: "这不是有效的帖子链接")
  static let checking = String(localized: "正在检测链接")
  static let placeholder = String(localized: "输入或粘贴帖子链接")
  static let pasteButton = String(localized: "粘贴")
  static let scanButton = String(localized: "扫码")
  static let submit = String(localized: "获取帖子")
  static let confirmAdd = String(localized: "加入听单")
  static let working = String(localized: "正在获取帖子")
  static let awaitingSiteLogin = String(localized: "待站点登录")
  static let awaitingForeground = String(localized: "待回到前台采集")
  static let invalidLink = String(localized: "这不是有效的链接，请检查后重试")
  static let blockedAddress = String(localized: "这个地址不能添加")
  static let notSignedIn = String(localized: "请先登录")
  static let fetchFailed = String(localized: "获取失败，请稍后重试")
  static let unsupportedSource = String(localized: "暂不支持这个来源")
  static let siteLoginRejected = String(localized: "站点登录未通过，请重新登录")
  static let scanUnavailable = String(localized: "此设备无法扫码")

  static var allStrings: [String] {
    [
      title, confirmTitle, add, scanQR, addToPlaylist, playNow, invalidPostLink, checking,
      placeholder, pasteButton, scanButton, submit, confirmAdd, working, awaitingSiteLogin,
      awaitingForeground, invalidLink, blockedAddress, notSignedIn, fetchFailed, unsupportedSource,
      siteLoginRejected, scanUnavailable,
    ]
  }
}
