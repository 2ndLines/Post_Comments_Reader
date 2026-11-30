import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ContractFixture, generateContractFixtures, serializeFixture } from "./generator.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(THIS_DIR, "../../../../packages/contracts/fixtures");

function listOnDisk(): string[] {
  return fs.existsSync(FIXTURES_DIR)
    ? fs.readdirSync(FIXTURES_DIR).filter((name) => name.endsWith(".json"))
    : [];
}

function writeAll(fixtures: Map<string, ContractFixture>, stale: readonly string[]): void {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  for (const name of stale) {
    fs.rmSync(path.join(FIXTURES_DIR, name));
  }
  for (const [name, fixture] of fixtures) {
    fs.writeFileSync(path.join(FIXTURES_DIR, name), serializeFixture(fixture));
  }
  console.log(`[fixtures:gen] wrote ${fixtures.size} fixture(s), removed ${stale.length}`);
}

function checkAll(fixtures: Map<string, ContractFixture>, stale: readonly string[]): void {
  const drifted = [...fixtures].filter(([name, fixture]) => {
    const file = path.join(FIXTURES_DIR, name);
    return !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== serializeFixture(fixture);
  });
  if (drifted.length === 0 && stale.length === 0) {
    console.log(`[fixtures:check] ${fixtures.size} fixture(s) in sync`);
    return;
  }
  for (const [name] of drifted) {
    console.error(`[fixtures:check] OUT OF SYNC: ${name}`);
  }
  for (const name of stale) {
    console.error(`[fixtures:check] STALE: ${name}`);
  }
  console.error("Run `pnpm --filter @pcr/server fixtures:gen`.");
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const fixtures = await generateContractFixtures();
  const stale = listOnDisk().filter((name) => !fixtures.has(name));
  if (process.argv.includes("--write")) {
    writeAll(fixtures, stale);
  } else {
    checkAll(fixtures, stale);
  }
}

await main();
