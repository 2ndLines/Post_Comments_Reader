import SwiftUI
import VisionKit

/// Barcode-only scanner (QR codes); no text recognition is requested.
struct QRScannerView: View {
  let onCode: (String) -> Void
  let onClose: () -> Void

  var body: some View {
    ZStack(alignment: .topTrailing) {
      if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
        ScannerRepresentable(onCode: onCode)
      } else {
        Text(AddLinkCopy.scanUnavailable).dsText(.body).foregroundStyle(DSColor.mutedForeground)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      Button(action: onClose) { Image(systemName: "xmark").frame(width: 44, height: 44) }
        .buttonStyle(.plain).background(DSColor.card, in: Circle()).padding(16)
        .accessibilityLabel("关闭")
    }
    .background(DSColor.background.ignoresSafeArea())
  }
}
