import Foundation
import Translation

struct PairStatusPayload: Codable {
  let pair: String
  let source: String
  let target: String
  let status: String
}

struct StatusResponse: Codable {
  let available: Bool
  let macosVersion: String
  let supportedLanguageCount: Int
  let pairs: [PairStatusPayload]
  let installedPairs: [String]
}

struct TranslateResponse: Codable {
  let ok: Bool
  let engine: String
  let sourceLang: String
  let targetLang: String
  let translatedText: String?
  let code: String?
  let hint: String?
}

@main
struct MacOSTranslateCLI {
  static func main() async {
    let args = Array(CommandLine.arguments.dropFirst())
    guard let cmd = args.first else {
      printJson(
        TranslateResponse(
          ok: false,
          engine: "apple_translation_on_device",
          sourceLang: "",
          targetLang: "",
          translatedText: nil,
          code: "INVALID_ARGS",
          hint: "Usage: macos_translate_bin status | translate <srcLang> <dstLang>"
        )
      )
      return
    }

    if #available(macOS 15.0, *) {
      if cmd == "status" {
        await handleStatus()
        return
      }
      if cmd == "translate", args.count >= 3 {
        await handleTranslate(sourceId: args[1], targetId: args[2])
        return
      }
    }

    printJson(
      TranslateResponse(
        ok: false,
        engine: "apple_translation_on_device",
        sourceLang: args.count > 1 ? args[1] : "",
        targetLang: args.count > 2 ? args[2] : "",
        translatedText: nil,
        code: "UNSUPPORTED_OS_OR_COMMAND",
        hint: "macOS Translation framework requires macOS 15+ and valid command arguments."
      )
    )
  }

  @available(macOS 15.0, *)
  static func describeStatus(_ st: LanguageAvailability.Status) -> String {
    switch st {
    case .installed:
      return "installed"
    case .supported:
      return "supported"
    case .unsupported:
      return "unsupported"
    @unknown default:
      return "unknown"
    }
  }

  @available(macOS 15.0, *)
  static func handleStatus() async {
    let availability = LanguageAvailability()
    let supported = await availability.supportedLanguages
    let keyPairs: [(String, String)] = [
      ("en-US", "zh-CN"),
      ("zh-CN", "en-US"),
      ("ja-JP", "zh-CN"),
      ("en-US", "ja-JP"),
      ("de-DE", "zh-CN"),
      ("fr-FR", "zh-CN"),
      ("ko-KR", "zh-CN"),
      ("es-ES", "zh-CN"),
    ]

    var pairStatuses: [PairStatusPayload] = []
    var installedPairs: [String] = []

    for (src, dst) in keyPairs {
      let st = await availability.status(
        from: Locale.Language(identifier: src),
        to: Locale.Language(identifier: dst)
      )
      let stName = describeStatus(st)
      let pairKey = "\(src)->\(dst)"
      pairStatuses.append(PairStatusPayload(pair: pairKey, source: src, target: dst, status: stName))
      if st == .installed {
        installedPairs.append(pairKey)
      }
    }

    let ver = ProcessInfo.processInfo.operatingSystemVersion
    let verStr = "\(ver.majorVersion).\(ver.minorVersion).\(ver.patchVersion)"
    printJson(
      StatusResponse(
        available: true,
        macosVersion: verStr,
        supportedLanguageCount: supported.count,
        pairs: pairStatuses,
        installedPairs: installedPairs
      )
    )
  }

  @available(macOS 15.0, *)
  static func handleTranslate(sourceId: String, targetId: String) async {
    let stdinData = FileHandle.standardInput.readDataToEndOfFile()
    let sourceText = (String(data: stdinData, encoding: .utf8) ?? "").trimmingCharacters(
      in: .whitespacesAndNewlines
    )
    if sourceText.isEmpty {
      printJson(
        TranslateResponse(
          ok: false,
          engine: "apple_translation_on_device",
          sourceLang: sourceId,
          targetLang: targetId,
          translatedText: nil,
          code: "EMPTY_INPUT",
          hint: "Input text on stdin is empty."
        )
      )
      return
    }

    let availability = LanguageAvailability()
    let srcLang = Locale.Language(identifier: sourceId)
    let dstLang = Locale.Language(identifier: targetId)
    let status = await availability.status(from: srcLang, to: dstLang)

    if status == .unsupported {
      printJson(
        TranslateResponse(
          ok: false,
          engine: "apple_translation_on_device",
          sourceLang: sourceId,
          targetLang: targetId,
          translatedText: nil,
          code: "LANGUAGE_PAIR_UNSUPPORTED",
          hint: "macOS 系统 Translation 框架暂不支持该语言对。"
        )
      )
      return
    }

    if status != .installed {
      printJson(
        TranslateResponse(
          ok: false,
          engine: "apple_translation_on_device",
          sourceLang: sourceId,
          targetLang: targetId,
          translatedText: nil,
          code: "LANGUAGE_PACK_NOT_INSTALLED",
          hint:
            "macOS Translation 框架已就绪，需在「系统设置 -> 通用 -> 语言与地区 -> 翻译语言」下载对应离线语言包后启用系统直译"
        )
      )
      return
    }

    do {
      let session = TranslationSession(installedSource: srcLang, target: dstLang)
      let response = try await session.translate(sourceText)
      printJson(
        TranslateResponse(
          ok: true,
          engine: "apple_translation_on_device",
          sourceLang: sourceId,
          targetLang: targetId,
          translatedText: response.targetText,
          code: nil,
          hint: nil
        )
      )
    } catch {
      printJson(
        TranslateResponse(
          ok: false,
          engine: "apple_translation_on_device",
          sourceLang: sourceId,
          targetLang: targetId,
          translatedText: nil,
          code: "TRANSLATION_SESSION_ERROR",
          hint: String(describing: error)
        )
      )
    }
  }

  static func printJson<T: Encodable>(_ payload: T) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(payload), let text = String(data: data, encoding: .utf8) {
      print(text)
    } else {
      print("{\"ok\":false,\"code\":\"JSON_ENCODE_FAILED\"}")
    }
  }
}
