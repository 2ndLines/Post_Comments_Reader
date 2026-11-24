import SharedKit
import SwiftUI

struct AboutPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.about.title) {
      GroupedSection { ListRow(label: SettingsCopy.version, value: "2.6.0 (1)") }
      GroupedSection {
        let documents: [SettingsDocument] = [.terms, .privacy, .legal]
        ForEach(documents, id: \.self) { document in
          if document != documents.first { Divider().padding(.leading, 16) }
          ListRow(label: document.title) { model.onOpenDocument(document) }
        }
      }
    }
  }
}
