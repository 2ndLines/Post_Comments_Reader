import Foundation

enum AddLinkCopy {
  static var title: String { String(appLocalized: "添加帖子") }
  static var confirmTitle: String { String(appLocalized: "确认添加") }
  static var add: String { String(appLocalized: "添加") }
  static var scanQR: String { String(appLocalized: "扫描二维码") }
  static var addToPlaylist: String { String(appLocalized: "加入播放列表") }
  static var playNext: String { String(appLocalized: "接下来播放") }
  static var playNow: String { String(appLocalized: "立即播放") }
  static var alreadyInPlaylist: String { String(appLocalized: "已在播放列表中") }
  static var invalidPostLink: String { String(appLocalized: "这不是有效的帖子链接") }
  static var checking: String { String(appLocalized: "正在检测链接") }
  static var placeholder: String { String(appLocalized: "输入或粘贴帖子链接") }
  static var pasteButton: String { String(appLocalized: "粘贴") }
  static var scanButton: String { String(appLocalized: "扫码") }
  static var submit: String { String(appLocalized: "获取帖子") }
  static var confirmAdd: String { String(appLocalized: "加入听单") }
  static var working: String { String(appLocalized: "正在获取帖子") }
  static var awaitingSiteLogin: String { String(appLocalized: "待站点登录") }
  static var awaitingForeground: String { String(appLocalized: "待回到前台采集") }
  static var invalidLink: String { String(appLocalized: "这不是有效的链接，请检查后重试") }
  static var blockedAddress: String { String(appLocalized: "这个地址不能添加") }
  static var notSignedIn: String { String(appLocalized: "请先登录") }
  static var fetchFailed: String { String(appLocalized: "获取失败，请稍后重试") }
  static var unsupportedSource: String { String(appLocalized: "暂不支持这个来源") }
  static var siteLoginRejected: String { String(appLocalized: "站点登录未通过，请重新登录") }
  static var scanUnavailable: String { String(appLocalized: "此设备无法扫码") }
  static var cameraPermissionRequired: String {
    String(appLocalized: "需要相机权限以扫描帖子链接二维码，画面仅在本机识别，不保存不上传")
  }
  static var openSettings: String { String(appLocalized: "前往设置") }
  static var invalidQRCode: String { String(appLocalized: "未识别到帖子链接") }
  static var torchToggle: String { String(appLocalized: "手电筒") }
  static var closeScanner: String { String(appLocalized: "关闭") }

  static var allStrings: [String] {
    [
      title, confirmTitle, add, scanQR, addToPlaylist, playNext, playNow, alreadyInPlaylist,
      invalidPostLink, checking, placeholder, pasteButton, scanButton, submit, confirmAdd, working,
      awaitingSiteLogin, awaitingForeground, invalidLink, blockedAddress, notSignedIn, fetchFailed,
      unsupportedSource, siteLoginRejected, scanUnavailable, cameraPermissionRequired,
      openSettings, invalidQRCode, torchToggle, closeScanner,
    ]
  }
}
