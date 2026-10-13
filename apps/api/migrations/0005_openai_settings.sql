CREATE TABLE tenant_ai_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  model TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  ciphertext TEXT,
  initialization_vector TEXT,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
