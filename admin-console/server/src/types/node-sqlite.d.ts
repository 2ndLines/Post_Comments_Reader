declare module "node:sqlite" {
  export type SqlitePrimitive = string | number | bigint | Uint8Array | null;
  export type SqliteRow = Record<string, SqlitePrimitive>;

  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export class StatementSync {
    run(...params: SqlitePrimitive[]): StatementResultingChanges;
    get(...params: SqlitePrimitive[]): SqliteRow | undefined;
    all(...params: SqlitePrimitive[]): SqliteRow[];
  }

  export interface DatabaseSyncOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
  }

  export class DatabaseSync {
    constructor(location: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
