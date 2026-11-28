import SwiftUI

struct FeedbackFormView: View {
  @StateObject var model: FeedbackFormViewModel

  var body: some View {
    SettingsPage(title: SettingsCopy.feedback) {
      explanationBanner
      contentEditorSection
      if !model.availableRecentTaskIds.isEmpty {
        recentTasksSection
      }
      statusNoticeSection
    } bottom: {
      Button {
        Task { await model.submit() }
      } label: {
        Text(model.isSubmitting ? String(appLocalized: "正在提交…") : String(appLocalized: "提交意见"))
          .frame(maxWidth: .infinity, minHeight: DSButtonStyle.tallHeightPt)
      }
      .buttonStyle(.ds(.primary))
      .disabled(!model.canSubmit)
      .accessibilityIdentifier("feedback.submitButton")
    }
  }

  private var explanationBanner: some View {
    GroupedSection {
      Text(FeedbackFormViewModel.reproLinkExplanation)
        .dsText(.secondary)
        .foregroundStyle(DSColor.mutedForeground)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
    }
  }

  private var editorFooterText: String {
    let count = model.characterCount
    let maxLen = FeedbackFormViewModel.maxContentLength
    return String(
      appLocalized:
        "已输入 \(count)/\(maxLen) 字，随单自动附带客户端版本 \(model.appVersion) 与系统版本 \(model.osVersion)。"
    )
  }

  private var contentEditorSection: some View {
    GroupedSection(
      title: String(appLocalized: "意见与建议"),
      footer: editorFooterText
    ) {
      ZStack(alignment: .topLeading) {
        if model.content.isEmpty {
          Text(String(appLocalized: "请描述你遇到的问题或改进建议…"))
            .dsText(.body)
            .foregroundStyle(DSColor.mutedForeground.opacity(0.7))
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
        }
        TextEditor(text: $model.content)
          .frame(minHeight: 140)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .scrollContentBackground(.hidden)
          .accessibilityIdentifier("feedback.contentEditor")
      }
    }
  }

  private var recentTasksSection: some View {
    GroupedSection(
      title: String(appLocalized: "附带近期任务编号（可选，最多 5 条）"),
      footer: model.taskSelectionHint
    ) {
      ForEach(Array(model.availableRecentTaskIds.enumerated()), id: \.element) { index, taskId in
        if index > 0 { Divider().padding(.leading, 16) }
        taskSelectionRow(taskId: taskId)
      }
    }
  }

  private func taskSelectionRow(taskId: String) -> some View {
    let selected = model.isTaskSelected(taskId)
    return Button {
      model.toggleTaskSelection(taskId)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
          .foregroundStyle(selected ? DSColor.primary : DSColor.mutedForeground)
        Text(taskId)
          .dsText(.body)
          .foregroundStyle(DSColor.foreground)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 16)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder private var statusNoticeSection: some View {
    if let error = model.errorMessage {
      Text(error)
        .dsText(.secondary)
        .foregroundStyle(DSColor.destructive)
        .padding(.horizontal, 4)
    }
    if let receipt = model.submittedReceipt {
      Text(String(appLocalized: "已收到你的意见（编号 \(receipt.feedbackId)），感谢反馈。"))
        .dsText(.secondary)
        .foregroundStyle(DSColor.primary)
        .padding(.horizontal, 4)
        .accessibilityIdentifier("feedback.receiptLabel")
    }
  }
}
