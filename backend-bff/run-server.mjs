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

const serverModuleUrl = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src/server.ts"),
).href;

const { startBffServerFromEnv } = await import(serverModuleUrl);
await startBffServerFromEnv();
