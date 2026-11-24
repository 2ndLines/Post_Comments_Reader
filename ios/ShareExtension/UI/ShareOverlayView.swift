import SwiftUI

/// Light overlay shown over the system share sheet; system colours only, no web content.
struct ShareOverlayView: View {
  let state: ShareOverlayState
  let onOpenApp: () -> Void

  var body: some View {
    VStack(spacing: 16) {
      if state == .checking { ProgressView() }
      Text(state.message).font(.headline).multilineTextAlignment(.center)
      if state != .checking {
        Button(state.openButtonTitle, action: onOpenApp)
          .buttonStyle(.borderedProminent)
          .controlSize(.large)
      }
    }
    .padding(24)
    .frame(maxWidth: .infinity)
    .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 24))
    .padding(16)
  }
}
