import Foundation
import SharedKit
import Testing

private struct CanonicalGoldenVector: Decodable, Sendable {
  let id: String
  let description: String
  let unitId: String
  let authorId: String
  let rawText: String
  let expectedClean: String
  let expectedHash: String
}

private struct CanonicalGoldenSuite: Decodable, Sendable {
  let specVersion: String
  let hashAlgorithm: String
  let vectors: [CanonicalGoldenVector]
}

struct CanonicalSpecVectorTests {
  private static func loadGoldenSuite() throws -> CanonicalGoldenSuite {
    let thisFile = URL(fileURLWithPath: #filePath)
    let repoRoot =
      thisFile
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    let vectorUrl = repoRoot.appendingPathComponent(
      "packages/canonical-spec/vectors/golden-vectors.json")
    let data = try Data(contentsOf: vectorUrl)
    return try JSONDecoder().decode(CanonicalGoldenSuite.self, from: data)
  }

  /// Guards the production path, not just the helper: `CanonicalUnit(rawText:)` is what the app
  /// uses to build units, and it once used a legacy `id||author||text` hash while the helper test
  /// stayed green, so every server-signed post failed integrity on device.
  @Test func `Production CanonicalUnit init yields the spec clean text and hash for every vector`()
    throws
  {
    let suite = try Self.loadGoldenSuite()
    for vector in suite.vectors {
      let unit = CanonicalUnit(
        unitId: vector.unitId, unitKind: .comment, authorId: vector.authorId,
        isAnonymous: false, parentId: nil, rawText: vector.rawText)
      #expect(unit.cleanText == vector.expectedClean, "Clean mismatch for vector \(vector.id)")
      #expect(unit.textSha256 == vector.expectedHash, "Hash mismatch for vector \(vector.id)")
    }
  }

  @Test func `Swift CanonicalSpecV2 matches every shared golden vector byte-for-byte`() throws {
    let suite = try Self.loadGoldenSuite()
    #expect(suite.specVersion == "2.0.0")
    #expect(!suite.vectors.isEmpty)

    for vector in suite.vectors {
      let cleaned = CanonicalSpecV2.cleanCanonicalText(vector.rawText)
      #expect(
        cleaned == vector.expectedClean,
        "Clean mismatch for vector \(vector.id): got \(cleaned.debugDescription)"
      )

      let hash = CanonicalSpecV2.computeUnitHashV2(
        unitId: vector.unitId,
        authorId: vector.authorId,
        cleanText: cleaned
      )
      #expect(hash.count == 64, "Hash length mismatch for vector \(vector.id)")
      #expect(
        hash == vector.expectedHash,
        "Hash mismatch for vector \(vector.id): got \(hash)"
      )
    }
  }

  @Test func `Length-prefixed hash resists boundary concatenation collisions`() throws {
    let suite = try Self.loadGoldenSuite()
    let vecA = try #require(suite.vectors.first(where: { $0.id == "collision_pair_a" }))
    let vecB = try #require(suite.vectors.first(where: { $0.id == "collision_pair_b" }))

    let hashA = CanonicalSpecV2.computeUnitHashV2(
      unitId: vecA.unitId,
      authorId: vecA.authorId,
      cleanText: CanonicalSpecV2.cleanCanonicalText(vecA.rawText)
    )
    let hashB = CanonicalSpecV2.computeUnitHashV2(
      unitId: vecB.unitId,
      authorId: vecB.authorId,
      cleanText: CanonicalSpecV2.cleanCanonicalText(vecB.rawText)
    )

    #expect(hashA != hashB)
    #expect(hashA == vecA.expectedHash)
    #expect(hashB == vecB.expectedHash)
  }

  @Test func `Generated converged contracts decode snake_case stream wire payloads`() throws {
    let windowJson = """
      {
        "event": "window_paused",
        "resume_cursor": {
          "ephemeral_task_id": "task_12345678",
          "last_ack_utterance_seq": 3,
          "controller_epoch": 2,
          "demand_revision": 4
        },
        "controller_epoch": 2,
        "demand_revision": 4,
        "buffered_audio_sec": 45,
        "emitted_utterance_count": 3,
        "remaining_utterance_count": 9
      }
      """
    let windowEvent = try JSONDecoder().decode(
      ConvergedWindowPausedEvent.self,
      from: Data(windowJson.utf8)
    )
    #expect(windowEvent.controllerEpoch == 2)
    #expect(windowEvent.demandRevision == 4)
    #expect(windowEvent.bufferedAudioSec == 45)
    #expect(windowEvent.resumeCursor.lastAckUtteranceSeq == 3)

    let meteringJson = """
      {
        "event": "metering_checkpoint",
        "remaining_mc": 95000,
        "delta_mc": 1200,
        "billed_duration_ms": 3400,
        "stage": "cache_hit"
      }
      """
    let meteringEvent = try JSONDecoder().decode(
      ConvergedMeteringCheckpointEvent.self,
      from: Data(meteringJson.utf8)
    )
    #expect(meteringEvent.remainingMc == 95_000)
    #expect(meteringEvent.deltaMc == 1_200)
    #expect(meteringEvent.stage == .cacheHit)
  }
}
