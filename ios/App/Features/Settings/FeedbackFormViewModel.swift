import Combine
import Foundation
import UIKit

struct FeedbackSubmissionDraft: Sendable, Equatable {
  let content: String
  let appVersion: String
  let osVersion: String
  let recentTaskIds: [String]
}

@MainActor
final class FeedbackFormViewModel: ObservableObject {
  static let maxContentLength = 500
  static let maxSelectedTasks = 5

  static var reproLinkExplanation: String {
    String(appLocalized: "如需协助复现问题，可在意见中自愿附上公开帖子链接；排查完成后后台会及时清除该链接，不会用于其他用途。")
  }

  @Published var content = "" {
    didSet {
      if content.count > Self.maxContentLength {
        content = String(content.prefix(Self.maxContentLength))
      }
    }
  }
  @Published private(set) var availableRecentTaskIds: [String]
  @Published private(set) var selectedTaskIds: [String] = []
  @Published private(set) var isSubmitting = false
  @Published private(set) var errorMessage: String?
  @Published private(set) var taskSelectionHint: String?
  @Published private(set) var submittedReceipt: FeedbackSubmitResult?

  let appVersion: String
  let osVersion: String
  private let onSubmitFeedback:
    @Sendable (FeedbackSubmissionDraft) async throws -> FeedbackSubmitResult

  init(
    availableRecentTaskIds: [String] = [],
    appVersion: String? = nil,
    osVersion: String? = nil,
    onSubmitFeedback: (@Sendable (FeedbackSubmissionDraft) async throws -> FeedbackSubmitResult)? =
      nil
  ) {
    self.availableRecentTaskIds = availableRecentTaskIds
    self.appVersion =
      appVersion
      ?? (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
      ?? "2.6.0"
    self.osVersion = osVersion ?? "iOS \(UIDevice.current.systemVersion)"
    self.onSubmitFeedback =
      onSubmitFeedback
      ?? { _ in
        throw FeedbackServiceError.serviceUnavailable
      }
  }

  var characterCount: Int { content.count }
  var remainingCharacters: Int { max(0, Self.maxContentLength - content.count) }

  var canSubmit: Bool {
    let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && trimmed.count <= Self.maxContentLength && !isSubmitting
  }

  func isTaskSelected(_ taskId: String) -> Bool {
    selectedTaskIds.contains(taskId)
  }

  func toggleTaskSelection(_ taskId: String) {
    if let idx = selectedTaskIds.firstIndex(of: taskId) {
      selectedTaskIds.remove(at: idx)
      taskSelectionHint = nil
      return
    }
    guard selectedTaskIds.count < Self.maxSelectedTasks else {
      taskSelectionHint = String(appLocalized: "最多可选择 5 条近期任务编号")
      return
    }
    selectedTaskIds.append(taskId)
    taskSelectionHint = nil
  }

  /// Submits feedback and strictly preserves user input when network or server fails (IOS-HELP-06).
  func submit() async {
    let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= Self.maxContentLength else {
      errorMessage = String(appLocalized: "请输入 1 至 500 字的意见内容")
      return
    }
    isSubmitting = true
    errorMessage = nil
    defer { isSubmitting = false }

    let draft = FeedbackSubmissionDraft(
      content: trimmed,
      appVersion: appVersion,
      osVersion: osVersion,
      recentTaskIds: Array(selectedTaskIds.prefix(Self.maxSelectedTasks))
    )
    do {
      let receipt = try await onSubmitFeedback(draft)
      submittedReceipt = receipt
      content = ""
      selectedTaskIds = []
      taskSelectionHint = nil
    } catch {
      errorMessage = Self.localizedFailureMessage(for: error)
    }
  }

  private static func localizedFailureMessage(for error: Error) -> String {
    if let feedbackErr = error as? FeedbackServiceError {
      switch feedbackErr {
      case .notSignedIn:
        return String(appLocalized: "请先登录后再提交意见，已填内容已为你保留。")
      case .networkUnavailable:
        return String(appLocalized: "当前网络不可用，已填内容已为你保留，请联网后重试。")
      case .invalidPayload:
        return String(appLocalized: "意见内容格式有误，请检查后重试。")
      case .endpointMismatch, .serviceUnavailable:
        return String(appLocalized: "提交暂未成功，已填内容已为你保留，请稍后重试。")
      }
    }
    return String(appLocalized: "提交暂未成功，已填内容已为你保留，请稍后重试。")
  }
}
