#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAllContractArtifacts } from "./codegen.ts";

interface ArtifactTarget {
  readonly label: string;
  readonly absPath: string;
  readonly expectedContent: string;
}

function resolveTargets(repoRoot: string): readonly ArtifactTarget[] {
  const artifacts = generateAllContractArtifacts();
  return [
    {
      label: "packages/contracts/generated/converged-v3.openapi.json",
      absPath: path.join(repoRoot, "packages/contracts/generated/converged-v3.openapi.json"),
      expectedContent: artifacts.openApiJson,
    },
    {
      label: "ios/SharedKit/Protocols/GeneratedConvergedContracts.swift",
      absPath: path.join(repoRoot, "ios/SharedKit/Protocols/GeneratedConvergedContracts.swift"),
      expectedContent: artifacts.swiftSource,
    },
    {
      label: "ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift",
      absPath: path.join(repoRoot, "ios/SharedKit/Protocols/GeneratedConvergedApiRoutes.swift"),
      expectedContent: artifacts.swiftRoutesSource,
    },
    {
      label: "ios/ConvergedAPI/openapi.json",
      absPath: path.join(repoRoot, "ios/ConvergedAPI/openapi.json"),
      expectedContent: artifacts.iosOpenApiJson,
    },
    ...[...artifacts.iosDeclaredErrorsSwift].map(([relPath, content]) => ({
      label: relPath,
      absPath: path.join(repoRoot, relPath),
      expectedContent: content,
    })),
    ...[...artifacts.jsonSchemas].map(([relPath, content]) => ({
      label: relPath,
      absPath: path.join(repoRoot, relPath),
      expectedContent: content,
    })),
  ];
}

function writeTargets(targets: readonly ArtifactTarget[]): void {
  for (const target of targets) {
    fs.mkdirSync(path.dirname(target.absPath), { recursive: true });
    fs.writeFileSync(target.absPath, target.expectedContent, "utf8");
    console.log(`[contracts:gen] wrote ${target.label}`);
  }
}

function checkTargets(targets: readonly ArtifactTarget[]): boolean {
  let allInSync = true;
  for (const target of targets) {
    if (!fs.existsSync(target.absPath)) {
      console.error(`[contracts:check] MISSING: ${target.label}`);
      allInSync = false;
      continue;
    }
    const diskContent = fs.readFileSync(target.absPath, "utf8");
    if (diskContent !== target.expectedContent) {
      console.error(`[contracts:check] OUT OF SYNC: ${target.label}`);
      allInSync = false;
    } else {
      console.log(`[contracts:check] IN SYNC: ${target.label}`);
    }
  }
  return allInSync;
}

function main(): void {
  const args = process.argv.slice(2);
  const modeWrite = args.includes("--write");
  const modeCheck = args.includes("--check");
  if (modeWrite === modeCheck) {
    console.error("Usage: cli.ts --write | --check");
    process.exit(1);
  }
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(thisDir, "../../..");
  const targets = resolveTargets(repoRoot);
  if (modeWrite) {
    writeTargets(targets);
    return;
  }
  if (!checkTargets(targets)) {
    console.error("Contract artifacts are out of sync. Run `pnpm contracts:gen`.");
    process.exit(1);
  }
}

main();
