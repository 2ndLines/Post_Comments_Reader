import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanCanonicalText, computeUnitHashV2 } from "../src/index.ts";

interface GoldenVector {
  readonly id: string;
  readonly description: string;
  readonly unitId: string;
  readonly authorId: string;
  readonly rawText: string;
  readonly expectedClean: string;
  readonly expectedHash: string;
}

interface GoldenVectorFile {
  readonly specVersion: string;
  readonly hashAlgorithm: string;
  readonly vectors: readonly GoldenVector[];
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const VECTOR_PATH = path.resolve(THIS_DIR, "../vectors/golden-vectors.json");

function loadGoldenVectors(): GoldenVectorFile {
  const raw = fs.readFileSync(VECTOR_PATH, "utf8");
  return JSON.parse(raw) as GoldenVectorFile;
}

describe("@pcr/canonical-spec golden vectors", () => {
  const suite = loadGoldenVectors();

  it("loads a non-empty deterministic vector suite", () => {
    expect(suite.specVersion).toBe("2.0.0");
    expect(suite.vectors.length).toBeGreaterThan(0);
  });

  for (const vector of suite.vectors) {
    it(`matches golden vector: ${vector.id}`, () => {
      const cleaned = cleanCanonicalText(vector.rawText);
      expect(cleaned).toBe(vector.expectedClean);

      const digest = computeUnitHashV2({
        unitId: vector.unitId,
        authorId: vector.authorId,
        cleanText: cleaned,
      });
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      expect(digest).toBe(vector.expectedHash);
    });
  }

  it("enforces boundary collision resistance with uint32_be length prefixes", () => {
    const hashA = computeUnitHashV2({ unitId: "ab", authorId: "c", cleanText: "x" });
    const hashB = computeUnitHashV2({ unitId: "a", authorId: "bc", cleanText: "x" });
    const hashC = computeUnitHashV2({ unitId: "ab", authorId: "cx", cleanText: "" });

    expect(hashA).not.toBe(hashB);
    expect(hashA).not.toBe(hashC);
    expect(hashB).not.toBe(hashC);
  });

  it("preserves invalid or out-of-range numeric HTML entities without crashing", () => {
    const raw = "Keep &unknown; &#xD800; &#99999999; &amp; ok";
    const cleaned = cleanCanonicalText(raw);
    expect(cleaned).toBe("Keep &unknown; &#xD800; &#99999999; & ok");
  });
});
