CREATE TABLE IF NOT EXISTS pcr_kv_documents (
  namespace TEXT NOT NULL,
  doc_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at_epoch_ms INTEGER NOT NULL,
  PRIMARY KEY (namespace, doc_key)
);

CREATE INDEX IF NOT EXISTS idx_pcr_kv_documents_ns_updated
  ON pcr_kv_documents (namespace, updated_at_epoch_ms);
