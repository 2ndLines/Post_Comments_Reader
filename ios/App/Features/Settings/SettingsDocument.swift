import Foundation

/// Legal and support documents presented natively in-app (never pointing to placeholder domains).
enum SettingsDocument: String, CaseIterable, Identifiable {
  case terms, privacy, legal, algorithmFiling, feedback

  var id: String { rawValue }

  var title: String {
    switch self {
    case .terms: return String(appLocalized: "服务条款")
    case .privacy: return String(appLocalized: "隐私政策")
    case .legal: return String(appLocalized: "法律声明")
    case .algorithmFiling: return String(appLocalized: "模型与算法备案公示")
    case .feedback: return String(appLocalized: "意见反馈")
    }
  }

  var url: URL? { nil }

  var sections: [(heading: String, body: String)] {
    switch self {
    case .terms:
      return [
        (
          String(appLocalized: "服务范围"),
          String(appLocalized: "Post&Comments Reader 为个人收听公开及用户已授权的帖子与评论提供有声化编导与本地朗读工具。")
        ),
        (
          String(appLocalized: "计量与订阅"),
          String(appLocalized: "云端语音合成按实际生成的标准时长计费；本地缓存复听与本地语音朗读不消耗云端时长额度。")
        ),
      ]
    case .privacy:
      return [
        (
          String(appLocalized: "本机凭证隔离"),
          String(appLocalized: "第三方站点登录信息仅保存在本机钥匙串，绝不上传至云端服务器，也不写入任何日志。")
        ),
        (
          String(appLocalized: "数据清除"),
          String(appLocalized: "你可随时在「存储空间」清理本机缓存，或在「账号」中注销账号并彻底清除本机与云端数据。")
        ),
      ]
    case .legal:
      return [
        (
          String(appLocalized: "AI 语音合成声明"),
          String(appLocalized: "云端播报音频由人工智能语音模型生成，仅忠实朗读或翻译原帖与评论语义，不篡改原文观点。")
        ),
        (
          String(appLocalized: "内容版权"),
          String(appLocalized: "原帖与评论内容的版权归原作者及原站点所有，本应用仅用于个人辅助收听。")
        ),
      ]
    case .algorithmFiling:
      return RegionBundleProfile.cnAlgorithmFilingItems().map { item in
        (item.roleTitle, "\(item.capabilitySummary)\n\(item.synthesisDisclosure)")
      }
    case .feedback:
      return [
        (
          String(appLocalized: "问题反馈与建议"),
          String(appLocalized: "如遇解析异常、朗读音质或翻译问题，请记录帖子来源站点与出现时间，通过支持邮箱 support@pcr.app 联系我们。")
        ),
        (
          String(appLocalized: "隐私提示"),
          String(appLocalized: "反馈问题时请勿附带任何站点 Cookie、账号密码或私密链接。")
        ),
      ]
    }
  }
}
