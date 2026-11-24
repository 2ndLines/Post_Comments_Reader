import Foundation

enum QuotaCopy {
  static let gateTitle = String(localized: "本月合成时长已用完")
  static let upgrade = String(localized: "升级方案")
  static let localReading = String(localized: "用本机语音朗读")
  static let cancel = String(localized: "取消")
  static let localUnavailable = String(localized: "本机暂无对应语言包")
  static let proRestore = String(localized: "额度将在下个月恢复")
  static let nextMonth = String(localized: "下个月恢复云端合成")
  static let canReadLocally = String(localized: "这篇可以用本机语音朗读，音色和断句会比云端合成简单。")
  static let cannotReadLocally = String(localized: "这篇是外语内容，本机暂无对应语言包，无法用本机语音朗读。")
  static func upgradeTo(_ tier: String) -> String { String(localized: "升级为 \(tier)") }
  static let localHandover = String(localized: "本月合成时长已用完，本篇改用本机语音朗读")
  static let subscriptionTitle = String(localized: "订阅管理")

  static var allStrings: [String] {
    [
      gateTitle, nextMonth, canReadLocally, cannotReadLocally, upgrade, localReading, cancel,
      localUnavailable, proRestore, localHandover,
      subscriptionTitle,
    ]
  }
}
