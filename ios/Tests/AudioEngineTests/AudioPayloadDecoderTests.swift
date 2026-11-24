import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct AudioPayloadDecoderTests {
  @Test func `OrchestrateRequestWire encodes explicit JSON null for nullable contract fields`()
    throws
  {
    let post = CanonicalPost(
      postId: "p_null_test",
      sourceUrl: "https://news.ycombinator.com/item?id=1",
      sourceDomain: "news.ycombinator.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
          rawText: "Hello")
      ]
    )
    let wire = OrchestrateRequestWire(
      post: post,
      languagePrefs: LanguagePreferences(),
      directorPrefs: DirectorPreferences(),
      resumeCursor: nil
    )
    let encoded = try JSONEncoder().encode(wire)
    let json = String(decoding: encoded, as: UTF8.self)
    #expect(json.contains("\"parent_id\":null"))
    #expect(json.contains("\"detected_audio_lang\":null"))
  }

  @Test func `Decodes RIFF PCM16 WAV payloads from BFF cleanly`() throws {
    let wav = Self.makePcm16Wav(sampleRate: 22_050, samples: [0, 16_384, -16_384, 32_767])
    let decoded = try AudioPayloadDecoder.decode(wav)
    #expect(decoded.sampleRateHz == 22_050)
    #expect(decoded.channelCount == 1)
    #expect(decoded.frameCount == 4)
    #expect(abs(decoded.samples[1] - 0.5) < 0.01)

    let resampled = AudioPayloadDecoder.resampleToMono(decoded, targetSampleRateHz: 48_000)
    #expect(resampled.sampleRateHz == 48_000)
    #expect(resampled.channelCount == 1)
    #expect(resampled.frameCount >= 8)
  }

  @Test func `Decodes PCRPCM01 payloads and rejects empty payloads`() throws {
    let raw = PcmAudioBuffer(samples: [0.1, -0.2, 0.3], sampleRateHz: 48_000, channelCount: 1)
    let encoded = PcmAudioCodec.encodePcmFloat32(raw)
    let decoded = try AudioPayloadDecoder.decode(encoded)
    #expect(decoded.frameCount == 3)
    #expect(decoded.sampleRateHz == 48_000)

    #expect(throws: AudioEngineError.invalidAudioPayload) {
      _ = try AudioPayloadDecoder.decode(Data())
    }
  }

  private static func makePcm16Wav(sampleRate: UInt32, samples: [Int16]) -> Data {
    let dataSize = UInt32(samples.count * 2)
    let riffSize = 36 + dataSize
    var data = Data()
    data.append(contentsOf: "RIFF".utf8)
    appendLE(&data, riffSize)
    data.append(contentsOf: "WAVE".utf8)
    data.append(contentsOf: "fmt ".utf8)
    appendLE(&data, UInt32(16))
    appendLE(&data, UInt16(1))
    appendLE(&data, UInt16(1))
    appendLE(&data, sampleRate)
    appendLE(&data, sampleRate * 2)
    appendLE(&data, UInt16(2))
    appendLE(&data, UInt16(16))
    data.append(contentsOf: "data".utf8)
    appendLE(&data, dataSize)
    for sample in samples {
      appendLE(&data, UInt16(bitPattern: sample))
    }
    return data
  }

  private static func appendLE(_ data: inout Data, _ value: UInt16) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
  }

  private static func appendLE(_ data: inout Data, _ value: UInt32) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
  }
}
