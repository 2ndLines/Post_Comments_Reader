import SharedKit
import SwiftUI

/// Active offline and runtime service-flag status rendered at the top of `HomeView`
/// (`IOS-OFF-04..06`, `IOS-BILL-06`, PRD Section 6 unified error presentation).
struct HomeServiceStatus: Sendable, Equatable {
  var isOffline: Bool
  var isServiceMaintenance: Bool
  var isCrossLangDisabled: Bool
  var dailyFupResetAtEpochMs: Int64?

  init(
    isOffline: Bool = false,
    isServiceMaintenance: Bool = false,
    isCrossLangDisabled: Bool = false,
    dailyFupResetAtEpochMs: Int64? = nil
  ) {
    self.isOffline = isOffline
    self.isServiceMaintenance = isServiceMaintenance
    self.isCrossLangDisabled = isCrossLangDisabled
    self.dailyFupResetAtEpochMs = dailyFupResetAtEpochMs
  }
}

enum ServiceStatusBannerKind: Sendable, Equatable {
  case offline
  case serviceMaintenance
  case crossLangDisabled
  case dailyFupExceeded(resetAtEpochMs: Int64)
}

struct ServiceStatusBannerDescriptor: Sendable, Equatable, Identifiable {
  let id: String
  let kind: ServiceStatusBannerKind
  let systemImage: String
  let message: String
  let nextStepHint: String?
  let accessibilityIdentifier: String
}

/// Unified Section 6 banner mapper so screens never assemble ad-hoc offline/flag copy.
enum ServiceStatusBannerResolver {
  static func activeBanners(
    for status: HomeServiceStatus,
    locale: Locale = .current,
    timeZone: TimeZone = .current
  ) -> [ServiceStatusBannerDescriptor] {
    var result: [ServiceStatusBannerDescriptor] = []
    if status.isOffline {
      result.append(offlineBanner())
    }
    if status.isServiceMaintenance {
      result.append(serviceMaintenanceBanner())
    }
    if status.isCrossLangDisabled {
      result.append(crossLangDisabledBanner())
    }
    if let resetAtEpochMs = status.dailyFupResetAtEpochMs {
      result.append(
        dailyFupExceededBanner(resetAtEpochMs: resetAtEpochMs, locale: locale, timeZone: timeZone))
    }
    return result
  }

  static func banner(
    for errorCode: ConvergedErrorCode,
    resetAtEpochMs: Int64? = nil,
    locale: Locale = .current,
    timeZone: TimeZone = .current
  ) -> ServiceStatusBannerDescriptor? {
    switch errorCode {
    case .serviceMaintenance:
      return serviceMaintenanceBanner()
    case .crossLangDisabled:
      return crossLangDisabledBanner()
    case .dailyFupExceeded:
      let fallbackResetMs = resetAtEpochMs ?? 0
      return dailyFupExceededBanner(
        resetAtEpochMs: fallbackResetMs, locale: locale, timeZone: timeZone)
    default:
      return nil
    }
  }

  static func offlineBanner() -> ServiceStatusBannerDescriptor {
    ServiceStatusBannerDescriptor(
      id: "offline",
      kind: .offline,
      systemImage: "wifi.slash",
      message: String(appLocalized: "当前离线，正在播放已缓存内容或使用本机语音"),
      nextStepHint: nil,
      accessibilityIdentifier: "home.banner.offline"
    )
  }

  static func serviceMaintenanceBanner() -> ServiceStatusBannerDescriptor {
    ServiceStatusBannerDescriptor(
      id: "service_maintenance",
      kind: .serviceMaintenance,
      systemImage: "wrench.and.screwdriver",
      message: String(appLocalized: "服务维护中，可继续收听已缓存内容或使用本机语音"),
      nextStepHint: String(appLocalized: "复听已缓存内容与本机朗读不受影响"),
      accessibilityIdentifier: "home.banner.serviceMaintenance"
    )
  }

  static func crossLangDisabledBanner() -> ServiceStatusBannerDescriptor {
    ServiceStatusBannerDescriptor(
      id: "cross_lang_disabled",
      kind: .crossLangDisabled,
      systemImage: "character.bubble",
      message: String(appLocalized: "暂时只能用本机翻译朗读"),
      nextStepHint: String(appLocalized: "外文帖将使用本机翻译朗读或跳过"),
      accessibilityIdentifier: "home.banner.crossLangDisabled"
    )
  }

  static func dailyFupExceededBanner(
    resetAtEpochMs: Int64,
    locale: Locale = .current,
    timeZone: TimeZone = .current
  ) -> ServiceStatusBannerDescriptor {
    let timeText = formatLocalResetTime(
      resetAtEpochMs: resetAtEpochMs, locale: locale, timeZone: timeZone)
    let message = String(appLocalized: "今日生成次数已达上限，将于 \(timeText) 恢复")
    return ServiceStatusBannerDescriptor(
      id: "daily_fup_exceeded",
      kind: .dailyFupExceeded(resetAtEpochMs: resetAtEpochMs),
      systemImage: "clock.badge.exclamationmark",
      message: message,
      nextStepHint: String(appLocalized: "复听已缓存内容、本机朗读与样帖不受影响"),
      accessibilityIdentifier: "home.banner.dailyFupExceeded"
    )
  }

  static func formatLocalResetTime(
    resetAtEpochMs: Int64,
    locale: Locale = .current,
    timeZone: TimeZone = .current
  ) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.dateStyle = .none
    formatter.timeStyle = .short
    let clampedMs = max(0, resetAtEpochMs)
    return formatter.string(from: Date(timeIntervalSince1970: Double(clampedMs) / 1_000.0))
  }
}

struct ServiceStatusBannerView: View {
  let status: HomeServiceStatus
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  var body: some View {
    let banners = ServiceStatusBannerResolver.activeBanners(for: status)
    if !banners.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        ForEach(banners) { banner in
          bannerCard(banner)
        }
      }
      .transition(.move(edge: .top).combined(with: .opacity))
    }
  }

  private func bannerCard(_ banner: ServiceStatusBannerDescriptor) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: banner.systemImage)
        .font(.system(size: 16, weight: .semibold))
        .foregroundStyle(DSColor.statusWarningFg)
        .padding(.top, 2)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(banner.message)
          .dsText(.secondary)
          .fontWeight(.medium)
          .foregroundStyle(DSColor.statusWarningFg)
          .fixedSize(horizontal: false, vertical: true)
        if let hint = banner.nextStepHint {
          Text(hint)
            .dsText(.caption)
            .foregroundStyle(DSColor.statusWarningFg.opacity(0.88))
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .background(
      reduceTransparency ? DSColor.card : DSColor.statusWarningBg,
      in: RoundedRectangle(cornerRadius: DSRadius.inset)
    )
    .overlay(
      RoundedRectangle(cornerRadius: DSRadius.inset)
        .strokeBorder(DSColor.statusWarningFg.opacity(0.22), lineWidth: 1)
    )
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier(banner.accessibilityIdentifier)
  }
}
