import SwiftUI
import Translation

/// 本地朗读语言包: downloads Apple Translation packs so the local route can translate foreign posts
/// into the 播报语言 on the device. Local translation needs iOS 26 (see `SystemLocalTextTranslator`),
/// so older systems only get a note.
struct LanguagePacksPage: View {
  let targetLanguageCode: String
  let passthroughLanguageCodes: Set<String>
  @StateObject private var model = LanguagePacksViewModel()

  var body: some View {
    SettingsPage(title: SettingsCopy.localLanguagePacks) {
      if #available(iOS 26.0, *) {
        LanguagePackSection(model: model)
      } else {
        Text(SettingsCopy.languagePacksNeedNewerSystem).dsText(.secondary)
          .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 16)
      }
    }
    .task(id: targetLanguageCode) {
      model.configure(
        targetLanguageCode: targetLanguageCode, passthroughLanguageCodes: passthroughLanguageCodes)
      await model.refresh()
    }
  }
}

@available(iOS 26.0, *)
private struct LanguagePackSection: View {
  @ObservedObject var model: LanguagePacksViewModel
  @State private var configuration: TranslationSession.Configuration?

  var body: some View {
    GroupedSection(footer: SettingsCopy.languagePacksFooter) {
      if model.rows.isEmpty {
        ListRow(label: SettingsCopy.languagePacksEmpty, showsChevron: false)
      }
      ForEach(Array(model.rows.enumerated()), id: \.element.id) { index, row in
        if index > 0 { Divider().padding(.leading, 16) }
        LanguagePackRowView(row: row) { startDownload(row.sourceCode) }
      }
    }
    .translationTask(configuration, action: LanguagePackDownload(model: model).run)
  }

  private func startDownload(_ sourceCode: String) {
    guard model.requestDownload(sourceCode: sourceCode) else { return }
    let (source, target) = SystemLocalTextTranslator.languages(
      from: sourceCode, to: model.targetLanguageCode)
    if configuration?.source == source, configuration?.target == target {
      configuration?.invalidate()
    } else {
      configuration = TranslationSession.Configuration(source: source, target: target)
    }
  }
}

/// Runs the system download prompt off the main actor: `TranslationSession` is not `Sendable`, so
/// it must stay in the nonisolated action and never cross into the view model.
@available(iOS 26.0, *)
private struct LanguagePackDownload: Sendable {
  let model: LanguagePacksViewModel

  nonisolated func run(_ session: TranslationSession) async {
    // Cancelling the prompt throws; the refresh reports the real outcome either way.
    do { try await session.prepareTranslation() } catch {}
    await model.downloadFinished()
  }
}

private struct LanguagePackRowView: View {
  let row: LanguagePackRow
  let onDownload: () -> Void

  var body: some View {
    HStack(spacing: 12) {
      Text(row.title).dsText(.listRow).foregroundStyle(DSColor.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
      trailing
    }
    .padding(.horizontal, 16).frame(minHeight: 52)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("settings.languagePack.\(row.sourceCode)")
  }

  @ViewBuilder private var trailing: some View {
    switch row.state {
    case .checking, .downloading:
      ProgressView()
    case .installed:
      Label(SettingsCopy.languagePackInstalled, systemImage: "checkmark.circle.fill")
        .labelStyle(.titleAndIcon).dsText(.body).foregroundStyle(DSColor.mutedForeground)
    case .downloadable:
      Button(SettingsCopy.languagePackDownload, action: onDownload)
        .buttonStyle(.bordered).buttonBorderShape(.capsule)
    case .unsupported:
      Text(SettingsCopy.languagePackUnsupported).dsText(.body)
        .foregroundStyle(DSColor.mutedForeground)
    }
  }
}
