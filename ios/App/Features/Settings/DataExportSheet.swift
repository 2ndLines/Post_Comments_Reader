import SharedKit
import SwiftUI
import UIKit

@MainActor
final class DataExportViewModel: ObservableObject {
  @Published private(set) var record: DataExportRecord?
  @Published private(set) var isLoading = false
  @Published private(set) var isDownloading = false
  @Published private(set) var shareFileURL: URL?
  @Published private(set) var errorMessage: String?

  private let service: (any DataExportServicing)?
  private let epochMsProvider: @Sendable () -> Int64

  init(
    service: (any DataExportServicing)?,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs
  ) {
    self.service = service
    self.epochMsProvider = epochMsProvider
  }

  var isExportReadyForDownload: Bool {
    guard let record, record.status == .ready else { return false }
    if let expiresAt = record.expiresAtEpochMs, epochMsProvider() >= expiresAt {
      return false
    }
    return true
  }

  func loadLatest() async {
    guard let service else { return }
    isLoading = true
    errorMessage = nil
    defer { isLoading = false }
    do {
      record = try await service.fetchLatestExport()
    } catch {
      errorMessage = Self.localizedFailureMessage(error)
    }
  }

  func requestNewExport() async {
    guard let service else {
      errorMessage = String(appLocalized: "当前暂不可导出数据，请稍后重试")
      return
    }
    isLoading = true
    errorMessage = nil
    defer { isLoading = false }
    do {
      record = try await service.requestExport()
    } catch {
      errorMessage = Self.localizedFailureMessage(error)
    }
  }

  func downloadForShare() async {
    guard let service, let exportId = record?.exportId, isExportReadyForDownload else { return }
    isDownloading = true
    errorMessage = nil
    defer { isDownloading = false }
    do {
      shareFileURL = try await service.downloadExportToTemporaryFile(exportId: exportId)
    } catch {
      errorMessage = Self.localizedFailureMessage(error)
    }
  }

  func handleShareCompleted(fileURL: URL) {
    if let service {
      service.cleanupTemporaryExportFile(at: fileURL)
    } else {
      try? FileManager.default.removeItem(at: fileURL)
    }
    if shareFileURL == fileURL {
      shareFileURL = nil
    }
  }

  func cleanupPendingShareFile() {
    guard let fileURL = shareFileURL else { return }
    handleShareCompleted(fileURL: fileURL)
  }

  static func localizedFailureMessage(_ failure: DataExportFailure) -> String {
    switch failure {
    case .notSignedIn: return String(appLocalized: "登录已失效，请重新登录")
    case .alreadyInProgress: return String(appLocalized: "已有正在进行中的导出请求，请稍候")
    case .expiredOrNotFound: return String(appLocalized: "导出文件已过期，请重新发起导出")
    case .forbidden: return String(appLocalized: "无权下载该导出文件")
    case .networkUnavailable: return String(appLocalized: "网络不可用，请检查网络后重试")
    case .serverError: return String(appLocalized: "服务暂时不可用，请稍后重试")
    case .fileWriteFailed: return String(appLocalized: "本机存储空间不足，无法保存临时文件")
    }
  }
}

struct DataExportActivitySheet: UIViewControllerRepresentable {
  let fileURL: URL
  let onComplete: (URL) -> Void

  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
    let url = fileURL
    let completion = onComplete
    controller.completionWithItemsHandler = { _, _, _, _ in
      completion(url)
    }
    return controller
  }

  func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

struct DataExportSheet: View {
  @StateObject private var viewModel: DataExportViewModel
  let onClose: () -> Void

  init(service: (any DataExportServicing)?, onClose: @escaping () -> Void) {
    _viewModel = StateObject(wrappedValue: DataExportViewModel(service: service))
    self.onClose = onClose
  }

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: String(appLocalized: "导出我的数据"), onClose: onClose)
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          descriptionCard
          statusCard
          actionSection
          if let error = viewModel.errorMessage {
            Text(error).dsText(.secondary).foregroundStyle(DSColor.destructive)
              .padding(.horizontal, 4)
          }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 32)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.medium, .large])
    .task { await viewModel.loadLatest() }
    .onDisappear { viewModel.cleanupPendingShareFile() }
    .sheet(
      isPresented: Binding(
        get: { viewModel.shareFileURL != nil },
        set: { presented in if !presented { viewModel.cleanupPendingShareFile() } }
      )
    ) {
      if let fileURL = viewModel.shareFileURL {
        DataExportActivitySheet(fileURL: fileURL) { completedURL in
          viewModel.handleShareCompleted(fileURL: completedURL)
        }
      }
    }
  }

  private var descriptionCard: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(String(appLocalized: "数据导出说明")).dsText(.cardTitle).foregroundStyle(DSColor.foreground)
      Text(
        String(
          appLocalized:
            "导出包仅包含账号元数据、订阅档位、额度汇总与偏好设置，不包含帖子正文、评论与第三方站点凭证。生成后 7 天内可下载，分享结束后本机临时副本会立即删除。"
        )
      )
      .dsText(.body).foregroundStyle(DSColor.mutedForeground)
      .fixedSize(horizontal: false, vertical: true)
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private var statusCard: some View {
    GroupedSection(title: String(appLocalized: "当前状态")) {
      ListRow(label: String(appLocalized: "导出状态"), value: statusLabel, showsChevron: false)
      if let expiresAt = viewModel.record?.expiresAtEpochMs, viewModel.isExportReadyForDownload {
        Divider().padding(.leading, 16)
        ListRow(
          label: String(appLocalized: "下载有效期至"),
          value: Self.formatLocalDateTime(expiresAt),
          showsChevron: false
        )
      }
    }
  }

  private var actionSection: some View {
    VStack(spacing: 12) {
      if viewModel.isExportReadyForDownload {
        Button {
          Task { await viewModel.downloadForShare() }
        } label: {
          Text(
            viewModel.isDownloading
              ? String(appLocalized: "正在准备下载…") : String(appLocalized: "下载并保存到文件")
          )
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
        .disabled(viewModel.isDownloading)
        .accessibilityIdentifier("dataExport.downloadButton")
      }
      Button {
        Task { await viewModel.requestNewExport() }
      } label: {
        Text(
          viewModel.isLoading
            ? String(appLocalized: "正在提交导出请求…") : String(appLocalized: "发起新的数据导出")
        )
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.ds(viewModel.isExportReadyForDownload ? .secondary : .primary))
      .disabled(viewModel.isLoading || viewModel.record?.status == .pending)
      .accessibilityIdentifier("dataExport.requestButton")
    }
  }

  private var statusLabel: String {
    guard let record = viewModel.record else { return String(appLocalized: "未发起") }
    if record.status == .ready && !viewModel.isExportReadyForDownload {
      return String(appLocalized: "已过期")
    }
    switch record.status {
    case .pending: return String(appLocalized: "正在准备")
    case .ready: return String(appLocalized: "可下载")
    case .expired: return String(appLocalized: "已过期")
    case .failed: return String(appLocalized: "导出失败")
    }
  }

  private static func formatLocalDateTime(_ epochMs: Int64) -> String {
    Date(timeIntervalSince1970: Double(epochMs) / 1_000.0)
      .formatted(date: .abbreviated, time: .shortened)
  }
}
