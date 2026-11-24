import SharedKit
import SwiftUI

struct NowPlayingView: View {
  @ObservedObject var model: NowPlayingViewModel
  let postTitle: String
  let onClose: () -> Void
  private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

  var body: some View {
    VStack(spacing: 20) {
      DSSheetHeader(title: NowPlayingCopy.title, onClose: onClose)
      VStack(spacing: 8) {
        Text(postTitle).dsText(.emphasis).foregroundStyle(DSColor.foreground)
          .multilineTextAlignment(.center)
        Text(model.display.statusText).dsText(.body).foregroundStyle(DSColor.mutedForeground)
      }
      .padding(.horizontal, 20)
      if let message = model.display.banner.message {
        Text(message).dsText(.secondary)
          .foregroundStyle(
            model.display.banner == .integrityHalted ? DSColor.destructive : DSColor.primary
          )
          .padding(12).frame(maxWidth: .infinity)
          .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
          .padding(.horizontal, 20)
      }
      PlaybackControlsView(model: model)
      PlaybackOptionsView(model: model)
      Spacer()
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .onReceive(ticker) { _ in Task { await model.refresh() } }
  }
}

struct PlaybackControlsView: View {
  @ObservedObject var model: NowPlayingViewModel

  var body: some View {
    HStack(spacing: 24) {
      control("backward.end.fill", NowPlayingCopy.previous) { await model.previousOrRewind() }
      control(
        model.display.isPlaying ? "pause.fill" : "play.fill",
        model.display.isPlaying ? NowPlayingCopy.pause : NowPlayingCopy.play
      ) { await model.togglePlayPause() }
      control("forward.end.fill", NowPlayingCopy.next) { await model.nextChapter() }
      control("bookmark", NowPlayingCopy.bookmark) { await model.addBookmark() }
    }
    .disabled(!model.display.controlsEnabled)
  }

  private func control(_ symbol: String, _ label: String, _ action: @escaping () async -> Void)
    -> some View
  {
    Button {
      Task { await action() }
    } label: {
      Image(systemName: symbol).font(.title2).frame(width: 56, height: 56)
    }
    .buttonStyle(.plain)
    .foregroundStyle(DSColor.foreground)
    .background(DSColor.card, in: Circle())
    .accessibilityLabel(label)
  }
}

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
