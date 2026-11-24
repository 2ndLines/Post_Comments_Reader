import SwiftUI

struct SettingsDocumentSheet: View {
  let document: SettingsDocument
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: document.title, onClose: onClose)
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          ForEach(Array(document.sections.enumerated()), id: \.offset) { _, section in
            VStack(alignment: .leading, spacing: 6) {
              Text(section.heading).dsText(.cardTitle).foregroundStyle(DSColor.foreground)
              Text(section.body).dsText(.body).foregroundStyle(DSColor.mutedForeground)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
          }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 32)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.medium, .large])
  }
}
