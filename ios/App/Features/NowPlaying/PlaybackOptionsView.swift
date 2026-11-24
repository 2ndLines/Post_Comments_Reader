import SharedKit
import SwiftUI

struct PlaybackOptionsView: View {
  @ObservedObject var model: NowPlayingViewModel

  var body: some View {
    VStack(spacing: 12) {
      Picker(NowPlayingCopy.rate, selection: rateBinding) {
        ForEach(NowPlayingViewModel.rateChoices, id: \.self) {
          Text("\($0, specifier: "%.2g")×").tag($0)
        }
      }
      .pickerStyle(.segmented)
      Toggle(NowPlayingCopy.privateListening, isOn: privacyBinding).dsText(.listRow)
      Toggle(DirectorCopy.opMustRead, isOn: boolBinding(\.isOpMustRead)).dsText(.listRow)
      Toggle(DirectorCopy.pitfallBoost, isOn: boolBinding(\.isPitfallBoostEnabled)).dsText(.listRow)
      Toggle(DirectorCopy.filterLowInfo, isOn: boolBinding(\.shouldFilterLowInfo)).dsText(.listRow)
    }
    .padding(16)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .padding(.horizontal, 20)
  }

  private var rateBinding: Binding<Double> {
    Binding(get: { model.rate }, set: { value in Task { await model.setRate(value) } })
  }

  private var privacyBinding: Binding<Bool> {
    Binding(
      get: { model.isLockScreenPrivate },
      set: { value in Task { await model.setLockScreenPrivacy(value) } })
  }

  private func boolBinding(_ keyPath: KeyPath<DirectorPreferences, Bool>) -> Binding<Bool> {
    Binding(
      get: { model.preferences[keyPath: keyPath] },
      set: { value in
        Task { await model.update(preferences: model.preferences.setting(keyPath, to: value)) }
      })
  }
}

enum DirectorCopy {
  static let opMustRead = "原帖必读"
  static let pitfallBoost = "强调避坑内容"
  static let filterLowInfo = "过滤低信息评论"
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
