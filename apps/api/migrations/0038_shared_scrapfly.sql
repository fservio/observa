CREATE TABLE shared_scrapfly_credentials (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  initialization_vector TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
