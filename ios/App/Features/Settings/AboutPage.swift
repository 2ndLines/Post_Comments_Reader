import SharedKit
import SwiftUI

struct AboutPage: View {
  @ObservedObject var model: SettingsViewModel

  private var activeRegion: RegionCode {
    model.summary?.homeRegion ?? RegionBundleProfile.resolveHomeRegion()
  }

  private var visibleDocuments: [SettingsDocument] {
    if RegionBundleProfile.shouldShowAlgorithmFiling(for: activeRegion) {
      return [.terms, .privacy, .legal, .algorithmFiling]
    }
    return [.terms, .privacy, .legal]
  }

  var body: some View {
    SettingsPage(title: SettingsSection.about.title) {
      GroupedSection { ListRow(label: SettingsCopy.version, value: "2.6.0 (1)") }
      GroupedSection {
        let documents = visibleDocuments
        ForEach(documents, id: \.self) { document in
          if document != documents.first { Divider().padding(.leading, 16) }
          ListRow(label: document.title) { model.openDocument(document) }
        }
      }
    }
  }
}
