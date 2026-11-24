import SwiftUI

/// Light sheet shown over the system share sheet; system colours only, no web content.
struct ShareOverlayView: View {
  let state: ShareOverlayState
  let onOpenApp: () -> Void
  var onDismiss: () -> Void = {}

  var body: some View {
    VStack(spacing: 16) {
      VStack(spacing: 10) {
        if state == .checking {
          ProgressView().frame(width: 40, height: 40)
        } else {
          Image(systemName: state.symbol).font(.system(size: 18, weight: .semibold))
            .foregroundStyle(tint).frame(width: 40, height: 40)
            .background(tint.opacity(0.14), in: Circle())
        }
        Text(state.title).font(.headline)
        Text(state.message).font(.subheadline).foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
      }
      .padding(.top, 8)
      if state != .checking {
        VStack(spacing: 8) {
          Button(action: onOpenApp) {
            Text(state.openButtonTitle).fontWeight(.semibold).frame(
              maxWidth: .infinity, minHeight: 44)
          }
          .buttonStyle(.borderedProminent).clipShape(Capsule())
          Button(action: onDismiss) {
            Text(state.dismissButtonTitle).frame(maxWidth: .infinity, minHeight: 44)
          }
          .buttonStyle(.plain).foregroundStyle(.secondary)
        }
      }
    }
    .padding(.horizontal, 20).padding(.bottom, 30).padding(.top, 8)
    .frame(maxWidth: .infinity)
    .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 34))
    .padding(.horizontal, 8)
  }

  private var tint: Color {
    switch state {
    case .received: return .green
    case .needsAppAuthorization: return .indigo
    case .needsSignIn: return .red
    case .checking: return .secondary
    }
  }
}
