import path from "node:path";
import type { DocumentStorePort } from "../../ports";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "../local/json-file-store";

export interface D1PreparedStatementLike {
  bind(...values: readonly unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  run(): Promise<{ readonly success: boolean; readonly meta?: { readonly changes?: number } }>;
  all<T = Record<string, unknown>>(): Promise<{ readonly results: readonly T[] }>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
}

interface DocumentRowShape {
  readonly payload_json?: unknown;
  readonly doc_key?: unknown;
}

export class D1SqlDocumentStore implements DocumentStorePort {
  constructor(
    private readonly db: D1DatabaseLike,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  public async get<T>(namespace: string, key: string): Promise<T | null> {
    const row = await this.db
      .prepare(
        "SELECT payload_json FROM pcr_kv_documents WHERE namespace = ?1 AND doc_key = ?2 LIMIT 1",
      )
      .bind(namespace, key)
      .first<DocumentRowShape>();
    if (!row || typeof row.payload_json !== "string") {
      return null;
    }
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  public async put<T>(
    namespace: string,
    key: string,
    value: T,
    nowEpochMs: number = this.nowEpochMs(),
  ): Promise<void> {
    const payloadJson = JSON.stringify(value);
    await this.db
      .prepare(
        "INSERT INTO pcr_kv_documents (namespace, doc_key, payload_json, updated_at_epoch_ms) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(namespace, doc_key) DO UPDATE SET payload_json = excluded.payload_json, updated_at_epoch_ms = excluded.updated_at_epoch_ms",
      )
      .bind(namespace, key, payloadJson, nowEpochMs)
      .run();
  }

  public async delete(namespace: string, key: string): Promise<boolean> {
    const res = await this.db
      .prepare("DELETE FROM pcr_kv_documents WHERE namespace = ?1 AND doc_key = ?2")
      .bind(namespace, key)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  }

  public async listKeys(namespace: string): Promise<readonly string[]> {
    const res = await this.db
      .prepare("SELECT doc_key FROM pcr_kv_documents WHERE namespace = ?1 ORDER BY doc_key ASC")
      .bind(namespace)
      .all<DocumentRowShape>();
    return res.results
      .map((row) => (typeof row.doc_key === "string" ? row.doc_key : ""))
      .filter((k) => k.length > 0);
  }
}

export class LocalFileDocumentStore implements DocumentStorePort {
  constructor(private readonly baseDir: string) {}

  private resolveSafeNamespaceDir(namespace: string): string {
    const safeNs = namespace.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.baseDir, "docstore", safeNs);
  }

  private resolveSafeDocPath(namespace: string, key: string): string {
    const safeKey = Buffer.from(key, "utf8").toString("base64url");
    return path.join(this.resolveSafeNamespaceDir(namespace), `${safeKey}.json`);
  }

  public async get<T>(namespace: string, key: string): Promise<T | null> {
    const parsed = readJsonFileOrNullSync(this.resolveSafeDocPath(namespace, key));
    if (typeof parsed !== "object" || parsed === null || !("value" in parsed)) {
      return null;
    }
    return (parsed as { readonly value: T }).value;
  }

  public async put<T>(
    namespace: string,
    key: string,
    value: T,
    nowEpochMs: number = Date.now(),
  ): Promise<void> {
    writeSecureJsonFileSync(this.resolveSafeDocPath(namespace, key), {
      namespace,
      key,
      value,
      updated_at_epoch_ms: nowEpochMs,
    });
  }

  public async delete(namespace: string, key: string): Promise<boolean> {
    const fs = await import("node:fs");
    const target = this.resolveSafeDocPath(namespace, key);
    if (!fs.existsSync(target)) {
      return false;
    }
    fs.unlinkSync(target);
    return true;
  }

  public async listKeys(namespace: string): Promise<readonly string[]> {
    const fs = await import("node:fs");
    const dir = this.resolveSafeNamespaceDir(namespace);
    if (!fs.existsSync(dir)) {
      return [];
    }
    const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
    const keys: string[] = [];
    for (const file of files) {
      const parsed = readJsonFileOrNullSync(path.join(dir, file));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as { key?: unknown }).key === "string"
      ) {
        keys.push((parsed as { key: string }).key);
      }
    }
    return keys.sort();
  }
}
