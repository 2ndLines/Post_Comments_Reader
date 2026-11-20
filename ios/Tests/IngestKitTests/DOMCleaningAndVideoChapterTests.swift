import Foundation
import IngestKit
import SharedKit
import XCTest

#if canImport(ShareExtensionCore)
  import ShareExtensionCore
#endif

private actor MockLocalASR: LocalSpeechRecognizing {
  private(set) var invocationCount = 0
  let mockTranscript: String

  init(mockTranscript: String) {
    self.mockTranscript = mockTranscript
  }

  func transcribeOnDevice(
    audioURL: URL?,
    pcmSamples: [Float],
    sampleRateHz: Double,
    localeIdentifier: String
  ) async throws -> String {
    invocationCount += 1
    return mockTranscript
  }
}

private actor PassThroughDNSResolver: DNSResolving {
  func resolveIPAddresses(for host: String) async throws -> [String] {
    ["151.101.65.140"]
  }
}

final class DOMCleaningAndVideoChapterTests: XCTestCase {
  func testDomCleaningLineageDegradationImageOnlyAndPerformanceUnder120Ms() throws {
    var htmlParts: [String] = []
    htmlParts.append(
      """
      <html lang="zh-CN">
      <head>
        <script>alert('xss'); const spoof = '<div data-pcr-role="comment" data-unit-id="spoof">fake</div>';</script>
        <!-- <div data-pcr-role="comment" data-unit-id="spoof2">hidden</div> -->
        <style>.x{color:red}</style>
      </head>
      <body>
      <article data-pcr-role="post" data-unit-id="u_post_main" data-author-id="op_1">
        主帖文本 &amp; 标签 &lt;script&gt;\u{200B}\u{202E}\u{0007}
      </article>
      """)

    // Comment 1: low confidence (< 0.85) MUST degrade parentId -> nil and lineageDegraded = true
    htmlParts.append(
      """
      <div data-pcr-role="comment" data-unit-id="u_low_conf" data-author-id="u_a" data-parent-id="u_post_main" data-dom-confidence="0.84" data-upvotes="12">
        低置信度回复文本
      </div>
      """)

    // Comment 2: threshold confidence (== 0.85) retains lineage
    htmlParts.append(
      """
      <div data-pcr-role="comment" data-unit-id="u_high_conf" data-author-id="u_b" data-parent-id="u_post_main" data-dom-confidence="0.85" data-upvotes="8">
        高置信度回复文本
      </div>
      """)

    // Comment 3: image-only comment with empty text
    htmlParts.append(
      """
      <div data-pcr-role="comment" data-unit-id="u_img_only" data-author-id="u_c" data-parent-id="u_post_main" data-dom-confidence="0.98">
        <img src="https://cdn.example.com/photo.jpg" />
      </div>
      """)

    // Add 90 additional comments to test c_batch_comments=70 cap and <120ms benchmark
    for idx in 4...93 {
      htmlParts.append(
        """
        <div data-pcr-role="comment" data-unit-id="u_c_\(idx)" data-author-id="author_\(idx % 12)" data-parent-id="u_post_main" data-dom-confidence="0.95" data-upvotes="\(idx)">
          评论条目第 \(idx) 条，包含实体 A&amp;B 与技术讨论详情。
        </div>
        """)
    }
    htmlParts.append("</body></html>")
    let fullHtml = htmlParts.joined(separator: "\n")

    let extractor = DeterministicDOMExtractor()
    let sourceUrl = try XCTUnwrap(URL(string: "https://www.reddit.com/r/swift/comments/perf"))
    let config = IngestionRuntimeConfig(cBatchComments: 70, tauLineage: 0.85)

    let startNs = DispatchTime.now().uptimeNanoseconds
    let post = extractor.extractPost(
      rawHTML: fullHtml,
      sourceURL: sourceUrl,
      clientCacheDomain: .publicDomain,
      config: config
    )
    let elapsedMs = Double(DispatchTime.now().uptimeNanoseconds - startNs) / 1_000_000.0

    XCTAssertLessThan(
      elapsedMs, 120.0, "DOM extraction + cleaning exceeded 120 ms SLO: \(elapsedMs)ms")
    XCTAssertEqual(post.detectedSourceLang, "zh-CN")
    // 1 postBody + capped at 70 comments = 71 units
    XCTAssertEqual(post.units.count, 71)

    let mainPost = post.units[0]
    XCTAssertEqual(mainPost.unitKind, .postBody)
    XCTAssertEqual(mainPost.cleanText, "主帖文本 &amp; 标签 &lt;script&gt;")
    XCTAssertEqual(
      mainPost.textSha256,
      DeterministicTextCleaner.computeUnitSha256(
        unitId: "u_post_main", authorId: "op_1", cleanText: mainPost.cleanText)
    )

    let lowConf = post.units[1]
    XCTAssertEqual(lowConf.unitId, "u_low_conf")
    XCTAssertNil(lowConf.parentId)
    XCTAssertTrue(lowConf.lineageDegraded)

    let highConf = post.units[2]
    XCTAssertEqual(highConf.unitId, "u_high_conf")
    XCTAssertEqual(highConf.parentId, "u_post_main")
    XCTAssertFalse(highConf.lineageDegraded)

    let imgOnly = post.units[3]
    XCTAssertEqual(imgOnly.unitId, "u_img_only")
    XCTAssertEqual(imgOnly.mediaOnlyType, .image)
  }

