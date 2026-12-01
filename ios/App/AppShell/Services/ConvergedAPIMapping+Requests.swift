import ConvergedAPI
import Foundation
import SharedKit

extension Components.Schemas.UpdateAccountPreferencesRequest {
  /// The PATCH body; `nil` when a code has no contract case (the old wire sent it unchecked).
  init?(
    target: TargetLanguageCode,
    passthrough: [TargetLanguageCode],
    perPostOverride: PerPostOverride,
    director: DirectorPreferences
  ) {
    guard
      let targetLang = Components.Schemas.TargetLanguageCode(rawValue: target.rawValue),
      let override = Components.Schemas.PerPostOverride(rawValue: perPostOverride.rawValue),
      let style = Components.Schemas.PlaybackStyle(rawValue: director.mode.rawValue),
      let density = Components.Schemas.DensityTier(rawValue: director.densityTier.rawValue)
    else { return nil }
    self.init(
      languagePrefs: .init(
        targetLang: targetLang,
        passthroughLangs: passthrough.compactMap {
          Components.Schemas.TargetLanguageCode(rawValue: $0.rawValue)
        },
        perPostOverride: override),
      directorPrefs: .init(
        playbackStyle: style, densityTier: density, opMustRead: director.isOpMustRead,
        pitfallBoost: director.isPitfallBoostEnabled,
        filterLowInfo: director.shouldFilterLowInfo))
  }
}

extension RegionCode {
  /// Exhaustive: a new region case fails compilation instead of falling back silently.
  var contractValue: Components.Schemas.RegionCode {
    switch self {
    case .cnRegion: .cnRegion
    case .globalRegion: .globalRegion
    }
  }
}

extension ClientDiagnosticPayload {
  /// `nil` when a stored event carries a value the contract no longer accepts; such events are
  /// dropped from the upload, as the server would reject the whole batch.
  var contractEvent: Components.Schemas.ClientDiagnosticEventItem? {
    guard let contractKind = Components.Schemas.DiagnosticEventKind(rawValue: kind.rawValue)
    else { return nil }
    return Components.Schemas.ClientDiagnosticEventItem(
      eventId: eventId, kind: contractKind, occurredAtEpochMs: Int(occurredAtEpochMs),
      resultCode: resultCode, siteRuleId: siteRuleId, durationMs: durationMs,
      foreground: foreground, ephemeralTaskId: ephemeralTaskId, unitSeq: unitSeq,
      progressBucketPct: progressBucketPct.flatMap {
        Components.Schemas.ClientDiagnosticEventItem.ProgressBucketPctPayload(rawValue: $0)
      },
      playbackSource: playbackSource.flatMap {
        Components.Schemas.ClientDiagnosticEventItem.PlaybackSourcePayload(rawValue: $0)
      })
  }
}
