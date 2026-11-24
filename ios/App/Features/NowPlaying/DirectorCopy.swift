import SharedKit
import SwiftUI

enum DirectorCopy {
  static var opMustRead: String { String(appLocalized: "必读原帖作者回复") }
  static var pitfallBoost: String { String(appLocalized: "实测避坑与反转加权") }
  static var filterLowInfo: String { String(appLocalized: "过滤无意义重复短句") }
  static var readingModeTitle: String { String(appLocalized: "朗读方式") }
  static var directorTitle: String { String(appLocalized: "编导偏好") }
  static var densityTitle: String { String(appLocalized: "内容详略") }
  static var styleTitle: String { String(appLocalized: "播报风格") }
  static var selectionTitle: String { String(appLocalized: "选取偏好") }
  static var apply: String { String(appLocalized: "应用并重新生成") }
  static var applyNote: String { String(appLocalized: "重新生成会按新任务计算时长。") }
  static var deepProOnlyNote: String { String(appLocalized: "深度模式为 Pro 专属，升级后可用。") }
  static var tier3OriginalDisabledNote: String {
    String(appLocalized: "当前帖子语种暂不支持原文朗读，将自动翻译播报。")
  }

  static func rateLabel(_ rate: Double) -> String {
    rate == rate.rounded() ? String(format: "%.1fx", rate) : "\(rate)x"
  }

  static func title(for tier: DensityTier) -> String {
    switch tier {
    case .brief: return String(appLocalized: "精简")
    case .standard: return String(appLocalized: "标准")
    case .deep: return String(appLocalized: "深度")
    }
  }

  static func title(for mode: DirectorMode) -> String {
    switch mode {
    case .soloRadio: return String(appLocalized: "深度单人电台")
    case .roundtable: return String(appLocalized: "双人圆桌讨论")
    case .fireside: return String(appLocalized: "围炉夜话沉浸")
    case .rapidFire: return String(appLocalized: "观点快切")
    case .crowdsourcedList: return String(appLocalized: "结构化众包清单")
    }
  }

  static func summary(for mode: DirectorMode) -> String {
    switch mode {
    case .soloRadio: return String(appLocalized: "单主持串联脉络，保持原话完整")
    case .roundtable: return String(appLocalized: "正反论点衔接，多角色独立声线")
    case .fireside: return String(appLocalized: "舒缓语速与较长停顿，适合夜间收听")
    case .rapidFire: return String(appLocalized: "高密度连续播报核心事实与结论")
    case .crowdsourcedList: return String(appLocalized: "按实测经验与避坑提醒归类播报")
    }
  }
}
