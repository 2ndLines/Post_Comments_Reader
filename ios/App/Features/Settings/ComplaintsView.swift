import SharedKit
import SwiftUI

struct ComplaintsView: View {
  @StateObject var model: ComplaintsViewModel
  var onClose: (() -> Void)?

  var body: some View {
    SettingsPage(title: String(appLocalized: "投诉与举报"), onBack: onClose) {
      if !model.isSupportedInRegion {
        unsupportedRegionCard
      } else {
        Picker(String(appLocalized: "投诉视图"), selection: $model.activeTab) {
          ForEach(ComplaintsTab.allCases) { tab in
            Text(tab.title).tag(tab)
          }
        }
        .pickerStyle(.segmented)

        if model.activeTab == .submit {
          submitFormSections
        } else {
          myComplaintsSection
        }

        if let error = model.errorMessage {
          Text(error)
            .dsText(.secondary)
            .foregroundStyle(DSColor.destructive)
            .padding(.horizontal, 4)
        }
      }
    } bottom: {
      if model.isSupportedInRegion && model.activeTab == .submit {
        Button {
          Task { await model.submit() }
        } label: {
          Text(model.isSubmitting ? String(appLocalized: "正在提交…") : String(appLocalized: "提交投诉"))
            .frame(maxWidth: .infinity, minHeight: DSButtonStyle.tallHeightPt)
        }
        .buttonStyle(.ds(.primary))
        .disabled(!model.canSubmit)
      }
    }
    .task {
      if model.activeTab == .myComplaints {
        await model.refreshComplaints()
      }
    }
    .onChange(of: model.activeTab) { _, nextTab in
      if nextTab == .myComplaints {
        Task { await model.refreshComplaints() }
      }
    }
  }

  private var unsupportedRegionCard: some View {
    GroupedSection {
      Text(String(appLocalized: "境内合规投诉通道仅面向中国大陆区账号开放。"))
        .dsText(.body)
        .foregroundStyle(DSColor.mutedForeground)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
    }
  }

  @ViewBuilder private var submitFormSections: some View {
    GroupedSection(title: String(appLocalized: "投诉类别")) {
      let categories = Array(ComplianceComplaintCategory.allCases.enumerated())
      ForEach(categories, id: \.element.id) { index, category in
        if index > 0 { Divider().padding(.leading, 16) }
        categoryRow(category)
      }
    }

    GroupedSection(title: String(appLocalized: "关联任务编号（可选）")) {
      TextField(String(appLocalized: "如从播放页发起会自动填充"), text: $model.taskId)
        .dsText(.body)
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
    }

    GroupedSection(
      title: String(appLocalized: "补充说明（可选）"),
      footer: descriptionFooter
    ) {
      TextEditor(text: $model.descriptionText)
        .frame(minHeight: 110)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .scrollContentBackground(.hidden)
    }

    if let submitted = model.submittedComplaint {
      Text(String(appLocalized: "投诉已受理（单号 \(submitted.complaintId)），可在“我的投诉”跟踪进度。"))
        .dsText(.secondary)
        .foregroundStyle(DSColor.primary)
        .padding(.horizontal, 4)
    }
  }

  private var descriptionFooter: String {
    let count = model.descriptionText.count
    let maxLen = ComplaintsViewModel.maxDescriptionLength
    return String(appLocalized: "已输入 \(count)/\(maxLen) 字。\(ComplaintsViewModel.slaNotice)")
  }

  private func categoryRow(_ category: ComplianceComplaintCategory) -> some View {
    let selected = model.selectedCategory == category
    return Button {
      model.selectedCategory = category
    } label: {
      HStack(spacing: 12) {
        Text(category.title).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer(minLength: 0)
        if selected {
          Image(systemName: "checkmark").foregroundStyle(DSColor.primary)
        }
      }
      .padding(.horizontal, 16)
      .frame(minHeight: 50)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private var myComplaintsSection: some View {
    GroupedSection(
      title: String(appLocalized: "我的投诉记录"),
      footer: ComplaintsViewModel.slaNotice
    ) {
      if model.isLoadingList {
        HStack(spacing: 10) {
          ProgressView()
          Text(String(appLocalized: "正在加载投诉记录…"))
            .dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
        }
        .padding(16)
      } else if model.complaints.isEmpty {
        Text(String(appLocalized: "暂无投诉记录"))
          .dsText(.body)
          .foregroundStyle(DSColor.mutedForeground)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
      } else {
        ForEach(Array(model.complaints.enumerated()), id: \.element.id) { index, item in
          if index > 0 { Divider().padding(.leading, 16) }
          complaintRow(item)
        }
      }
    }
  }

  private func complaintRow(_ item: ClientComplaintRecord) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(item.category.title).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer(minLength: 8)
        Text(item.status.title).dsText(.caption).foregroundStyle(DSColor.primary)
      }
      Text(String(appLocalized: "单号：\(item.complaintId)"))
        .dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      if let taskId = item.taskId, !taskId.isEmpty {
        Text(String(appLocalized: "关联任务：\(taskId)"))
          .dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      }
      if let summary = item.resolutionSummary, !summary.isEmpty {
        Text(summary).dsText(.secondary).foregroundStyle(DSColor.foreground)
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }
}
