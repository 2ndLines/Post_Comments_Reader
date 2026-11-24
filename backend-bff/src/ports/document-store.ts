export interface DocumentStoreRecord<T> {
  readonly namespace: string;
  readonly key: string;
  readonly value: T;
  readonly updated_at_epoch_ms: number;
}

export interface DocumentStorePort {
  get<T>(namespace: string, key: string): Promise<T | null>;
  put<T>(namespace: string, key: string, value: T, nowEpochMs?: number): Promise<void>;
  delete(namespace: string, key: string): Promise<boolean>;
  listKeys(namespace: string): Promise<readonly string[]>;
}
