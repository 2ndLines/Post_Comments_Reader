import AVFoundation
import Foundation

/// Decodes verified audio payloads (`PCRPCM01`, RIFF PCM/Float WAV, or AVFoundation compressed audio)
/// into normalized Float32 `PcmAudioBuffer` frames for `AudioMixerPipeline`.
public enum AudioPayloadDecoder {
  private static let pcmMagic: [UInt8] = Array("PCRPCM01".utf8)
  private static let riffMagic: [UInt8] = Array("RIFF".utf8)
  private static let waveMagic: [UInt8] = Array("WAVE".utf8)

  public static func decode(_ data: Data) throws -> PcmAudioBuffer {
    guard !data.isEmpty else { throw AudioEngineError.invalidAudioPayload }
    if data.count >= 8, Array(data.prefix(8)) == pcmMagic {
      return try PcmAudioCodec.decodePcmFloat32(data)
    }
    if data.count >= 12, Array(data.prefix(4)) == riffMagic, Array(data[8..<12]) == waveMagic {
      return try decodeRiffWave(data)
    }
    return try decodeViaAVAudioFile(data)
  }

  private static func decodeRiffWave(_ data: Data) throws -> PcmAudioBuffer {
    var offset = 12
    var audioFormat: UInt16 = 0
    var channels = 0
    var sampleRate = 0
    var bitsPerSample = 0
    var pcmRange: Range<Int>?

    while offset + 8 <= data.count {
      let chunkId = String(bytes: data[offset..<(offset + 4)], encoding: .ascii) ?? ""
      let chunkSize = Int(readUInt32LE(data, offset: offset + 4))
      let chunkStart = offset + 8
      let chunkEnd = min(data.count, chunkStart + chunkSize)
      if chunkId == "fmt ", chunkStart + 16 <= chunkEnd {
        audioFormat = readUInt16LE(data, offset: chunkStart)
        channels = Int(readUInt16LE(data, offset: chunkStart + 2))
        sampleRate = Int(readUInt32LE(data, offset: chunkStart + 4))
        bitsPerSample = Int(readUInt16LE(data, offset: chunkStart + 14))
      } else if chunkId == "data" {
        pcmRange = chunkStart..<chunkEnd
        break
      }
      offset = chunkStart + chunkSize + (chunkSize % 2)
    }

    guard let range = pcmRange, channels > 0, sampleRate >= 8_000 else {
      return try decodeViaAVAudioFile(data)
    }
    let samples = try extractWaveSamples(
      data: data, range: range, audioFormat: audioFormat, bitsPerSample: bitsPerSample)
    guard !samples.isEmpty else { throw AudioEngineError.invalidAudioPayload }
    return PcmAudioBuffer(samples: samples, sampleRateHz: sampleRate, channelCount: channels)
  }

  private static func extractWaveSamples(
    data: Data, range: Range<Int>, audioFormat: UInt16, bitsPerSample: Int
  ) throws -> [Float] {
    if audioFormat == 1, bitsPerSample == 16 {
      return decodeInt16PCM(data: data, range: range)
    }
    if audioFormat == 3, bitsPerSample == 32 {
      return decodeFloat32PCM(data: data, range: range)
    }
    if audioFormat == 1, bitsPerSample == 32 {
      return decodeInt32PCM(data: data, range: range)
    }
    return try decodeViaAVAudioFile(data).samples
  }

  private static func decodeInt16PCM(data: Data, range: Range<Int>) -> [Float] {
    let count = (range.upperBound - range.lowerBound) / 2
    var out: [Float] = []
    out.reserveCapacity(count)
    for idx in 0..<count {
      let pos = range.lowerBound + idx * 2
      let raw = Int16(bitPattern: readUInt16LE(data, offset: pos))
      out.append(max(-1.0, min(1.0, Float(raw) / 32_768.0)))
    }
    return out
  }

  private static func decodeInt32PCM(data: Data, range: Range<Int>) -> [Float] {
    let count = (range.upperBound - range.lowerBound) / 4
    var out: [Float] = []
    out.reserveCapacity(count)
    for idx in 0..<count {
      let pos = range.lowerBound + idx * 4
      let raw = Int32(bitPattern: readUInt32LE(data, offset: pos))
      out.append(max(-1.0, min(1.0, Float(Double(raw) / 2_147_483_648.0))))
    }
    return out
  }

  private static func decodeFloat32PCM(data: Data, range: Range<Int>) -> [Float] {
    let count = (range.upperBound - range.lowerBound) / 4
    var out: [Float] = []
    out.reserveCapacity(count)
    for idx in 0..<count {
      let pos = range.lowerBound + idx * 4
      let bits = readUInt32LE(data, offset: pos)
      out.append(Float(bitPattern: bits))
    }
    return out
  }

