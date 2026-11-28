import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor FeedbackMockTransport: StreamingHttpTransport {
  private var handlers: [String: @Sendable (String, [String: String], Data?) -> (Int, Data)] = [:]
  private(set) var recordedRequests: [(method: String, path: String, headers: [String: String])] =
    []

  func register(
    method: String,
    path: String,
    handler: @escaping @Sendable (String, [String: String], Data?) -> (Int, Data)
  ) {
    handlers["\(method) \(path)"] = handler
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    recordedRequests.append((method, url.path, headers))
    if let handler = handlers["\(method) \(url.path)"] {
      return handler(method, headers, body)
    }
    return (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

struct HelpFeedbackAndComplaintsTests {
  private static func makeService(
    region: RegionCode,
    transport: FeedbackMockTransport
  ) async throws -> BffFeedbackAndComplaintsService {
    let url = try #require(URL(string: "http://127.0.0.1:8787"))
    let config = BffRuntimeConfig(
      defaultRegion: region, baseURL: url, allowsLocalPlaintextHTTP: true)
    let sessionStore = BffSessionStore(keychain: InMemoryKeychainVault(), defaultRegion: region)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "usr_help_1",
        displayName: "Help User",
        homeRegion: region,
        tier: .plus,
        accessToken: "tok_help_1234567890",
        hmacSigningKey: "hmac_help_secret_1234567890",
        supportCode: "SUP-CN-556677"
      )
    )
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    return BffFeedbackAndComplaintsService(
      config: config,
      transport: transport,
      sessionStore: sessionStore,
      signer: signer,
      epochMsProvider: { 1_760_000_000_000 }
    )
  }

  @Test
  func bffServiceSubmitsSignedFeedbackAndCnComplaintsAndBlocksGlobalComplaints() async throws {
    let cnTransport = FeedbackMockTransport()
    let cnService = try await Self.makeService(region: .cnRegion, transport: cnTransport)

    await cnTransport.register(
      method: "POST",
      path: ConvergedApiRoute.accountFeedbackSubmit.rawValue
    ) { _, headers, _ in
      let signed =
        !(headers["X-Payload-HMAC"] ?? "").isEmpty
        && headers["Authorization"] == "Bearer tok_help_1234567890"
      return (
        signed ? 200 : 401,
        Data(#"{"feedback_id":"fbk_001","submitted_at_epoch_ms":1760000000000}"#.utf8)
      )
    }
    await cnTransport.register(
      method: "POST",
      path: ConvergedApiRoute.complianceComplaintSubmit.rawValue
    ) { _, headers, _ in
      let signed = !(headers["X-Payload-HMAC"] ?? "").isEmpty
      let body = """
        {
          "complaint_id": "cmp_cn_001",
          "category": "SYNTHESIS_LABEL",
          "task_id": "tsk_now_42",
          "status": "RECEIVED",
          "resolution_summary": null,
          "submitted_at_epoch_ms": 1760000000000,
          "updated_at_epoch_ms": 1760000000000
        }
        """
      return (signed ? 200 : 401, Data(body.utf8))
    }
    await cnTransport.register(
      method: "GET",
      path: ConvergedApiRoute.complianceComplaintsList.rawValue
    ) { _, _, _ in
      let body = """
        {
          "items": [
            {
              "complaint_id": "cmp_cn_001",
              "category": "SYNTHESIS_LABEL",
              "task_id": "tsk_now_42",
              "status": "IN_REVIEW",
              "resolution_summary": null,
              "submitted_at_epoch_ms": 1760000000000,
              "updated_at_epoch_ms": 1760000005000
            }
          ]
        }
        """
      return (200, Data(body.utf8))
    }

    let fbk = try await cnService.submitFeedback(
      content: "测试反馈内容",
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      recentTaskIds: ["tsk_1", "tsk_2"]
    )
    #expect(fbk.feedbackId == "fbk_001")

    let submittedCmp = try await cnService.submitComplaint(
      category: .synthesisLabel,
      taskId: "tsk_now_42",
      description: "播报结尾缺少合成提示"
    )
    #expect(submittedCmp.complaintId == "cmp_cn_001")
    #expect(submittedCmp.status == .received)

    let listed = try await cnService.listComplaints()
    #expect(listed.count == 1)
    #expect(listed.first?.status == .inReview)

    let globalTransport = FeedbackMockTransport()
    let globalService = try await Self.makeService(
      region: .globalRegion, transport: globalTransport)
    await #expect(throws: ComplaintServiceError.notSupportedInRegion) {
      _ = try await globalService.submitComplaint(
        category: .other, taskId: nil, description: "global")
    }
    await #expect(throws: ComplaintServiceError.notSupportedInRegion) {
      _ = try await globalService.listComplaints()
    }
  }

  @Test @MainActor
  func feedbackFormCaps500CharsAnd5TasksAndPreservesTextOnFailure() async {
    let available = ["t1", "t2", "t3", "t4", "t5", "t6"]
    let vm = FeedbackFormViewModel(
      availableRecentTaskIds: available,
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      onSubmitFeedback: { _ in throw FeedbackServiceError.networkUnavailable }
    )
    vm.content = String(repeating: "反", count: 520)
    #expect(vm.content.count == 500)
    #expect(vm.remainingCharacters == 0)

    for id in available { vm.toggleTaskSelection(id) }
    #expect(vm.selectedTaskIds.count == 5)
    #expect(!vm.isTaskSelected("t6"))
    #expect(vm.taskSelectionHint != nil)

    let draftBefore = vm.content
    let tasksBefore = vm.selectedTaskIds
    await vm.submit()
    #expect(vm.errorMessage != nil)
    #expect(vm.content == draftBefore)
    #expect(vm.selectedTaskIds == tasksBefore)
    #expect(vm.submittedReceipt == nil)
  }

  @Test @MainActor
  func feedbackFormClearsInputAfterSuccessfulSubmit() async {
    let vm = FeedbackFormViewModel(
      availableRecentTaskIds: ["tsk_a", "tsk_b"],
      appVersion: "2.6.0",
      osVersion: "iOS 18.2",
      onSubmitFeedback: { draft in
        #expect(draft.recentTaskIds == ["tsk_a"])
        return FeedbackSubmitResult(feedbackId: "fbk_ok", submittedAtEpochMs: 1_760_000_000_000)
      }
    )
    vm.content = "播放体验顺滑"
    vm.toggleTaskSelection("tsk_a")
    await vm.submit()
    #expect(vm.submittedReceipt?.feedbackId == "fbk_ok")
    #expect(vm.content.isEmpty)
    #expect(vm.selectedTaskIds.isEmpty)
    #expect(vm.errorMessage == nil)
  }

  @Test @MainActor
  func complaintsViewModelSupportsCnLifecycleAndBlocksGlobalRegion() async {
    let expectedRecord = ClientComplaintRecord(
      complaintId: "cmp_007",
      category: .infringement,
      taskId: "tsk_playing_7",
      status: .received,
      resolutionSummary: nil,
      submittedAtEpochMs: 1_760_000_000_000,
      updatedAtEpochMs: 1_760_000_000_000
    )
    let cnVm = ComplaintsViewModel(
      region: .cnRegion,
      initialTab: .submit,
      initialTaskId: "tsk_playing_7",
      onSubmitComplaint: { category, taskId, _ in
        #expect(category == .infringement)
        #expect(taskId == "tsk_playing_7")
        return expectedRecord
      },
      onLoadComplaints: { [expectedRecord] }
    )
    #expect(cnVm.isSupportedInRegion)
    cnVm.selectedCategory = .infringement
    cnVm.descriptionText = "涉嫌不当引用"
    await cnVm.submit()
    #expect(cnVm.submittedComplaint?.complaintId == "cmp_007")
    #expect(cnVm.complaints.count == 1)
    #expect(cnVm.descriptionText.isEmpty)

    let globalVm = ComplaintsViewModel(region: .globalRegion)
    #expect(!globalVm.isSupportedInRegion)
    #expect(!globalVm.canSubmit)
    await globalVm.submit()
    #expect(globalVm.errorMessage != nil)
  }

  @Test @MainActor
  func helpPageAndPlaybackOptionsGateCnEntriesAndCopySupportCode() {
    #expect(HelpPage.showsComplianceComplaints(for: .cnRegion))
    #expect(!HelpPage.showsComplianceComplaints(for: .globalRegion))
    #expect(PlaybackOptionsView.showsContentComplaintAction(for: .cnRegion))
    #expect(!PlaybackOptionsView.showsContentComplaintAction(for: .globalRegion))

    var copied = ""
    #expect(HelpPage.copySupportCode(" SUP-CN-123456 ", writer: { copied = $0 }))
    #expect(copied == "SUP-CN-123456")
    #expect(!HelpPage.copySupportCode("   ", writer: { copied = $0 }))
  }
}
