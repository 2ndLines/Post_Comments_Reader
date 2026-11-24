import Foundation

enum QuotaCopy {
  static let gateTitle = "本月合成时长已用完"
  static let upgrade = "升级方案"
  static let localReading = "用本机语音朗读"
  static let cancel = "取消"
  static let localUnavailable = "本机暂无对应语言包"
  static let proRestore = "额度将在下个月恢复"
  static let nextMonth = "下个月恢复云端合成"
  static let canReadLocally = "这篇可以用本机语音朗读，音色和断句会比云端合成简单。"
  static let cannotReadLocally = "这篇是外语内容，本机暂无对应语言包，无法用本机语音朗读。"
  static func upgradeTo(_ tier: String) -> String { "升级为 \(tier)" }
  static let localHandover = "本月合成时长已用完，本篇改用本机语音朗读"
  static let subscriptionTitle = "订阅"
  static let placeholderNote = "占位：价格与额度待确认"
  static let pending = "待确认"
  static let tierFree = "免费"
  static let tierPlus = "Plus"
  static let tierPro = "Pro"

  static var allStrings: [String] {
    [
      gateTitle, nextMonth, canReadLocally, cannotReadLocally, upgrade, localReading, cancel,
      localUnavailable, proRestore, localHandover,
      subscriptionTitle, placeholderNote, pending, tierFree, tierPlus, tierPro,
    ]
  }
}
