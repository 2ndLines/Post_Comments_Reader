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

private struct ScannerRepresentable: UIViewControllerRepresentable {
  let onCode: (String) -> Void

  func makeUIViewController(context: Context) -> DataScannerViewController {
    let scanner = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
    scanner.delegate = context.coordinator
    try? scanner.startScanning()
    return scanner
  }

  func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
  func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

  final class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let onCode: (String) -> Void
    init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

    func dataScanner(
      _ scanner: DataScannerViewController, didAdd items: [RecognizedItem],
      allItems: [RecognizedItem]
    ) {
      for case .barcode(let code) in items {
        if let payload = code.payloadStringValue {
          onCode(payload)
          return
        }
      }
    }
  }
}
