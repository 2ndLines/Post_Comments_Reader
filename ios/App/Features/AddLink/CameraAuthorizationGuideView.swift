import SwiftUI

/// Shown when camera access is denied or restricted, explaining local-only QR scanning.
struct CameraAuthorizationGuideView: View {
  let onOpenSettings: () -> Void

  var body: some View {
    VStack(spacing: 16) {
      Image(systemName: "camera.viewfinder")
        .font(.system(size: 34))
        .foregroundStyle(DSColor.mutedForeground)
        .frame(width: 68, height: 68)
        .background(DSColor.secondary, in: Circle())
        .accessibilityHidden(true)
      Text(AddLinkCopy.cameraPermissionRequired)
        .dsText(.body)
        .foregroundStyle(DSColor.foreground)
        .multilineTextAlignment(.center)
      Button(AddLinkCopy.openSettings, action: onOpenSettings)
        .buttonStyle(.ds(.primary))
        .accessibilityIdentifier("qrScanner.openSettingsButton")
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(.horizontal, 28)
  }
}
