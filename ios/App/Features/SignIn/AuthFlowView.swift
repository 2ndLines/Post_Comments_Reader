import SharedKit
import SwiftUI

/// First run: three intro pages, then the welcome page, then the email step. Back from the welcome page returns to the last intro page.
struct AuthFlowView: View {
  enum Step: Equatable {
    case intro(Int)
    case welcome
    case email
  }

  @ObservedObject var model: SignInViewModel
  @State private var step: Step = .intro(0)

  var body: some View {
    ZStack {
      DSColor.background.ignoresSafeArea()
      switch step {
      case .intro(let page):
        IntroView(
          page: page,
          onNext: { step = page + 1 < IntroPage.all.count ? .intro(page + 1) : .welcome },
          onPrev: { if page > 0 { step = .intro(page - 1) } },
          onSkip: { step = .welcome })
      case .welcome:
        WelcomeView(
          model: model, onBack: { step = .intro(IntroPage.all.count - 1) },
          onEmail: { step = .email })
      case .email:
        EmailSignInView(model: model, onBack: { step = .welcome })
      }
    }
  }
}
