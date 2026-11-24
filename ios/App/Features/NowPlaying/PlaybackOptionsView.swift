import SharedKit
import SwiftUI

/// 播放选项 sheet: 朗读方式, 播放倍速 and a row into 编导偏好.
struct PlaybackOptionsView: View {
  @ObservedObject var model: NowPlayingViewModel
  let onClose: () -> Void
  @State private var isDirectorOpen = false

  private var availableModes: [ReadingMode] {
    model.isOriginalAudioDisabled ? [.auto, .translated] : ReadingMode.allCases
  }

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: NowPlayingCopy.optionsLabel, onClose: onClose)
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          GroupedSection(title: DirectorCopy.readingModeTitle) {
            VStack(alignment: .leading, spacing: 8) {
              PillPicker(
                options: availableModes, selection: readingModeBinding, title: \.title
              )
              if model.isOriginalAudioDisabled {
                Text(DirectorCopy.tier3OriginalDisabledNote).dsText(.caption)
                  .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
              }
            }
            .padding(8)
          }
          GroupedSection(title: NowPlayingCopy.rate) {
            PillPicker(
              options: NowPlayingViewModel.rateChoices, selection: rateBinding,
              title: { DirectorCopy.rateLabel($0) }
            )
            .padding(8)
          }
          GroupedSection {
            ListRow(
              label: DirectorCopy.directorTitle,
              value: DirectorCopy.title(for: model.preferences.mode)
            ) { isDirectorOpen = true }
          }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 28)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.medium, .large]).presentationDragIndicator(.hidden)
    .sheet(isPresented: $isDirectorOpen) {
      DirectorPreferencesView(
        model: model,
        onClose: { isDirectorOpen = false },
        onApplied: {
          isDirectorOpen = false
          onClose()
        }
      )
    }
  }

  private var readingModeBinding: Binding<ReadingMode> {
    Binding(
      get: { model.readingMode },
      set: { value in Task { await model.setReadingMode(value) } }
    )
  }

  private var rateBinding: Binding<Double> {
    Binding(get: { model.rate }, set: { value in Task { await model.setRate(value) } })
  }
}

extension DirectorPreferences {
  /// Returns a copy with one switch changed; mode and density keep their values.
  func setting(_ keyPath: KeyPath<DirectorPreferences, Bool>, to value: Bool) -> DirectorPreferences
  {
    DirectorPreferences(
      mode: mode, densityTier: densityTier,
      isOpMustRead: keyPath == \.isOpMustRead ? value : isOpMustRead,
      isPitfallBoostEnabled: keyPath == \.isPitfallBoostEnabled ? value : isPitfallBoostEnabled,
      shouldFilterLowInfo: keyPath == \.shouldFilterLowInfo ? value : shouldFilterLowInfo)
  }
}
