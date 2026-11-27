import Foundation

extension String {
  private static let englishFallbackTable: [String: String] = [
    "未设置": "Not Set",
    "未允许": "Denied",
    "精选样帖": "Featured Sample",
    "含配图": "With Images",
    "邮箱登录": "Email",
    "用户名": "Username",
    "账号邮箱": "Account Email",
    "取消收藏": "Remove from Favorites",
    "清空搜索": "Clear Search",
    "评论区讨论": "Comments",
    "正在生成播报内容…": "Generating audio script...",
    "继续即表示同意": "By continuing, you agree to the",
    "和": "and",
    "深度模式为 Pro 专属，升级后可用。": "Deep mode requires Pro. Upgrade to unlock.",
    "当前帖子语种暂不支持原文朗读，将自动翻译播报。":
      "Original-language reading is unavailable for this post; translated playback will be used.",
    "服务暂时不可用，请稍后重试": "Service temporarily unavailable. Please try again later.",
    "服务接口版本不匹配，请更新应用或稍后重试": "Service endpoint mismatch. Please update the app or try again later.",
    "本月剩余额度：": "Remaining monthly credits: ",
    "安全连接校验失败，请检查系统时间或网络代理":
      "Secure connection verification failed. Check system time or network proxy.",
    "登录状态已失效，请重新登录": "Session expired. Please sign in again.",
    "当前账号权限或配额不足": "Insufficient permissions or quota for this account.",
    "请求参数或响应数据异常，请稍后重试": "Invalid request or response data. Please try again later.",
    "音频数据校验异常，请稍后重试": "Audio data verification failed. Please try again later.",
    "本机缓存或本地资源不可用": "Local cache or on-device resources are unavailable.",
    "本机加密存储异常，请检查设备空间": "Local encrypted storage error. Check available disk space.",
    "已连接网络": "Connected",
    "本机未连接网络": "Device offline",
    "服务连接正常": "Reachable",
    "本地服务未启动或连接被拒": "Local service not running or connection refused",
    "本机加密存储正常": "Healthy",
    "本机存储读写异常": "Read/write error",
    "MetricKit + Crashlytics（匿名）": "MetricKit + Crashlytics (Anonymous)",
    "仅本机 MetricKit（境内合规）": "MetricKit Only (CN Compliance)",
    "连接与故障诊断": "Connection & Diagnostics",
    "连通性与状态自检": "Connectivity Self-Check",
    "本机网络": "Device Network",
    "后端服务": "Backend Service",
    "本机存储": "Local Storage",
    "崩溃遥测": "Crash Telemetry",
    "重新检测": "Run Check Again",
    "正在检测…": "Checking...",
    "近期脱敏异常记录": "Recent Sanitized Faults",
    "近期无异常记录": "No recent faults recorded",
    "复制脱敏诊断摘要": "Copy Sanitized Diagnostics",
    "清空诊断记录": "Clear Diagnostics",
    "已复制脱敏诊断摘要（不含原帖、外链或凭证）":
      "Sanitized diagnostics copied (no posts, URLs, or credentials)",
    "诊断记录仅保存在本机，不包含原帖正文、外链、邮箱或登录凭证。":
      "Diagnostics stay on this device and never include post text, URLs, email, or credentials.",
    "字幕": "Subtitle",
    "上次听到": "Last played",
  ]

  /// Looks the text up in the language chosen in settings; falls back to the English table for
  /// newly introduced keys when the selected locale is English.
  init(appLocalized value: String.LocalizationValue) {
    let resolved = String(
      localized: value, bundle: AppLocalization.bundle, locale: AppLocalization.locale)
    if AppLocalization.locale.identifier.lowercased().hasPrefix("en"),
      let english = Self.englishFallbackTable[resolved]
    {
      self = english
    } else {
      self = resolved
    }
  }
}
