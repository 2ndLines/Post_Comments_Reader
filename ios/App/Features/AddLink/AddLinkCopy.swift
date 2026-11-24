import Foundation

enum AddLinkCopy {
  static let title = "添加帖子"
  static let confirmTitle = "确认添加"
  static let add = "添加"
  static let scanQR = "扫描二维码"
  static let addToPlaylist = "加入播放列表"
  static let playNow = "立即播放"
  static let invalidPostLink = "这不是有效的帖子链接"
  static let checking = "正在检测链接"
  static let placeholder = "输入或粘贴帖子链接"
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
      title, confirmTitle, add, scanQR, addToPlaylist, playNow, invalidPostLink, checking,
      placeholder, pasteButton, scanButton, submit, confirmAdd, working, awaitingSiteLogin,
      awaitingForeground, invalidLink, blockedAddress, notSignedIn, fetchFailed, unsupportedSource,
      siteLoginRejected, scanUnavailable,
    ]
  }
}
