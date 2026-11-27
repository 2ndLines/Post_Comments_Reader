import Foundation
import SharedKit

/// Describes one algorithm or synthesis service disclosed in the CN regional filing page.
struct AlgorithmFilingItem: Sendable, Equatable, Identifiable {
  let id: String
  let roleTitle: String
  let capabilitySummary: String
  let synthesisDisclosure: String
}

/// Compile-time and bundle-level regional isolation profile for the CN (`com.pcr.app.cn`) and
/// International (`com.pcr.app`) application targets.
enum RegionBundleProfile: Sendable {
  static var compiledDefaultRegion: RegionCode {
    #if PCR_REGION_CN
      return .cnRegion
    #else
      return .globalRegion
    #endif
  }

  static var isCnCompiledBinary: Bool {
    #if PCR_REGION_CN
      return true
    #else
      return false
    #endif
  }

  static func resolveHomeRegion(infoDictionary: [String: Any]? = Bundle.main.infoDictionary)
    -> RegionCode
  {
    if let raw = infoDictionary?["PCRHomeRegion"] as? String,
      let parsed = RegionCode(rawValue: raw.trimmingCharacters(in: .whitespacesAndNewlines))
    {
      return parsed
    }
    return compiledDefaultRegion
  }

  static func allowsExternalCrashTelemetry(for region: RegionCode) -> Bool {
    #if PCR_REGION_CN
      _ = region
      return false
    #else
      return RegionalTelemetryPolicy.allowsExternalCrashTelemetry(for: region)
    #endif
  }

  static func shouldShowAlgorithmFiling(for region: RegionCode) -> Bool {
    isCnCompiledBinary || region == .cnRegion
  }

  static func cnAlgorithmFilingItems() -> [AlgorithmFilingItem] {
    [
      AlgorithmFilingItem(
        id: "editorial-routing",
        roleTitle: String(appLocalized: "结构化导播与跨语种译制服务"),
        capabilitySummary: String(
          appLocalized: "仅在中国大陆合规区域内对用户显式提交的帖子与评论执行语种识别、跨语种翻译与导播串联词生成，同语种原文保持逐字只读不改写。"
        ),
        synthesisDisclosure: String(appLocalized: "生成内容在播放界面及音频元数据中均附带人工智能合成显式与隐式标识。")
      ),
      AlgorithmFilingItem(
        id: "speech-synthesis",
        roleTitle: String(appLocalized: "多角色语音合成与声学限幅服务"),
        capabilitySummary: String(
          appLocalized: "将经完整性摘要核验的文本合成为语音音频流，第三方站点凭证仅保存在本机独占钥匙串，用户收听语料不用于任何模型训练。"
        ),
        synthesisDisclosure: String(appLocalized: "输出音频分片嵌入深度合成溯源元数据标识并经端侧 SHA-256 逐片校验。")
      ),
    ]
  }
}
