import SwiftUI

private let lineHeightPt: CGFloat = 27
private let collapsedLineCount = 5

private struct FullTextHeightKey: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

private func activeRing(_ isActive: Bool) -> some View {
  RoundedRectangle(cornerRadius: DSRadius.card)
    .strokeBorder(isActive ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5)
}

/// The post body: avatar and author, the text collapsed to five lines with a fade, 展开全文 and 查看原帖.
/// The whole block is one button: tapping it plays from the start of the post.
struct PostBodyBlockView: View {
  let author: String
  let text: String
  let isActive: Bool
  let isSpeaking: Bool
  let onSelect: () -> Void
  let onOpenOriginal: () -> Void
  @State private var isExpanded = false
  @State private var fullHeight: CGFloat = 0

  private var isLong: Bool { fullHeight > lineHeightPt * CGFloat(collapsedLineCount) + 1 }
  private var isClamped: Bool { isLong && !isExpanded }

  var body: some View {
    ZStack(alignment: .topTrailing) {
      VStack(alignment: .leading, spacing: 0) {
        Button(action: onSelect) { content }.buttonStyle(.plain)
        if isLong {
          Button {
            isExpanded.toggle()
          } label: {
            HStack(spacing: 2) {
              Text(isExpanded ? HomeCopy.collapseBody : HomeCopy.expandBody)
              Image(systemName: isExpanded ? "chevron.up" : "chevron.down").font(
                .caption.weight(.semibold))
            }
            .dsText(.body).fontWeight(.medium).foregroundStyle(DSColor.primary)
            .padding(.horizontal, 16).frame(minHeight: DSButtonStyle.minHeightPt)
          }
          .buttonStyle(.plain)
        }
      }
      Button(action: onOpenOriginal) {
        Text(NowPlayingCopy.viewOriginalPost).dsText(.secondary).fontWeight(.medium)
          .foregroundStyle(DSColor.primary).padding(.horizontal, 12).frame(height: 32)
          .background(DSColor.primary.opacity(0.1), in: Capsule())
      }
      .buttonStyle(.plain).padding(.top, 12).padding(.trailing, 12)
    }
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(activeRing(isActive))
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        Text(String(author.prefix(1)).uppercased()).dsText(.secondary).fontWeight(.semibold)
          .foregroundStyle(DSColor.foreground).frame(width: 32, height: 32)
          .background(DSColor.secondary, in: Circle())
        Text(author).dsText(.listRow).fontWeight(.semibold)
          .foregroundStyle(isActive ? DSColor.primary : DSColor.foreground).lineLimit(1)
        if isSpeaking { Image(systemName: "waveform").foregroundStyle(DSColor.primary) }
      }
      .padding(.trailing, 88)
      Text(text).dsText(.cardTitle).fontWeight(.regular).lineSpacing(5)
        .foregroundStyle(DSColor.foreground)
        .lineLimit(isExpanded ? nil : collapsedLineCount)
        .multilineTextAlignment(.leading)
        .mask(
          LinearGradient(
            colors: [.black, .black, isClamped ? .clear : .black], startPoint: .top,
            endPoint: .bottom)
        )
        .background(measure)
    }
    .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, isLong ? 4 : 16)
    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
  }

  /// Measures the text at full height to decide whether it needs the collapse control.
  private var measure: some View {
    Text(text).dsText(.cardTitle).fontWeight(.regular).lineSpacing(5)
      .fixedSize(horizontal: false, vertical: true).hidden()
      .background(
        GeometryReader { geo in
          Color.clear.preference(key: FullTextHeightKey.self, value: geo.size.height)
        }
      )
      .onPreferenceChange(FullTextHeightKey.self) { fullHeight = $0 }
  }
}

/// One host or comment line. The whole card is a button: tapping it plays from this line.
struct TranscriptLineView: View {
  let line: TranscriptLine
  let isActive: Bool
  let isSpeaking: Bool
  let onSelect: () -> Void

  var body: some View {
    Button(action: onSelect) {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 6) {
          Text(line.speaker).dsText(.secondary).fontWeight(.medium)
            .foregroundStyle(isActive ? DSColor.primary : DSColor.mutedForeground)
          if isSpeaking {
            Image(systemName: "waveform").font(.caption).foregroundStyle(DSColor.primary)
          }
        }
        if line.isImageOnly {
          Label(NowPlayingCopy.imageOnlyComment, systemImage: "photo").dsText(.input)
            .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
        } else {
          Text(line.text).dsText(.cardTitle).fontWeight(.regular).lineSpacing(5)
            .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
            .multilineTextAlignment(.leading)
        }
      }
      .padding(.horizontal, 16).padding(.vertical, 12).frame(
        maxWidth: .infinity, alignment: .leading
      )
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      .overlay(activeRing(isActive))
      .contentShape(RoundedRectangle(cornerRadius: DSRadius.card))
    }
    .buttonStyle(.plain)
    .padding(.leading, line.isIndented ? 20 : 0)
  }
}
