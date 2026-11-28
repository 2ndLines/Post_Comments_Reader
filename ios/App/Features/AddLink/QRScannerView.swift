import SwiftUI

/// Barcode-only scanner (QR codes); no text recognition is requested.
struct QRScannerView: View {
  @StateObject private var model: QRScannerViewModel
  let onCode: (String) -> Void
  let onClose: () -> Void
  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
  @Environment(\.scenePhase) private var scenePhase

  init(
    model: QRScannerViewModel? = nil,
    onCode: @escaping (String) -> Void,
    onClose: @escaping () -> Void
  ) {
    _model = StateObject(wrappedValue: model ?? QRScannerViewModel())
    self.onCode = onCode
    self.onClose = onClose
  }

  var body: some View {
    ZStack {
      scannerContent
      VStack {
        topControls
        Spacer()
        if let message = model.invalidPayloadMessage {
          invalidNotice(message)
        }
      }
      .padding(16)
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.requestAccessOnOpen() }
    .onDisappear { model.resetTransientState() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active { model.refreshAuthorizationStatus() }
    }
  }

  @ViewBuilder private var scannerContent: some View {
    if model.showsPermissionGuide {
      CameraAuthorizationGuideView { model.openSettings() }
    } else if model.permissionState == .authorized && model.isScannerSupported {
      ScannerRepresentable { payload in
        guard let url = model.handleScannedPayload(payload) else { return false }
        onCode(url.absoluteString)
        return true
      }
    } else if model.permissionState == .authorized {
      Text(AddLinkCopy.scanUnavailable)
        .dsText(.body)
        .foregroundStyle(DSColor.mutedForeground)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      DSColor.background.ignoresSafeArea()
    }
  }

  private var topControls: some View {
    HStack {
      if model.isTorchAvailable {
        floatingButton(
          systemName: model.isTorchOn ? "flashlight.on.fill" : "flashlight.off.fill",
          label: AddLinkCopy.torchToggle,
          identifier: "qrScanner.torchButton",
          action: { model.toggleTorch() }
        )
      }
      Spacer()
      floatingButton(
        systemName: "xmark",
        label: AddLinkCopy.closeScanner,
        identifier: "qrScanner.closeButton",
        action: {
          model.resetTransientState()
          onClose()
        }
      )
    }
  }

  private func floatingButton(
    systemName: String,
    label: String,
    identifier: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: systemName)
        .font(.system(size: 17, weight: .medium))
        .foregroundStyle(DSColor.foreground)
        .frame(width: 44, height: 44)
        .modifier(
          ScannerFloatingSurfaceModifier(
            shape: Circle(), reduceTransparency: reduceTransparency))
    }
    .buttonStyle(DSPressStyle())
    .accessibilityLabel(label)
    .accessibilityIdentifier(identifier)
  }

  private func invalidNotice(_ message: String) -> some View {
    Text(message)
      .dsText(.secondary)
      .fontWeight(.medium)
      .foregroundStyle(DSColor.foreground)
      .padding(.horizontal, 16)
      .padding(.vertical, 10)
      .modifier(
        ScannerFloatingSurfaceModifier(
          shape: Capsule(), reduceTransparency: reduceTransparency)
      )
      .padding(.bottom, 24)
      .accessibilityIdentifier("qrScanner.invalidPayloadNotice")
  }
}

private struct ScannerFloatingSurfaceModifier<S: Shape>: ViewModifier {
  let shape: S
  let reduceTransparency: Bool

  func body(content: Content) -> some View {
    if reduceTransparency {
      content.background(DSColor.card, in: shape)
    } else {
      content.dsGlass(in: shape, isInteractive: true, fallback: DSColor.card)
    }
  }
}
