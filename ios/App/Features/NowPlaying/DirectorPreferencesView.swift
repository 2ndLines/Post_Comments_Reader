import SharedKit
import SwiftUI

/// 编导偏好 sheet: 内容详略, 播报风格 and 选取偏好, applied with 应用并重新生成.
struct DirectorPreferencesView: View {
  @ObservedObject var model: NowPlayingViewModel
  let onClose: () -> Void
  var onApplied: (() -> Void)?
  @State private var draft = DirectorPreferences()

  private static let modes: [DirectorMode] = [
    .soloRadio, .roundtable, .fireside, .rapidFire, .crowdsourcedList,
  ]

  private var availableTiers: [DensityTier] {
    model.isProUser ? [.brief, .standard, .deep] : [.brief, .standard]
  }

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: DirectorCopy.directorTitle, onClose: onClose)
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          GroupedSection(title: DirectorCopy.densityTitle) {
            VStack(alignment: .leading, spacing: 8) {
              PillPicker(
                options: availableTiers, selection: densityBinding,
                title: { DirectorCopy.title(for: $0) }
              )
              if !model.isProUser {
                Text(DirectorCopy.deepProOnlyNote).dsText(.caption)
                  .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
              }
            }
            .padding(8)
          }
          GroupedSection(title: DirectorCopy.styleTitle) {
            ForEach(Array(Self.modes.enumerated()), id: \.element) { index, mode in
              if index > 0 { Divider().padding(.leading, 16) }
              modeRow(mode)
            }
          }
          GroupedSection(title: DirectorCopy.selectionTitle) {
            ToggleRow(label: DirectorCopy.opMustRead, isOn: boolBinding(\.isOpMustRead))
            Divider().padding(.leading, 16)
            ToggleRow(label: DirectorCopy.pitfallBoost, isOn: boolBinding(\.isPitfallBoostEnabled))
            Divider().padding(.leading, 16)
            ToggleRow(label: DirectorCopy.filterLowInfo, isOn: boolBinding(\.shouldFilterLowInfo))
          }
        }
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 16)
      }
      VStack(spacing: 8) {
        Button {
          Task { await apply() }
        } label: {
          Text(DirectorCopy.apply).frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
        Text(DirectorCopy.applyNote).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      }
      .padding(.horizontal, 16).padding(.bottom, 12)
    }
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.large]).presentationDragIndicator(.hidden)
    .onAppear { draft = model.preferences }
  }

  private func modeRow(_ mode: DirectorMode) -> some View {
    Button {
      draft = DirectorPreferences(
        mode: mode, densityTier: draft.densityTier, isOpMustRead: draft.isOpMustRead,
        isPitfallBoostEnabled: draft.isPitfallBoostEnabled,
        shouldFilterLowInfo: draft.shouldFilterLowInfo)
    } label: {
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(DirectorCopy.title(for: mode)).dsText(.listRow).fontWeight(.medium)
            .foregroundStyle(DSColor.foreground)
          Text(DirectorCopy.summary(for: mode)).dsText(.caption)
            .foregroundStyle(DSColor.mutedForeground)
        }
        Spacer(minLength: 0)
        if draft.mode == mode {
          Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold))
            .foregroundStyle(DSColor.primary)
        }
      }
      .padding(.horizontal, 16).frame(minHeight: 54).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  private var densityBinding: Binding<DensityTier> {
    Binding(
      get: { draft.densityTier },
      set: { tier in
        draft = DirectorPreferences(
          mode: draft.mode, densityTier: tier, isOpMustRead: draft.isOpMustRead,
          isPitfallBoostEnabled: draft.isPitfallBoostEnabled,
          shouldFilterLowInfo: draft.shouldFilterLowInfo)
      })
  }

  private func boolBinding(_ keyPath: KeyPath<DirectorPreferences, Bool>) -> Binding<Bool> {
    Binding(
      get: { draft[keyPath: keyPath] },
      set: { draft = draft.setting(keyPath, to: $0) })
  }

  private func apply() async {
    await model.update(preferences: draft)
    if let onApplied { onApplied() } else { onClose() }
  }
}
