import Combine
import Foundation
import SharedKit

enum ComplaintsTab: String, CaseIterable, Identifiable, Sendable {
  case submit
  case myComplaints

  var id: String { rawValue }

  var title: String {
    switch self {
    case .submit: return String(appLocalized: "提交投诉")
    case .myComplaints: return String(appLocalized: "我的投诉")
    }
  }
}

@MainActor
final class ComplaintsViewModel: ObservableObject {
  static let maxDescriptionLength = 500

  static var slaNotice: String {
    String(appLocalized: "合规投诉受理承诺：我们将在 15 个工作日内完成核查与处置，处理进度可在“我的投诉”中随时查看。")
  }

  let region: RegionCode
  @Published var activeTab: ComplaintsTab
  @Published var selectedCategory: ComplianceComplaintCategory = .illegalContent
  @Published var taskId: String
  @Published var descriptionText = "" {
    didSet {
      if descriptionText.count > Self.maxDescriptionLength {
        descriptionText = String(descriptionText.prefix(Self.maxDescriptionLength))
      }
    }
  }
  @Published private(set) var complaints: [ClientComplaintRecord] = []
  @Published private(set) var isSubmitting = false
  @Published private(set) var isLoadingList = false
  @Published private(set) var errorMessage: String?
  @Published private(set) var submittedComplaint: ClientComplaintRecord?

  private let onSubmitComplaint:
    @Sendable (ComplianceComplaintCategory, String?, String?) async throws -> ClientComplaintRecord
  private let onLoadComplaints: @Sendable () async throws -> [ClientComplaintRecord]

  init(
    region: RegionCode,
    initialTab: ComplaintsTab = .submit,
    initialTaskId: String? = nil,
    onSubmitComplaint: (
      @Sendable (ComplianceComplaintCategory, String?, String?) async throws
        -> ClientComplaintRecord
    )? = nil,
    onLoadComplaints: (@Sendable () async throws -> [ClientComplaintRecord])? = nil
  ) {
    self.region = region
    self.activeTab = initialTab
    self.taskId = initialTaskId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    self.onSubmitComplaint =
      onSubmitComplaint
      ?? { _, _, _ in
        throw ComplaintServiceError.serviceUnavailable
      }
    self.onLoadComplaints = onLoadComplaints ?? { [] }
  }

  var isSupportedInRegion: Bool { region == .cnRegion }

  var canSubmit: Bool {
    isSupportedInRegion && !isSubmitting && descriptionText.count <= Self.maxDescriptionLength
  }

  func submit() async {
    guard isSupportedInRegion else {
      errorMessage = String(appLocalized: "当前区域不提供境内合规投诉通道。")
      return
    }
    isSubmitting = true
    errorMessage = nil
    defer { isSubmitting = false }

    let normalizedTask = taskId.trimmingCharacters(in: .whitespacesAndNewlines)
    let normalizedDesc = descriptionText.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      let record = try await onSubmitComplaint(
        selectedCategory,
        normalizedTask.isEmpty ? nil : normalizedTask,
        normalizedDesc.isEmpty ? nil : normalizedDesc
      )
      submittedComplaint = record
      complaints.insert(record, at: 0)
      descriptionText = ""
    } catch {
      errorMessage = Self.localizedFailureMessage(for: error)
    }
  }

  func refreshComplaints() async {
    guard isSupportedInRegion else {
      complaints = []
      return
    }
    isLoadingList = true
    errorMessage = nil
    defer { isLoadingList = false }
    do {
      complaints = try await onLoadComplaints()
    } catch {
      errorMessage = Self.localizedFailureMessage(for: error)
    }
  }

  private static func localizedFailureMessage(for error: Error) -> String {
    if let complaintErr = error as? ComplaintServiceError {
      switch complaintErr {
      case .notSupportedInRegion:
        return String(appLocalized: "当前区域不提供境内合规投诉通道。")
      case .notSignedIn:
        return String(appLocalized: "请先登录后再提交或查看投诉。")
      case .networkUnavailable:
        return String(appLocalized: "网络暂不可用，已填写内容已保留，请稍后重试。")
      case .invalidPayload:
        return String(appLocalized: "投诉内容超出限制或格式有误，请检查后重试。")
      case .endpointMismatch, .serviceUnavailable:
        return String(appLocalized: "投诉服务暂不可用，已填写内容已保留，请稍后重试。")
      }
    }
    return String(appLocalized: "投诉提交暂未成功，已填写内容已保留，请稍后重试。")
  }
}
