import SharedKit
import SwiftUI

/// 添加帖子 sheet: link field on top, scan button at the bottom; becomes 确认添加 once a link checks out.
struct AddLinkView: View {
  @ObservedObject var model: AddLinkViewModel
  let onClose: () -> Void
  @State private var isScanning = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var isConfirming: Bool {
    if case .ready = model.phase { return true }
    return false
  }

  var body: some View {
    VStack(spacing: 0) {
      if case .ready(let entry, _) = model.phase {
        DSSheetHeader(title: AddLinkCopy.confirmTitle, onClose: handleClose)
        confirmBody(entry)
      } else {
        DSSheetHeader(title: AddLinkCopy.title, onClose: handleClose)
        inputBody
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .onDisappear { model.reset() }
    // Fixed heights fit the default text size only; accessibility sizes get the full sheet.
    .presentationDetents(
      dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(isConfirming ? 436 : 313)]
    )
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

  // MARK: Input

  private var inputBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .center, spacing: 8) {
          ZStack(alignment: .topLeading) {
            if model.input.isEmpty {
              Text(AddLinkCopy.placeholder).dsText(.input).foregroundStyle(DSColor.mutedForeground)
                .padding(.top, 8).padding(.leading, 5)
            }
            TextEditor(text: $model.input)
              .dsText(.input).scrollContentBackground(.hidden)
              .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
              .frame(height: 88)
              .accessibilityLabel("帖子链接")
              .accessibilityIdentifier("addLink.urlInput")
          }
          fieldAction
        }
        .padding(.vertical, 8).padding(.leading, 11).padding(.trailing, 8)
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
        .overlay(
          RoundedRectangle(cornerRadius: DSRadius.inset)
            .strokeBorder(model.failureMessage == nil ? .clear : DSColor.destructive, lineWidth: 1)
        )
        if let message = model.failureMessage {
          Text(message).dsText(.secondary).foregroundStyle(DSColor.destructive).padding(
            .horizontal, 4)
        } else if let notice = model.statusNotice {
          Text(notice).dsText(.secondary).foregroundStyle(DSColor.mutedForeground).padding(
            .horizontal, 4)
        }
      }
      Spacer(minLength: 48)
      Button {
        isScanning = true
      } label: {
        Label(AddLinkCopy.scanQR, systemImage: "qrcode.viewfinder").frame(
          maxWidth: .infinity, minHeight: 50)
      }
      .buttonStyle(.ds(.outline))
    }
    .padding(.horizontal, 24).padding(.top, 36).padding(.bottom, 8)
    .frame(maxHeight: .infinity)
  }

  /// Trailing control: spinner while checking, 添加 with text, 粘贴 when empty.
  @ViewBuilder private var fieldAction: some View {
    if model.isChecking {
      ProgressView().frame(width: 56, height: 36).accessibilityLabel(AddLinkCopy.checking)
    } else if !model.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      Button(AddLinkCopy.add) { Task { await model.submit() } }
        .buttonStyle(.ds(.primary))
        .accessibilityIdentifier("addLink.submitButton")
    } else {
      Button(AddLinkCopy.pasteButton) { model.pasteFromClipboard() }
        .buttonStyle(.ds(.secondary))
        .accessibilityIdentifier("addLink.pasteButton")
    }
  }

  // MARK: Confirm

  private func confirmBody(_ entry: PostCaptureEntry) -> some View {
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 6) {
        Text(PlatformName.display(for: entry.sourceDomain)).dsText(.secondary).fontWeight(.medium)
          .foregroundStyle(DSColor.mutedForeground)
        Text(entry.title ?? "").dsText(.emphasis).foregroundStyle(DSColor.foreground).lineLimit(3)
        Text(entry.sourceDomain).dsText(.caption).monospaced().lineLimit(1)
          .foregroundStyle(DSColor.mutedForeground).padding(.top, 6)
      }
      .padding(20).frame(maxWidth: .infinity, alignment: .leading)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      Spacer(minLength: 24)
      VStack(spacing: 10) {
        Button(AddLinkCopy.playNow) {
          Task {
            if await model.confirmAdd(action: .playNow) { onClose() }
          }
        }
        .buttonStyle(DSTextActionStyle(isPrimary: true))
        .accessibilityIdentifier("addLink.confirmPlayNow")
        HStack(spacing: 10) {
          Button(AddLinkCopy.playNext) {
            Task {
              if await model.confirmAdd(action: .playNext) { onClose() }
            }
          }
          .buttonStyle(DSTextActionStyle(isPrimary: false))
          .accessibilityIdentifier("addLink.confirmPlayNext")
          Button(AddLinkCopy.addToPlaylist) {
            Task {
              if await model.confirmAdd(action: .appendToPlaylist) { onClose() }
            }
          }
          .buttonStyle(DSTextActionStyle(isPrimary: false))
          .accessibilityIdentifier("addLink.confirmAddToPlaylist")
        }
      }
    }
    .padding(.horizontal, 16).padding(.top, 24).padding(.bottom, 6)
    .frame(maxHeight: .infinity)
  }

  private func handleClose() {
    model.reset()
    onClose()
  }
}
