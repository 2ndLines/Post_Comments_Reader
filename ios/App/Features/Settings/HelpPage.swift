import SharedKit
import SwiftUI
import UIKit

struct HelpPage: View {
  @ObservedObject var model: SettingsViewModel
  var recentTaskIdsProvider: @Sendable () -> [String] = { [] }
  var onSubmitFeedback: (@Sendable (FeedbackSubmissionDraft) async throws -> FeedbackSubmitResult)?
  var onSubmitComplaint: ComplaintSubmitHandler?
  var onLoadComplaints: (@Sendable () async throws -> [ClientComplaintRecord])?
  var onCopySupportCode: (String) -> Void = { UIPasteboard.general.string = $0 }

  @State private var openIndex: Int?
  @State private var copiedSupportNotice = false

  static func showsComplianceComplaints(for region: RegionCode) -> Bool {
    region == .cnRegion
  }

  static func copySupportCode(_ code: String, writer: (String) -> Void) -> Bool {
    let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    writer(trimmed)
    return true
  }

  private var activeRegion: RegionCode {
    model.summary?.homeRegion ?? RegionBundleProfile.resolveHomeRegion()
  }

  /// Answers follow the prototype's help centre text.
  static var faq: [(question: String, answer: String)] {
    [
      (
        String(appLocalized: "为什么提示本期额度已用完？"),
        String(
          appLocalized:
            "云端生成节目、翻译和语音合成共用本期统一额度，倍速播放不额外消耗额度，复听已缓存内容、样帖与本机语音朗读均不消耗额度。额度用完后可以升级方案，或改用本机语音朗读。"
        )
      ),
      (
        String(appLocalized: "站点登录信息会上传吗？"),
        String(appLocalized: "不会。登录信息只保存在本机钥匙串里，只用于本机读取帖子，不会上传，也不会写入日志。")
      ),
      (
        String(appLocalized: "为什么有的帖子需要登录？"),
        String(appLocalized: "部分站点的内容需要登录后才能读取。在设置的“隐私与安全”里登录对应站点，就可以收听这些帖子。")
      ),
      (
        String(appLocalized: "外语帖子怎么收听？"),
        String(appLocalized: "默认译成播报语言收听。在播放选项里可以改为朗读原文，个别语种暂不支持原文朗读。免译语言里的帖子会直接朗读原文。")
      ),
      (
        String(appLocalized: "怎么删除我的数据？"),
        String(appLocalized: "在设置的“账号”里选择注销账号，会删除云端账号、额度记录和本机全部数据，无法恢复。只想清理本机内容，可以到“存储空间”。")
      ),
    ]
  }

  var body: some View {
    SettingsPage(title: SettingsSection.help.title) {
      supportCodeSection
      faqSection
      feedbackAndDiagnosticsSection
      if Self.showsComplianceComplaints(for: activeRegion) {
        cnComplianceComplaintsSection
      }
    }
  }

  @ViewBuilder private var supportCodeSection: some View {
    if let supportCode = model.summary?.supportCode, !supportCode.isEmpty {
      GroupedSection(
        title: SettingsCopy.supportCode,
        footer: copiedSupportNotice
          ? String(appLocalized: "已复制支持识别码，联系支持或提交反馈时可直接提供。")
          : String(appLocalized: "点击复制你的专属支持识别码，方便排查账号与额度问题。")
      ) {
        ListRow(
          label: supportCode,
          value: copiedSupportNotice ? String(appLocalized: "已复制") : String(appLocalized: "复制"),
          systemImage: "doc.on.doc",
          showsChevron: false
        ) {
          if Self.copySupportCode(supportCode, writer: onCopySupportCode) {
            copiedSupportNotice = true
          }
        }
        .accessibilityIdentifier("help.supportCodeRow")
      }
    }
  }

  private var faqSection: some View {
    GroupedSection(title: SettingsCopy.groupFAQ) {
      ForEach(Array(Self.faq.enumerated()), id: \.offset) { index, item in
        if index > 0 { Divider().padding(.leading, 16) }
        faqRow(index: index, question: item.question, answer: item.answer)
      }
    }
  }

  private func faqRow(index: Int, question: String, answer: String) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        openIndex = openIndex == index ? nil : index
      } label: {
        HStack(spacing: 12) {
          Text(question).dsText(.listRow).foregroundStyle(DSColor.foreground)
            .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
          Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold))
            .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
            .rotationEffect(.degrees(openIndex == index ? 180 : 0))
        }
        .frame(minHeight: 52).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      if openIndex == index {
        Text(answer).dsText(.body).foregroundStyle(DSColor.mutedForeground)
          .padding(.bottom, 12)
      }
    }
    .padding(.horizontal, 16)
  }

  private var feedbackAndDiagnosticsSection: some View {
    GroupedSection {
      NavigationLink {
        DiagnosticsPage(model: model)
      } label: {
        ListRow(label: SettingsCopy.diagnostics, systemImage: "stethoscope", isNavigation: true)
      }
      .buttonStyle(.plain)
      Divider().padding(.leading, 16)
      NavigationLink {
        FeedbackFormView(
          model: FeedbackFormViewModel(
            availableRecentTaskIds: recentTaskIdsProvider(),
            onSubmitFeedback: onSubmitFeedback
          )
        )
      } label: {
        ListRow(
          label: SettingsCopy.feedback,
          systemImage: "text.bubble",
          isNavigation: true
        )
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("help.feedbackRow")
    }
  }

  private var cnComplianceComplaintsSection: some View {
    GroupedSection(title: String(appLocalized: "内容合规与投诉")) {
      NavigationLink {
        ComplaintsView(
          model: ComplaintsViewModel(
            region: activeRegion,
            initialTab: .submit,
            onSubmitComplaint: onSubmitComplaint,
            onLoadComplaints: onLoadComplaints
          )
        )
      } label: {
        ListRow(
          label: String(appLocalized: "投诉举报"),
          systemImage: "exclamationmark.shield",
          isNavigation: true
        )
      }
      .buttonStyle(.plain)
      Divider().padding(.leading, 16)
      NavigationLink {
        ComplaintsView(
          model: ComplaintsViewModel(
            region: activeRegion,
            initialTab: .myComplaints,
            onSubmitComplaint: onSubmitComplaint,
            onLoadComplaints: onLoadComplaints
          )
        )
      } label: {
        ListRow(
          label: String(appLocalized: "我的投诉"),
          systemImage: "list.bullet.rectangle",
          isNavigation: true
        )
      }
      .buttonStyle(.plain)
    }
  }
}
