import AuthenticationServices
import SharedKit
import SwiftUI

struct WelcomeView: View {
  @ObservedObject var model: SignInViewModel
  let onBack: (() -> Void)?
  let onEmail: () -> Void
  @Environment(\.colorScheme) private var colorScheme
  @State private var activeDocument: SettingsDocument?

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        if let onBack { DSNavBar(title: "", horizontalInsetPt: 0, onBack: onBack) }
        Spacer(minLength: 0)
      }
      .frame(minHeight: DSButtonStyle.minHeightPt)
      Spacer()
      VStack(spacing: 24) {
        ZStack {
          Circle().fill(DSColor.primary.opacity(0.10)).frame(width: 128, height: 128)
          Circle().fill(DSColor.primary.opacity(0.15)).frame(width: 96, height: 96)
          Image(systemName: "headphones").font(.system(size: 28, weight: .semibold))
            .foregroundStyle(DSColor.primaryForeground).frame(width: 64, height: 64)
            .background(DSColor.primary, in: Circle())
            .shadow(color: DSColor.primary.opacity(0.3), radius: 10, y: 8)
        }
        .accessibilityHidden(true)
        VStack(spacing: 8) {
          Text("Post&Comments Reader").dsText(.marketingTitle).foregroundStyle(DSColor.foreground)
          Text("把帖子和评论变成可以收听的音频").dsText(.listRow).foregroundStyle(DSColor.mutedForeground)
        }
      }
      Spacer()
      VStack(spacing: 12) {
        SignInWithAppleButton(
          .continue, onRequest: { $0.requestedScopes = [.email] }, onCompletion: handle
        )
        .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
        .frame(height: 52).clipShape(Capsule())
        if model.error?.target == .apple, let message = model.error?.message {
          Text(message).dsText(.secondary).foregroundStyle(DSColor.destructive)
        }
        Button(action: onEmail) {
          Label("用邮箱继续", systemImage: "envelope")
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Capsule())
        }
        .buttonStyle(.ds(.secondary))
        .accessibilityIdentifier("welcome.emailButton")
        VStack(spacing: 4) {
          Text("登录后同步你的收听队列与时长额度。").dsText(.caption)
          HStack(spacing: 4) {
            Text(String(appLocalized: "继续即表示同意")).dsText(.caption)
            Button(SettingsDocument.terms.title) { activeDocument = .terms }
              .buttonStyle(.plain).dsText(.caption).foregroundStyle(DSColor.primary)
            Text(String(appLocalized: "和")).dsText(.caption)
            Button(SettingsDocument.privacy.title) { activeDocument = .privacy }
              .buttonStyle(.plain).dsText(.caption).foregroundStyle(DSColor.primary)
          }
        }
        .foregroundStyle(DSColor.mutedForeground).padding(.top, 8)
      }
    }
    .padding(.horizontal, 20)
    .padding(.bottom, 20)
    .sheet(item: $activeDocument) { document in
      SettingsDocumentSheet(document: document) { activeDocument = nil }
    }
  }

  private func handle(_ result: Result<ASAuthorization, any Error>) {
    Task { await model.finishApple(Self.outcome(of: result)) }
  }

  static func outcome(of result: Result<ASAuthorization, any Error>) -> AppleSignInOutcome {
    switch result {
    case .failure(let error):
      return (error as? ASAuthorizationError)?.code == .canceled ? .cancelled : .failed
    case .success(let authorization):
      guard let apple = authorization.credential as? ASAuthorizationAppleIDCredential,
        let token = apple.identityToken, let authCode = apple.authorizationCode
      else { return .failed }
      return .granted(AppleSignInCredential(identityToken: token, authorizationCode: authCode))
    }
  }
}
