import SwiftUI

/// Immersive top bar: scrolling the feed up slides the bar away, any scroll back down brings it
/// back. The bar's layout slot stays reserved, so the list never jumps when it hides; a thin fade
/// stays under the status bar so the clock remains readable over scrolled cards.
struct ImmersiveTopBar<Bar: View>: ViewModifier {
  let bar: Bar
  @State private var isHidden = false
  @State private var barHeightPt: CGFloat = 0
  private let hideThresholdPt: CGFloat = 24

  func body(content: Content) -> some View {
    content
      .modifier(ScrollDirectionReader(isHidden: $isHidden, thresholdPt: hideThresholdPt))
      .safeAreaInset(edge: .top, spacing: 0) {
        bar
          .padding(.bottom, 12)
          .background {
            ZStack {
              Rectangle().fill(.regularMaterial)
              DSColor.background.opacity(0.6)
            }
            .mask(
              LinearGradient(
                stops: [
                  .init(color: .black, location: 0), .init(color: .black, location: 0.8),
                  .init(color: .clear, location: 1),
                ],
                startPoint: .top, endPoint: .bottom)
            )
            .ignoresSafeArea(edges: .top)
            .allowsHitTesting(false)
          }
          .onGeometryChange(for: CGFloat.self) {
            $0.size.height
          } action: {
            barHeightPt = $0
          }
          .offset(y: isHidden ? -(barHeightPt + 80) : 0)
          .opacity(isHidden ? 0 : 1)
          .animation(.snappy(duration: 0.25), value: isHidden)
      }
      .overlay(alignment: .top) {
        DSEdgeFade(height: 1).rotationEffect(.degrees(180)).ignoresSafeArea(edges: .top)
      }
  }
}

/// Tracks scroll direction (iOS 18+). Earlier systems keep the bar always visible.
struct ScrollDirectionReader: ViewModifier {
  @Binding var isHidden: Bool
  let thresholdPt: CGFloat
  /// Offset where the current scroll direction began; the bar toggles once the finger has
  /// travelled `thresholdPt` from it, so per-frame jitter never flips it.
  @State private var anchorOffsetPt: CGFloat = 0

  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      content.onScrollGeometryChange(for: CGFloat.self) {
        $0.contentOffset.y + $0.contentInsets.top
      } action: { _, newOffsetPt in
        if newOffsetPt <= thresholdPt {
          isHidden = false
          anchorOffsetPt = newOffsetPt
        } else if isHidden {
          anchorOffsetPt = max(anchorOffsetPt, newOffsetPt)
          if anchorOffsetPt - newOffsetPt > thresholdPt {
            isHidden = false
            anchorOffsetPt = newOffsetPt
          }
        } else {
          anchorOffsetPt = min(anchorOffsetPt, newOffsetPt)
          if newOffsetPt - anchorOffsetPt > thresholdPt {
            isHidden = true
            anchorOffsetPt = newOffsetPt
          }
        }
      }
    } else {
      content
    }
  }
}

extension View {
  func immersiveTopBar<Bar: View>(@ViewBuilder _ bar: () -> Bar) -> some View {
    modifier(ImmersiveTopBar(bar: bar()))
  }
}

/// Reports whether the feed's last card extends below the visible bottom edge (iOS 18+).
/// Earlier systems report `true`, keeping the fade always on.
struct BottomOverflowReader: ViewModifier {
  /// Trailing padding inside the scroll content that is not a card.
  let contentBottomPaddingPt: CGFloat
  @Binding var isOverflowing: Bool

  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      content.onScrollGeometryChange(for: Bool.self) { geometry in
        let cardsBottomPt = geometry.contentSize.height - contentBottomPaddingPt
        let visibleBottomPt =
          geometry.contentOffset.y + geometry.containerSize.height - geometry.contentInsets.bottom
        return cardsBottomPt > visibleBottomPt
      } action: { _, overflowing in
        isOverflowing = overflowing
      }
    } else {
      content
    }
  }
}
