import SwiftUI

/// Shared empty, loading and error layout: optional icon in a round chip, one line of copy, optional action.
struct DSEmptyState: View {
  var systemImage: String?
  let title: String
  var isLoading = false
  var actionTitle: String?
  var action: (() -> Void)?

  var body: some View {
    VStack(spacing: 12) {
      if isLoading {
        ProgressView()
      } else if let systemImage {
        Image(systemName: systemImage).font(.system(size: 22))
          .foregroundStyle(DSColor.mutedForeground).frame(width: 56, height: 56)
          .background(DSColor.secondary, in: Circle()).accessibilityHidden(true)
      }
      Text(title).dsText(.listRow).fontWeight(.regular).foregroundStyle(DSColor.mutedForeground)
        .multilineTextAlignment(.center)
      if let actionTitle, let action {
        Button(actionTitle, action: action).buttonStyle(.ds(.secondary))
      }
    }
    .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 56)
  }
}
