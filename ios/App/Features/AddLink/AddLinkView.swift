import SharedKit
import SwiftUI

struct AddLinkView: View {
  @ObservedObject var model: AddLinkViewModel
  let onClose: () -> Void
  @State private var isScanning = false

  var body: some View {
    VStack(spacing: 16) {
      DSSheetHeader(title: AddLinkCopy.title, onClose: onClose)
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 8) {
          TextField(AddLinkCopy.placeholder, text: $model.input)
            .dsText(.input).keyboardType(.URL).textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(.horizontal, 16).frame(minHeight: 52)
            .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
          Button(AddLinkCopy.pasteButton) { model.pasteFromClipboard() }.buttonStyle(
            .ds(.secondary))
        }
        status
        HStack(spacing: 12) {
          Button(AddLinkCopy.scanButton) { isScanning = true }.buttonStyle(.ds(.secondary))
          Button(AddLinkCopy.submit) { Task { await model.submit() } }
            .buttonStyle(.ds(.primary)).disabled(model.input.isEmpty)
        }
      }
      .padding(.horizontal, 20)
      Spacer()
    }
    .background(DSColor.background.ignoresSafeArea())
    .fullScreenCover(isPresented: $isScanning) {
      QRScannerView(
        onCode: { text in
          isScanning = false
          model.input = text
          Task { await model.submit(origin: .scan) }
        },
        onClose: { isScanning = false })
    }
  }

  @ViewBuilder private var status: some View {
    switch model.phase {
    case .idle: EmptyView()
    case .invalid(let text), .failed(let text):
      Text(text).dsText(.secondary).foregroundStyle(DSColor.destructive)
    case .awaitingUser(let text):
      Text(text).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
    case .capturing:
      ProgressView(AddLinkCopy.working)
    case .ready(let entry, _):
      VStack(alignment: .leading, spacing: 8) {
        Text(entry.title ?? "").dsText(.cardTitle).foregroundStyle(DSColor.foreground)
        Text(entry.sourceDomain).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
        Button(AddLinkCopy.confirmAdd) { Task { await model.confirmAdd() } }
          .buttonStyle(.ds(.primary))
      }
      .padding(16).frame(maxWidth: .infinity, alignment: .leading)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    }
  }
}
