import SwiftUI

/// Post body and comment text longer than `limitChars` shows only its first `limitChars`
/// characters until the reader taps 展开全文. Display only: playback always reads the full text.
enum TextFold {
  static let limitChars = 200

  static func isLong(_ text: String) -> Bool { text.count > limitChars }

  static func displayed(_ text: String, isExpanded: Bool) -> String {
    guard isLong(text), !isExpanded else { return text }
    return String(text.prefix(limitChars)) + "…"
  }
}

/// 展开全文 / 收起, shown under a folded block.
struct TextFoldToggle: View {
  @Binding var isExpanded: Bool

  var body: some View {
    Button {
      isExpanded.toggle()
    } label: {
      HStack(spacing: 2) {
        Text(isExpanded ? HomeCopy.collapseBody : HomeCopy.expandBody)
        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
          .font(.caption.weight(.semibold))
      }
      .dsText(.body).fontWeight(.medium).foregroundStyle(DSColor.primary)
      .padding(.horizontal, 16).frame(minHeight: DSButtonStyle.minHeightPt)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/// Folds an expanded block again once it has scrolled entirely above the player's viewport.
struct FoldWhenScrolledAbove: ViewModifier {
  @Binding var isExpanded: Bool
  @Environment(\.foldAboveViewport) private var foldAboveViewport

  func body(content: Content) -> some View {
    content.onGeometryChange(for: Bool.self) { proxy in
      proxy.frame(in: .named(PlayerScrollSpace.name)).maxY < 0
    } action: { isAbove in
      guard isAbove, isExpanded else { return }
      foldAboveViewport?.wrappedValue = true
      isExpanded = false
    }
  }
}

enum PlayerScrollSpace {
  static let name = "playerScroll"
}

extension EnvironmentValues {
  /// Set by a block about to fold above the viewport, so the scroll view can hold its place.
  @Entry var foldAboveViewport: Binding<Bool>?
}

/// When a block folds above the viewport the content shrinks above what is being read; on
/// iOS 18 and later this moves the offset back by the same amount so nothing on screen jumps.
struct HoldsPlaceOnFold: ViewModifier {
  @State private var isFoldPending = false

  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      FoldOffsetKeeper(content: content, isFoldPending: $isFoldPending)
    } else {
      content
    }
  }
}

@available(iOS 18.0, *)
private struct FoldOffsetKeeper<Content: View>: View {
  let content: Content
  @Binding var isFoldPending: Bool
  @State private var position = ScrollPosition()

  private struct Metrics: Equatable {
    var contentHeightPt: CGFloat
    var offsetYPt: CGFloat
  }

  var body: some View {
    content
      .environment(\.foldAboveViewport, $isFoldPending)
      .scrollPosition($position)
      .onScrollGeometryChange(for: Metrics.self) {
        Metrics(contentHeightPt: $0.contentSize.height, offsetYPt: $0.contentOffset.y)
      } action: { old, new in
        guard isFoldPending, new.contentHeightPt < old.contentHeightPt else { return }
        isFoldPending = false
        let shrinkPt = old.contentHeightPt - new.contentHeightPt
        position.scrollTo(y: max(0, old.offsetYPt - shrinkPt))
      }
  }
}

/// Beside the speaker name: a spinner while a tapped block waits for its audio, the speaking
/// wave while it plays, nothing otherwise.
struct SpeakingStatusMark: View {
  let isSpeaking: Bool
  let isAwaitingAudio: Bool

  var body: some View {
    if isAwaitingAudio {
      ProgressView().controlSize(.mini)
        .accessibilityLabel(NowPlayingCopy.loadingTranscript)
    } else if isSpeaking {
      DSSpeakingWave()
    }
  }
}
