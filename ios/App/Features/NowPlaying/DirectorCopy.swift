import SharedKit
import SwiftUI

enum DirectorCopy {
  static let opMustRead = String(localized: "必读原帖作者回复")
  static let pitfallBoost = String(localized: "实测避坑与反转加权")
  static let filterLowInfo = String(localized: "过滤无意义重复短句")
  static let readingModeTitle = String(localized: "朗读方式")
  static let directorTitle = String(localized: "编导偏好")
  static let densityTitle = String(localized: "内容详略")
  static let styleTitle = String(localized: "播报风格")
  static let selectionTitle = String(localized: "选取偏好")
  static let apply = String(localized: "应用并重新生成")
  static let applyNote = String(localized: "重新生成会按新任务计算时长。")

  static func rateLabel(_ rate: Double) -> String {
    rate == rate.rounded() ? String(format: "%.1fx", rate) : "\(rate)x"
  }

  static func title(for tier: DensityTier) -> String {
    switch tier {
    case .brief: return String(localized: "精简")
    case .standard: return String(localized: "标准")
    case .deep: return String(localized: "深度")
    }
  }

  static func title(for mode: DirectorMode) -> String {
    switch mode {
    case .soloRadio: return String(localized: "深度单人电台")
    case .roundtable: return String(localized: "双人圆桌讨论")
    case .fireside: return String(localized: "围炉夜话沉浸")
    case .rapidFire: return String(localized: "观点快切")
    case .crowdsourcedList: return String(localized: "结构化众包清单")
    }
  }

  static func summary(for mode: DirectorMode) -> String {
    switch mode {
    case .soloRadio: return String(localized: "单主持串联脉络，保持原话完整")
    case .roundtable: return String(localized: "正反论点衔接，多角色独立声线")
    case .fireside: return String(localized: "舒缓语速与较长停顿，适合夜间收听")
    case .rapidFire: return String(localized: "高密度连续播报核心事实与结论")
    case .crowdsourcedList: return String(localized: "按实测经验与避坑提醒归类播报")
    }
  }
}
