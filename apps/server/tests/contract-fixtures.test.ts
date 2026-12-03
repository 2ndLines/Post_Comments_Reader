import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateContractFixtures, serializeFixture } from "./contract-fixtures/generator.ts";

const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/contracts/fixtures",
);

describe("shared contract fixtures stay in sync with the server", () => {
  it("regenerating from the in-process BFF reproduces every committed fixture byte for byte", async () => {
    const generated = await generateContractFixtures();
    const onDisk = fs.readdirSync(FIXTURES_DIR).filter((name) => name.endsWith(".json"));
    expect(onDisk.sort()).toEqual([...generated.keys()].sort());
    for (const [name, fixture] of generated) {
      expect({
        name,
        body: fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8"),
      }).toEqual({
        name,
        body: serializeFixture(fixture),
      });
    }
  });
});
