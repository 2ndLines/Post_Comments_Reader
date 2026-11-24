#!/usr/bin/env node
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !path.extname(specifier) &&
      context.parentURL?.startsWith("file:")
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const tsFile = path.resolve(parentDir, `${specifier}.ts`);
      if (fs.existsSync(tsFile)) {
        return nextResolve(pathToFileURL(tsFile).href, context);
      }
      const indexFile = path.resolve(parentDir, specifier, "index.ts");
      if (fs.existsSync(indexFile)) {
        return nextResolve(pathToFileURL(indexFile).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

function loadDotEnvIfPresent(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnvIfPresent(path.resolve(THIS_DIR, "../.env"));
loadDotEnvIfPresent(path.resolve(THIS_DIR, ".env"));

const serverModuleUrl = pathToFileURL(path.resolve(THIS_DIR, "src/server.ts")).href;

const { startBffServerFromEnv } = await import(serverModuleUrl);
await startBffServerFromEnv();
