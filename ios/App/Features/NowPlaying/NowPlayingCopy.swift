import Foundation

enum NowPlayingCopy {
  static let title = "正在播放"
  static let idle = "未在播放"
  static let buffering = "正在缓冲"
  static let playing = "正在播放"
  static let paused = "已暂停"
  static let hedged = "正在播放（备用线路）"
  static let offlineFallback = "本机离线朗读中"
  static let offlineNetwork = "网络已断开，已切换到本机离线朗读"
  static let offlineServer = "云端暂时不可用，已切换到本机离线朗读"
  static let quotaHandover = "云端额度已用完，已无缝切换到本机离线朗读"
  static let integrityHalted = "内容校验未通过，已停止播放"
  static let playlistTitle = "播放列表"
  static let playlistEmpty = "播放列表是空的"
  static let remove = "移除"
  static let moveUp = "上移"
  static let moveDown = "下移"
  static let play = "播放"
  static let pause = "暂停"
  static let previous = "上一章"
  static let next = "下一章"
  static let bookmark = "添加书签"
  static let rate = "播放倍速"
  static let privateListening = "锁屏私密显示"
  static let preferences = "播报偏好"
  static let miniBarOpen = "打开正在播放"
  static let optionsLabel = "播放选项"
  static let viewOriginalPost = "查看原帖"
  static let imageOnlyComment = "图片评论，未附文字"
  static let previousPost = "上一篇"
  static let nextPost = "下一篇"
  static let translate = "翻译"
  static let favorite = "收藏"
  static let favorited = "已收藏"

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