  private static func decodeViaAVAudioFile(_ data: Data) throws -> PcmAudioBuffer {
    let ext = inferAudioExtension(data)
    let tempURL = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_dec_\(UUID().uuidString).\(ext)")
    do {
      try data.write(to: tempURL, options: .atomic)
    } catch {
      throw AudioEngineError.invalidAudioPayload
    }
    defer { try? FileManager.default.removeItem(at: tempURL) }

    do {
      let file = try AVAudioFile(forReading: tempURL)
      let format = file.processingFormat
      let frameCount = AVAudioFrameCount(max(0, file.length))
      guard frameCount > 0,
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frameCount)
      else {
        throw AudioEngineError.invalidAudioPayload
      }
      try file.read(into: buffer)
      return extractSamples(from: buffer, format: format)
    } catch {
      throw AudioEngineError.invalidAudioPayload
    }
  }

  private static func extractSamples(from buffer: AVAudioPCMBuffer, format: AVAudioFormat)
    -> PcmAudioBuffer
  {
    let channels = max(1, Int(format.channelCount))
    let frames = Int(buffer.frameLength)
    var interleaved: [Float] = []
    interleaved.reserveCapacity(frames * channels)
    if let channelData = buffer.floatChannelData {
      for frame in 0..<frames {
        for channel in 0..<channels {
          interleaved.append(channelData[channel][frame])
        }
      }
    }
    return PcmAudioBuffer(
      samples: interleaved,
      sampleRateHz: max(8_000, Int(format.sampleRate)),
      channelCount: channels
    )
  }

  private static func inferAudioExtension(_ data: Data) -> String {
    if data.count >= 3, data[0] == 0x49, data[1] == 0x44, data[2] == 0x33 { return "mp3" }
    if data.count >= 2, data[0] == 0xFF, (data[1] & 0xE0) == 0xE0 { return "mp3" }
    if data.count >= 12, String(bytes: data[4..<8], encoding: .ascii) == "ftyp" { return "m4a" }
    if data.count >= 4, String(bytes: data[0..<4], encoding: .ascii) == "OggS" { return "ogg" }
    return "wav"
  }

  public static func resampleToMono(_ input: PcmAudioBuffer, targetSampleRateHz: Int = 48_000)
    -> PcmAudioBuffer
  {
    let frames = input.frameCount
    guard frames > 0 else {
      return PcmAudioBuffer(samples: [], sampleRateHz: targetSampleRateHz, channelCount: 1)
    }
    let mono = mixToMono(input, frames: frames)
    if input.sampleRateHz == targetSampleRateHz {
      return PcmAudioBuffer(samples: mono, sampleRateHz: targetSampleRateHz, channelCount: 1)
    }
    let ratio = Double(input.sampleRateHz) / Double(targetSampleRateHz)
    let outFrames = max(1, Int((Double(mono.count) / ratio).rounded()))
    var resampled: [Float] = []
    resampled.reserveCapacity(outFrames)
    for idx in 0..<outFrames {
      let srcPos = Double(idx) * ratio
      let low = min(mono.count - 1, Int(srcPos))
      let high = min(mono.count - 1, low + 1)
      let frac = Float(srcPos - Double(low))
      resampled.append(mono[low] * (1 - frac) + mono[high] * frac)
    }
    return PcmAudioBuffer(samples: resampled, sampleRateHz: targetSampleRateHz, channelCount: 1)
  }

  private static func mixToMono(_ input: PcmAudioBuffer, frames: Int) -> [Float] {
    if input.channelCount == 1 { return input.samples }
    var mixed: [Float] = []
    mixed.reserveCapacity(frames)
    let scale = 1.0 / Float(input.channelCount)
    for frame in 0..<frames {
      var sum: Float = 0
      for channel in 0..<input.channelCount {
        sum += input.samples[frame * input.channelCount + channel]
      }
      mixed.append(sum * scale)
    }
    return mixed
  }

  private static func readUInt16LE(_ data: Data, offset: Int) -> UInt16 {
    UInt16(data[offset]) | (UInt16(data[offset + 1]) << 8)
  }

  private static func readUInt32LE(_ data: Data, offset: Int) -> UInt32 {
    UInt32(data[offset])
      | (UInt32(data[offset + 1]) << 8)
      | (UInt32(data[offset + 2]) << 16)
      | (UInt32(data[offset + 3]) << 24)
  }
}
