import SwiftUI

/// Intro illustrations built from app pieces rather than images (prototype `ShareArt` / `VoicesArt` / `TranslateArt`).
enum IntroArt {
  static func view(for page: Int) -> some View {
    Group {
      switch page {
      case 0: ShareArt()
      case 1: VoicesArt()
      default: TranslateArt()
      }
    }
    .frame(width: 248)
    .accessibilityHidden(true)
  }
}

private struct ShareArt: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("V2EX").dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      Text("降噪耳机通透模式下听长内容，大家怎么避免漏听站名").dsText(.listRow).fontWeight(.semibold)
        .foregroundStyle(DSColor.foreground)
    }
    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .shadow(color: .black.opacity(0.06), radius: 12, y: 8)
    .overlay(alignment: .bottomTrailing) {
      Label("分享到 App", systemImage: "link").dsText(.secondary).fontWeight(.semibold)
        .foregroundStyle(DSColor.primaryForeground).padding(.horizontal, 14).padding(.vertical, 8)
        .background(DSColor.primary, in: Capsule()).shadow(radius: 6, y: 3)
        .offset(x: 12, y: 20)
    }
  }
}

private struct VoicesArt: View {
  private let rows = [("原帖作者", false), ("评论者 A", true), ("评论者 B", false)]

  var body: some View {
    VStack(spacing: 8) {
      ForEach(rows, id: \.0) { name, isSpeaking in
        HStack(spacing: 10) {
          Text(String(name.suffix(1))).dsText(.secondary).fontWeight(.semibold)
            .foregroundStyle(DSColor.foreground).frame(width: 28, height: 28)
            .background(DSColor.secondary, in: Circle())
          Text(name).dsText(.body).fontWeight(.medium)
            .foregroundStyle(isSpeaking ? DSColor.primary : DSColor.mutedForeground)
          Spacer()
          if isSpeaking { Image(systemName: "waveform").foregroundStyle(DSColor.primary) }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
        .overlay(
          RoundedRectangle(cornerRadius: DSRadius.inset)
            .strokeBorder(isSpeaking ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5))
      }
    }
  }
}

private struct TranslateArt: View {
  var body: some View {
    VStack(spacing: 8) {
      Text("Preallocate everything and pass buffers through a lock-free queue.")
        .dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
        .padding(.horizontal, 14).padding(.vertical, 10).frame(
          maxWidth: .infinity, alignment: .leading
        )
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
      Image(systemName: "character.bubble").font(.system(size: 18)).foregroundStyle(DSColor.primary)
      Text("所有内存都预先分配，通过无锁队列传递缓冲区。").dsText(.body)
        .foregroundStyle(DSColor.foreground)
        .padding(.horizontal, 14).padding(.vertical, 10).frame(
          maxWidth: .infinity, alignment: .leading
        )
        .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
        .overlay(
          RoundedRectangle(cornerRadius: DSRadius.inset)
            .strokeBorder(DSColor.primary.opacity(0.45), lineWidth: 1.5))
    }
  }
}
