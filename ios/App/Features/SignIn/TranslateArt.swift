import SwiftUI

struct TranslateArt: View {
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
