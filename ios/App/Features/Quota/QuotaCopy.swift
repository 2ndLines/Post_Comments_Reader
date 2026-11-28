import Foundation

enum QuotaCopy {
  static var gateTitle: String { String(appLocalized: "本月合成时长已用完") }
  static var upgrade: String { String(appLocalized: "升级方案") }
  static var localReading: String { String(appLocalized: "用本机语音朗读") }
  static var cancel: String { String(appLocalized: "取消") }
  static var localUnavailable: String { String(appLocalized: "本机暂无对应语言包") }
  static var proRestore: String { String(appLocalized: "额度将在下个月恢复") }
  static var nextMonth: String { String(appLocalized: "下个月恢复云端合成") }
  static var canReadLocally: String { String(appLocalized: "这篇可以用本机语音朗读，音色和断句会比云端合成简单。") }
  static var cannotReadLocally: String { String(appLocalized: "这篇是外语内容，本机暂无对应语言包，无法用本机语音朗读。") }
  static func upgradeTo(_ tier: String) -> String { String(appLocalized: "升级为 \(tier)") }
  static var localHandover: String { String(appLocalized: "本月合成时长已用完，本篇改用本机语音朗读") }
  static var subscriptionTitle: String { String(appLocalized: "订阅管理") }
  static var usageGuideTitle: String { String(appLocalized: "额度消耗参考说明") }
  static var backgroundExhaustedLockScreenTitle: String { String(appLocalized: "本月额度已用完") }
  static var periodQuotaExhausted: String { String(appLocalized: "本期额度已用完") }

  static var allStrings: [String] {
    [
      gateTitle, nextMonth, canReadLocally, cannotReadLocally, upgrade, localReading, cancel,
      localUnavailable, proRestore, localHandover,
      subscriptionTitle, usageGuideTitle, backgroundExhaustedLockScreenTitle, periodQuotaExhausted,
    ]
  }
}
