import ConvergedAPI
import Foundation
import OpenAPIRuntime

@testable import PostCommentsReader

/// Typed replies for `StubConvergedAPI`, mirroring what the generated client and
/// `HTTPErrorMiddleware` surface: 200 decodes the success body; a declared error status with an
/// `ApiError` body becomes that `Output` case; anything else throws `ConvergedHTTPError`.
extension StubConvergedAPI {
  fileprivate static func declaredError(_ status: Int, _ data: Data, in declared: [Int])
    -> Components.Schemas.ApiError?
  {
    guard declared.contains(status) else { return nil }
    return try? JSONDecoder().decode(Components.Schemas.ApiError.self, from: data)
  }

  /// Answers `account_data_export_create` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountDataExportCreate.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.DataExportRecord.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 409]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 409: return .conflict(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_data_export_download` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountDataExportDownload.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 { return .ok(.init(body: .binary(HTTPBody(data)))) }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 404, 409]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 404: return .notFound(.init(body: .json(error)))
      case 409: return .conflict(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_data_export_latest` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountDataExportLatest.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.DataExportRecord.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 404]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 404: return .notFound(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_erasure` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountErasure.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.AccountErasureResponse.self, from: data)))
        )
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_feedback_submit` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountFeedbackSubmit.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(
                Components.Schemas.ClientFeedbackSubmitResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_me` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountMe.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.AccountMeResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_post_canonical` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountPostCanonical.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientCanonicalPost.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 404]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 404: return .notFound(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_posts` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountPosts.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.FeedPostsListResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_preferences` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountPreferences.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(
                Components.Schemas.UpdateAccountPreferencesResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `account_subscription_sync` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AccountSubscriptionSync.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(
                Components.Schemas.ClientSubscriptionSyncResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 409]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 409: return .conflict(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `auth_apple` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AuthApple.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientAuthOutcome.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `auth_email_code_send` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AuthEmailCodeSend.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.SendEmailCodeResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 429]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 429: return .tooManyRequests(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `auth_email_code_verify` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AuthEmailCodeVerify.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientAuthOutcome.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 429]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 429: return .tooManyRequests(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `auth_logout` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AuthLogout.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientLogoutResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `auth_refresh` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.AuthRefresh.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientAuthOutcome.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `client_diagnostics_batch` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.ClientDiagnosticsBatch.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(
                Components.Schemas.ClientDiagnosticsBatchResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `compliance_complaint_submit` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.ComplianceComplaintSubmit.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientComplaintItem.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `compliance_complaints_list` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.ComplianceComplaintsList.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(
                Components.Schemas.ClientComplaintsListResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `feed_post_canonical` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.FeedPostCanonical.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.ClientCanonicalPost.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403, 404]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      case 404: return .notFound(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }

  /// Answers `feed_recommended` with `status` and `json`, as the real client would surface it.
  func reply(_ op: Operations.FeedRecommended.Type, status: Int = 200, json: String) {
    on(op) { _ in
      let data = Data(json.utf8)
      if status == 200 {
        return .ok(
          .init(
            body: .json(
              try JSONDecoder().decode(Components.Schemas.FeedPostsListResponse.self, from: data))))
      }
      guard let error = Self.declaredError(status, data, in: [400, 401, 403]) else {
        throw ConvergedHTTPError(statusCode: status, body: data)
      }
      switch status {
      case 400: return .badRequest(.init(body: .json(error)))
      case 401: return .unauthorized(.init(body: .json(error)))
      case 403: return .forbidden(.init(body: .json(error)))
      default: throw ConvergedHTTPError(statusCode: status, body: data)
      }
    }
  }
}
