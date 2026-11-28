import SharedKit
import SwiftUI

enum OnboardingState {
  static let storageKey = "pcr.onboarding.completed.v1"

  static var hasCompleted: Bool {
    get { UserDefaults.standard.bool(forKey: storageKey) }
    set { UserDefaults.standard.set(newValue, forKey: storageKey) }
  }

  static func initialStep(hasCompleted: Bool = Self.hasCompleted) -> AuthFlowView.Step {
    hasCompleted ? .welcome : .intro(0)
  }
}

/// First run: three intro pages, then welcome, then email. Returning signed-out users start on welcome.
struct AuthFlowView: View {
  enum Step: Equatable {
    case intro(Int)
    case welcome
    case email
  }

  @ObservedObject var model: SignInViewModel
  @State private var step: Step
  @State private var completedOnboarding: Bool

  init(model: SignInViewModel) {
    self.model = model
    let done = OnboardingState.hasCompleted
    _completedOnboarding = State(initialValue: done)
    _step = State(initialValue: OnboardingState.initialStep(hasCompleted: done))
  }

  var body: some View {
    ZStack {
      DSColor.background.ignoresSafeArea()
      switch step {
      case .intro(let page):
        IntroView(
          page: page,
          onNext: {
            if page + 1 < IntroPage.all.count {
              step = .intro(page + 1)
            } else {
              markOnboardingComplete()
            }
          },
          onPrev: { if page > 0 { step = .intro(page - 1) } },
          onSkip: { markOnboardingComplete() })
      case .welcome:
        WelcomeView(
          model: model,
          onBack: completedOnboarding ? nil : { step = .intro(IntroPage.all.count - 1) },
          onEmail: { step = .email })
      case .email:
        EmailSignInView(model: model, onBack: { step = .welcome })
      }
    }
    .regionMismatchAlert(
      isPresented: $model.isRegionMismatchAlertPresented,
      onRegisterNow: {
        model.handleRegionMismatchRegisterNow()
        step = .welcome
      },
      onConfirm: {
        model.handleRegionMismatchConfirm()
        step = .welcome
      })
  }

  private func markOnboardingComplete() {
    OnboardingState.hasCompleted = true
    completedOnboarding = true
    step = .welcome
  }
}
