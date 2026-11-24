import SwiftUI

struct ShareArt: View {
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
