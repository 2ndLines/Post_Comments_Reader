import Foundation

enum NowPlayingCopy {
  static let title = String(localized: "正在播放")
  static let idle = String(localized: "未在播放")
  static let buffering = String(localized: "正在缓冲")
  static let playing = String(localized: "正在播放")
  static let paused = String(localized: "已暂停")
  static let hedged = String(localized: "正在播放（备用线路）")
  static let offlineFallback = String(localized: "本机离线朗读中")
  static let offlineNetwork = String(localized: "网络已断开，已切换到本机离线朗读")
  static let offlineServer = String(localized: "云端暂时不可用，已切换到本机离线朗读")
  static let quotaHandover = String(localized: "云端额度已用完，已无缝切换到本机离线朗读")
  static let integrityHalted = String(localized: "内容校验未通过，已停止播放")
  static let playlistTitle = String(localized: "播放列表")
  static let playlistEmpty = String(localized: "播放列表是空的")
  static let remove = String(localized: "移除")
  static let moveUp = String(localized: "上移")
  static let moveDown = String(localized: "下移")
  static let play = String(localized: "播放")
  static let pause = String(localized: "暂停")
  static let previous = String(localized: "上一章")
  static let next = String(localized: "下一章")
  static let bookmark = String(localized: "添加书签")
  static let rate = String(localized: "播放倍速")
  static let privateListening = String(localized: "锁屏私密显示")
  static let preferences = String(localized: "播报偏好")
  static let miniBarOpen = String(localized: "打开正在播放")
  static let optionsLabel = String(localized: "播放选项")
  static let viewOriginalPost = String(localized: "查看原帖")
  static let imageOnlyComment = String(localized: "图片评论，未附文字")
  static let previousPost = String(localized: "上一篇")
  static let nextPost = String(localized: "下一篇")
  static let translate = String(localized: "翻译")
  static let favorite = String(localized: "收藏")
  static let favorited = String(localized: "已收藏")

  static var allStrings: [String] {
    [
      title, idle, buffering, playing, paused, hedged, offlineFallback, offlineNetwork,
      offlineServer, quotaHandover, integrityHalted, playlistTitle, playlistEmpty, remove, moveUp,
      moveDown, play, pause, previous, next, bookmark, rate, privateListening, preferences,
      miniBarOpen, optionsLabel, viewOriginalPost, imageOnlyComment, previousPost, nextPost,
      translate, favorite, favorited,
    ]
  }
}