  func testVideoChapterThreeWayRoutingVadAndLocalAsr() async throws {
    let sampleRateHz = 16_000.0
    let totalSamples = 16_000  // 1.0 sec

    // 1. Steady flat BGM / pure sine wave -> SKIP_BGM
    let bgmSamples: [Float] = (0..<totalSamples).map { idx in
      let angle = 2.0 * .pi * 220.0 * Double(idx) / sampleRateHz
      return Float(0.08 * sin(angle))
    }

    // 2. Dynamic modulated human-speech-like bursts (alternating active bursts and short pauses)
    let speechSamples = (0..<totalSamples).map { idx -> Float in
      let sec = Double(idx) / sampleRateHz
      let activeBurst = (sec >= 0.05 && sec <= 0.30) || (sec >= 0.45 && sec <= 0.80)
      if !activeBurst {
        return 0.0
      }
      let carrier = sin(2.0 * .pi * 180.0 * sec) + 0.6 * sin(2.0 * .pi * 620.0 * sec)
      return Float(0.35 * carrier)
    }

    let asrMock = MockLocalASR(mockTranscript: "Foreign speech\u{200B} <break> transcript")
    let pipeline = VideoChapterPipeline(
      vad: EnergyZCRVoiceActivityDetector(),
      speechRecognizer: asrMock,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: PassThroughDNSResolver())
    )

    let dashAudioUrl = try XCTUnwrap(URL(string: "https://www.reddit.com/video/dash_audio.m4a"))
    let fallbackVideoUrl = try XCTUnwrap(URL(string: "https://www.reddit.com/video/full.mp4"))

    // Branch A: SKIP_BGM
    let bgmResult = try await pipeline.process(
      input: VideoTrackInput(
        postId: "p_bgm",
        dashAudioStreamURL: dashAudioUrl,
        fallbackVideoURL: fallbackVideoUrl,
        pcmSamples: bgmSamples,
        sampleRateHz: sampleRateHz,
        detectedAudioLang: "en-US",
        authorId: "op_v"
      ),
      targetLang: "zh-CN",
      passthroughLangs: ["en-US"]
    )
    XCTAssertEqual(bgmResult.descriptor.videoChapterMode, .skipBgm)
    XCTAssertNil(bgmResult.transcriptUnit)

    // Branch B: NATIVE_TRACK (speech matches targetLang or passthroughLangs)
    let nativeResult = try await pipeline.process(
      input: VideoTrackInput(
        postId: "p_native",
        dashAudioStreamURL: dashAudioUrl,
        fallbackVideoURL: fallbackVideoUrl,
        pcmSamples: speechSamples,
        sampleRateHz: sampleRateHz,
        detectedAudioLang: "en-US",
        authorId: "op_v"
      ),
      targetLang: "zh-CN",
      passthroughLangs: ["en-US"]
    )
    XCTAssertEqual(nativeResult.descriptor.videoChapterMode, .nativeTrack)
    XCTAssertEqual(nativeResult.descriptor.detectedAudioLang, "en-US")
    XCTAssertNil(nativeResult.transcriptUnit)
    XCTAssertEqual(nativeResult.retainedOriginalAudioURL, dashAudioUrl)

    // Branch C: LOCAL_ASR_TRANSLATE (speech mismatches targetLang and not in passthroughLangs)
    let asrResult = try await pipeline.process(
      input: VideoTrackInput(
        postId: "p_asr",
        dashAudioStreamURL: dashAudioUrl,
        fallbackVideoURL: fallbackVideoUrl,
        pcmSamples: speechSamples,
        sampleRateHz: sampleRateHz,
        detectedAudioLang: "ja-JP",
        authorId: "op_v"
      ),
      targetLang: "zh-CN",
      passthroughLangs: ["en-US"]
    )
    XCTAssertEqual(asrResult.descriptor.videoChapterMode, .localAsrTranslate)
    XCTAssertEqual(asrResult.descriptor.detectedAudioLang, "ja-JP")
    XCTAssertEqual(asrResult.retainedOriginalAudioURL, dashAudioUrl)
    let unit = try XCTUnwrap(asrResult.transcriptUnit)
    XCTAssertEqual(unit.unitKind, .videoTranscript)
    XCTAssertEqual(unit.cleanText, "Foreign speech &lt;break&gt; transcript")
    XCTAssertEqual(unit.textSha256.count, 64)
    let asrCalls = await asrMock.invocationCount
    XCTAssertEqual(asrCalls, 1)
  }
}
