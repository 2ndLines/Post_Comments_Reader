import fs from "node:fs";
import path from "node:path";

let atomicWriteCounter = 0;

export function ensureDirSync(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function writeSecureJsonFileSync(filePath: string, payload: unknown): void {
  const dirPath = path.dirname(filePath);
  ensureDirSync(dirPath);
  atomicWriteCounter += 1;
  const tmpPath = `${filePath}.tmp.${process.pid}.${atomicWriteCounter}`;
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, filePath);
  fs.chmodSync(filePath, 0o600);
}

export function readJsonFileOrNullSync(filePath: string): unknown | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const rawText = fs.readFileSync(filePath, "utf8");
    if (rawText.trim().length === 0) {
      return null;
    }
    return JSON.parse(rawText) as unknown;
  } catch {
    return null;
  }
}
