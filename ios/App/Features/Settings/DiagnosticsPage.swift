import SharedKit
import SwiftUI

struct DiagnosticsPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsCopy.diagnostics) {
      selfCheckSection
      recentFaultsSection
      actionsSection
      if let notice = model.diagnosticsNotice {
        Text(notice).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
          .padding(.horizontal, 4)
      }
    }
    .task { await model.refreshDiagnostics() }
  }

  private var selfCheckSection: some View {
    GroupedSection(title: SettingsCopy.groupSelfCheck) {
      statusRow(
        label: SettingsCopy.deviceNetwork,
        value: model.connectivityCheck?.networkSummary ?? SettingsCopy.checkingNow,
        state: model.connectivityCheck?.networkState
      )
      Divider().padding(.leading, 16)
      statusRow(
        label: SettingsCopy.backendService,
        value: serviceValueText,
        state: model.connectivityCheck?.serviceState
      )
      Divider().padding(.leading, 16)
      statusRow(
        label: SettingsCopy.localStorage,
        value: model.connectivityCheck?.storageSummary ?? SettingsCopy.checkingNow,
        state: model.connectivityCheck?.storageState
      )
      Divider().padding(.leading, 16)
      ListRow(
        label: SettingsCopy.crashTelemetry,
        value: model.connectivityCheck?.telemetryModeSummary ?? "",
        showsChevron: false
      )
      Divider().padding(.leading, 16)
      ListRow(
        label: model.isCheckingConnectivity ? SettingsCopy.checkingNow : SettingsCopy.runSelfCheck,
        showsChevron: false
      ) {
        guard !model.isCheckingConnectivity else { return }
        Task { await model.refreshDiagnostics() }
      }
    }
  }

  private var recentFaultsSection: some View {
    GroupedSection(
      title: SettingsCopy.groupRecentFaults,
      footer: SettingsCopy.diagnosticsPrivacyFooter
    ) {
      if model.diagnosticEvents.isEmpty {
        Text(SettingsCopy.noRecentFaults)
          .dsText(.body)
          .foregroundStyle(DSColor.mutedForeground)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
          .padding(.vertical, 14)
      } else {
        let visibleEvents = Array(model.diagnosticEvents.prefix(15).enumerated())
        ForEach(visibleEvents, id: \.element.id) { index, event in
          if index > 0 { Divider().padding(.leading, 16) }
          eventRow(event)
        }
      }
    }
  }

  private var actionsSection: some View {
    GroupedSection {
      ListRow(label: SettingsCopy.copyDiagnosticsSummary, showsChevron: false) {
        Task { await model.copyDiagnosticsSummary() }
      }
      Divider().padding(.leading, 16)
      ListRow(
        label: SettingsCopy.clearDiagnostics,
        isDestructive: true,
        showsChevron: false
      ) {
        Task { await model.clearDiagnostics() }
      }
    }
  }

  private var serviceValueText: String {
    guard let check = model.connectivityCheck else { return SettingsCopy.checkingNow }
    if let latencyMs = check.serviceLatencyMs, check.serviceState == .healthy {
      return "\(check.serviceSummary) (\(latencyMs) ms)"
    }
    return check.serviceSummary
  }

  private func statusRow(label: String, value: String, state: DiagnosticCheckState?) -> some View {
    HStack(spacing: 12) {
      Circle()
        .fill(dotColor(for: state))
        .frame(width: 8, height: 8)
      Text(label).dsText(.listRow).foregroundStyle(DSColor.foreground)
      Spacer(minLength: 8)
      Text(value).dsText(.body).foregroundStyle(DSColor.mutedForeground).lineLimit(1)
    }
    .padding(.horizontal, 16)
    .frame(minHeight: 52)
  }

  private func eventRow(_ event: SanitizedDiagnosticEvent) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Text("\(event.module) · \(event.category.rawValue)")
          .dsText(.secondary)
          .foregroundStyle(DSColor.foreground)
        Spacer(minLength: 8)
        Text(Self.formatTimestamp(event.timestampEpochMs))
          .dsText(.secondary)
          .foregroundStyle(DSColor.mutedForeground)
      }
      Text(eventDetailText(event))
        .dsText(.secondary)
        .foregroundStyle(DSColor.mutedForeground)
        .lineLimit(2)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  private func eventDetailText(_ event: SanitizedDiagnosticEvent) -> String {
    var parts = [event.errorCode]
    if let status = event.httpStatusCode { parts.append("HTTP \(status)") }
    if let trace = event.traceId, !trace.isEmpty { parts.append("trace:\(trace)") }
    return parts.joined(separator: " · ")
  }

  private func dotColor(for state: DiagnosticCheckState?) -> Color {
    switch state {
    case .healthy: return .green
    case .warning: return .orange
    case .failed: return DSColor.destructive
    case nil: return DSColor.mutedForeground
    }
  }

  private static func formatTimestamp(_ epochMs: Int64) -> String {
    let date = Date(timeIntervalSince1970: Double(epochMs) / 1_000.0)
    return date.formatted(date: .omitted, time: .standard)
  }
}
