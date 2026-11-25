import Foundation

enum NowPlayingCopy {
  static var title: String { String(appLocalized: "正在播放") }
  static var idle: String { String(appLocalized: "未在播放") }
  static var buffering: String { String(appLocalized: "正在缓冲") }
  static var playing: String { String(appLocalized: "正在播放") }
  static var paused: String { String(appLocalized: "已暂停") }
  static var hedged: String { String(appLocalized: "正在播放（备用线路）") }
  static var offlineFallback: String { String(appLocalized: "本机离线朗读中") }
  static var offlineNetwork: String { String(appLocalized: "网络已断开，已切换到本机离线朗读") }
  static var offlineServer: String { String(appLocalized: "云端暂时不可用，已切换到本机离线朗读") }
  static var quotaHandover: String { String(appLocalized: "云端额度已用完，已无缝切换到本机离线朗读") }
  static var integrityHalted: String { String(appLocalized: "内容校验未通过，已停止播放") }
  static var playlistTitle: String { String(appLocalized: "播放列表") }
  static var playlistEmpty: String { String(appLocalized: "播放列表是空的") }
  static var remove: String { String(appLocalized: "移除") }
  static var moveUp: String { String(appLocalized: "上移") }
  static var moveDown: String { String(appLocalized: "下移") }
  static var play: String { String(appLocalized: "播放") }
  static var pause: String { String(appLocalized: "暂停") }
  static var previous: String { String(appLocalized: "上一章") }
  static var next: String { String(appLocalized: "下一章") }
  static var rate: String { String(appLocalized: "播放倍速") }
  static var privateListening: String { String(appLocalized: "锁屏私密显示") }
  static var preferences: String { String(appLocalized: "播报偏好") }
  static var miniBarOpen: String { String(appLocalized: "打开正在播放") }
  static var optionsLabel: String { String(appLocalized: "播放选项") }
  static var viewOriginalPost: String { String(appLocalized: "查看原帖") }
  static var imageOnlyComment: String { String(appLocalized: "图片评论，未附文字") }
  static var previousPost: String { String(appLocalized: "上一篇") }
  static var nextPost: String { String(appLocalized: "下一篇") }
  static var translate: String { String(appLocalized: "翻译") }
  static var favorite: String { String(appLocalized: "收藏") }
  static var favorited: String { String(appLocalized: "已收藏") }
  static var defaultChapterHeading: String { String(appLocalized: "评论区讨论") }
  static var loadingTranscript: String { String(appLocalized: "正在生成播报内容…") }
  static var playbackFailed: String { String(appLocalized: "播报生成失败，点播放重试") }

  static var allStrings: [String] {
    [
      title, idle, buffering, playing, paused, hedged, offlineFallback, offlineNetwork,
      offlineServer, quotaHandover, integrityHalted, playlistTitle, playlistEmpty, remove, moveUp,
      moveDown, play, pause, previous, next, rate, privateListening, preferences,
      miniBarOpen, optionsLabel, viewOriginalPost, imageOnlyComment, previousPost, nextPost,
      translate, favorite, favorited, defaultChapterHeading, loadingTranscript, playbackFailed,
    ]
  }
}
